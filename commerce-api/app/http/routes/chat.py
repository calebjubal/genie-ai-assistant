"""Genie's saved conversations (M4)."""

from fastapi import APIRouter

from app.domain.chat import latest_conversation, save_message, save_reply
from app.http.deps import ChatUser, limit_or_refuse
from app.http.errors import LIMIT_ERRORS, SIGNED_IN_ERRORS
from app.schemas import ChatInput, ChatReply, ChatTurn, Conversation, Done

router = APIRouter(prefix="/chat", tags=["Chat"], responses=SIGNED_IN_ERRORS)

# Why: every message costs model calls, and the demo accounts are public.
MESSAGES_PER_MINUTE = 20
# Why: the speech service takes few recordings a day, and they are shared by everybody.
RECORDINGS_PER_MINUTE = 10


@router.get("")
def read_conversation(ctx: ChatUser) -> Conversation:
    """The latest conversation, so a page reload loses nothing."""
    return latest_conversation(ctx)


@router.post("/messages", responses=LIMIT_ERRORS)
def add_message(message: ChatInput, ctx: ChatUser) -> ChatTurn:
    """Saves the user's message and returns the ones before it. Allergies in the text apply to the cart from here on."""
    limit_or_refuse(ctx.sessions, f"chat:{ctx.user_id}", MESSAGES_PER_MINUTE)
    return save_message(ctx, message)


@router.post("/recordings", responses=LIMIT_ERRORS)
def count_recording(ctx: ChatUser) -> Done:
    """Asked before a spoken message is written down (bonus: voice). The recording itself never comes here."""
    limit_or_refuse(ctx.sessions, f"voice:{ctx.user_id}", RECORDINGS_PER_MINUTE)
    return Done()


@router.post("/replies")
def add_reply(reply: ChatReply, ctx: ChatUser) -> Done:
    """Saves Genie's answer, including its tool calls."""
    return save_reply(ctx, reply)
