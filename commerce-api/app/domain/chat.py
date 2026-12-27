"""Genie's conversations (M4), and the allergies mentioned in them (M5)."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import ChatMessage
from app.domain.audit import record
from app.domain.cart import load_cart
from app.domain.context import Ctx, user_lock
from app.domain.query import mentioned_allergies, stated_diet, unclear_allergy
from app.schemas import ChatInput, ChatMessageView, ChatReply, ChatTurn, Conversation, Done

# Enough for "swap that one", and small enough to keep a long chat fast and cheap.
HISTORY = 20


def _messages(db: Session, ctx: Ctx, conversation_id: UUID, limit: int) -> list[ChatMessageView]:
    # Why (M1): the user id is part of every lookup, so somebody else's conversation id finds nothing.
    newest_first = db.scalars(
        select(ChatMessage)
        .where(ChatMessage.user_id == ctx.user_id, ChatMessage.conversation_id == conversation_id)
        .order_by(ChatMessage.id.desc())
        .limit(limit)
    ).all()
    return [
        ChatMessageView.model_validate({"id": str(m.id), "role": m.role, "model": m.model, "parts": m.parts})
        for m in reversed(newest_first)
    ]


def latest_conversation(ctx: Ctx) -> Conversation:
    with ctx.sessions() as db:
        conversation_id = db.scalar(
            select(ChatMessage.conversation_id)
            .where(ChatMessage.user_id == ctx.user_id)
            .order_by(ChatMessage.id.desc())
            .limit(1)
        )
        messages = _messages(db, ctx, conversation_id, 100) if conversation_id else []
        return Conversation(conversation_id=conversation_id, messages=messages)


def save_message(ctx: Ctx, message: ChatInput) -> ChatTurn:
    """Saves what the user wrote, and returns what came before it.

    Why the allergies are noted here: this runs before any model sees the message. From
    then on every search, add and preview applies them, whatever the model does.
    """
    with user_lock(ctx) as db:
        history = _messages(db, ctx, message.conversation_id, HISTORY)
        db.add(
            ChatMessage(
                user_id=ctx.user_id,
                conversation_id=message.conversation_id,
                role="user",
                parts=[{"type": "text", "text": message.text}],
            )
        )
        loaded = load_cart(db, ctx)
        if not history and not loaded.lines and loaded.cart.avoid_allergens:
            # A new chat may be about somebody else's meal. A cart that is still filled keeps its allergies.
            loaded.cart.avoid_allergens = []
            loaded.cart.version += 1
            loaded = load_cart(db, ctx)
        # Nobody has asked a visitor for a diet yet, so what they say about it counts at once.
        # An account's diet is changed in the profile and never by a chat.
        if loaded.user.is_guest and (diet := stated_diet(message.text)) and diet != loaded.user.diet:
            loaded.user.diet = diet
            record(db, ctx, "note_diet", None, {"diet": diet})
        new = [a for a in mentioned_allergies(message.text) if a not in loaded.eater.allergens]
        if new:
            loaded.cart.avoid_allergens = sorted([*loaded.cart.avoid_allergens, *new])
            # Like any other change, this voids a confirmation that was issued before it.
            loaded.cart.version += 1
            record(db, ctx, "note_allergies", None, {"allergens": new})
        return ChatTurn(history=history, noted_allergens=new, unclear_allergy=unclear_allergy(message.text))


def save_reply(ctx: Ctx, reply: ChatReply) -> Done:
    with ctx.sessions.begin() as db:
        db.add(ChatMessage(user_id=ctx.user_id, role="assistant", **reply.model_dump()))
    return Done()
