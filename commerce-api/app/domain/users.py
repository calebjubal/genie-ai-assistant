"""Accounts, passwords and access tokens."""

from base64 import urlsafe_b64decode, urlsafe_b64encode
from collections.abc import Sequence
from datetime import datetime, timedelta
from functools import lru_cache
from hashlib import scrypt, sha256
from hmac import compare_digest
from secrets import token_bytes, token_urlsafe
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.models import AccessToken, Cart, CartItem, ChatMessage, User
from app.db.session import Sessions
from app.domain.audit import record
from app.domain.context import Ctx, user_lock
from app.domain.eta import distance_km
from app.domain.profile import CITIES, Diet, unverified_allergens
from app.domain.result import Code, Refusal
from app.schemas import (
    AddressParts,
    EvalProfile,
    GuestInput,
    IssuedToken,
    Point,
    ProfilePatch,
    ProfileView,
    Revoked,
    SignupInput,
)

TokenKind = Literal["web", "mcp", "eval"]
"""web: the browser session cookie. mcp: created by a user for an assistant. eval:
created by the test endpoint. Kept apart so that a token given to an assistant
cannot be used as a login."""
CITY_RADIUS_KM = 40
"""How far a home may be from the city centre. Every restaurant is in the city, so a pin
further out is a mistake, and would promise a delivery that takes hours."""
_LIFETIME = {"web": timedelta(days=7), "mcp": timedelta(days=30), "eval": timedelta(days=30)}


def _derive(password: str, salt: bytes) -> bytes:
    return scrypt(password.encode(), salt=salt, n=2**15, r=8, p=1, maxmem=64 * 1024 * 1024, dklen=32)


def hash_password(password: str) -> str:
    salt = token_bytes(16)
    return f"{urlsafe_b64encode(salt).decode()}.{urlsafe_b64encode(_derive(password, salt)).decode()}"


def _password_matches(password: str, stored: str) -> bool:
    salt, key = (urlsafe_b64decode(part) for part in stored.split("."))
    return compare_digest(_derive(password, salt), key)


@lru_cache
def _decoy_hash() -> str:
    return hash_password(token_urlsafe())


def _hash_token(token: str) -> str:
    return sha256(token.encode()).hexdigest()


def issue_token(sessions: Sessions, user_id: UUID, kind: TokenKind, now: datetime) -> IssuedToken:
    token = f"twg_{token_urlsafe(32)}"
    expires_at = now + _LIFETIME[kind]
    with sessions.begin() as db:
        db.add(AccessToken(user_id=user_id, kind=kind, token_hash=_hash_token(token), expires_at=expires_at))
    return IssuedToken(token=token, expires_at=expires_at)


def verify_token(sessions: Sessions, token: str, kinds: Sequence[TokenKind], now: datetime) -> UUID | None:
    with sessions() as db:
        return db.scalar(
            select(AccessToken.user_id).where(
                AccessToken.token_hash == _hash_token(token),
                AccessToken.kind.in_(kinds),
                AccessToken.revoked_at.is_(None),
                AccessToken.expires_at > now,
            )
        )


def revoke_token(sessions: Sessions, token: str, now: datetime) -> None:
    with sessions.begin() as db:
        db.execute(update(AccessToken).where(AccessToken.token_hash == _hash_token(token)).values(revoked_at=now))


def revoke_assistants(ctx: Ctx) -> Revoked:
    """Cuts off every connected assistant at once, without logging the user out.

    Why: a user who sees an assistant misbehave needs one action that stops it.
    """
    with ctx.sessions.begin() as db:
        rows = db.execute(
            update(AccessToken)
            .where(
                AccessToken.user_id == ctx.user_id,
                AccessToken.kind.in_(("mcp", "eval")),
                AccessToken.revoked_at.is_(None),
            )
            .values(revoked_at=ctx.now())
            .returning(AccessToken.id)
        ).all()
    return Revoked(revoked=len(rows))


def _too_far(city: str, home: Point | None) -> Refusal | None:
    lat, lng = CITIES[city]
    if home and distance_km(Point(lat=lat, lng=lng), home) > CITY_RADIUS_KM:
        return Refusal(Code.INVALID_INPUT, f"That pin is not in or near {city}.", "Move it closer to the city.")
    return None


def _columns(profile: EvalProfile | SignupInput) -> dict[str, Any]:
    """What a form says about a user, as it is stored. The same for a new user and for a visitor who signs up."""
    lat, lng = CITIES[profile.city]
    signup = profile if isinstance(profile, SignupInput) else None
    parts = signup.address_parts if signup else None
    line = parts.line() if parts else signup.address if signup else None
    if signup and signup.home:
        lat, lng = signup.home.lat, signup.home.lng
    return {
        "email": signup.email if signup else None,
        "diet": profile.diet,
        "allergens": profile.allergens,
        "city": profile.city,
        "address": line or f"City centre, {profile.city}",
        "address_parts": parts.model_dump() if parts else None,
        "lat": lat,
        "lng": lng,
        "default_budget": profile.budget,
    }


def create_user(
    sessions: Sessions,
    profile: EvalProfile | SignupInput,
    *,
    name: str,
    password_hash: str | None = None,
    is_guest: bool = False,
) -> UUID | None:
    """Returns None if the email is taken."""
    with sessions.begin() as db:
        user_id = db.scalar(
            insert(User)
            .values(name=name, password_hash=password_hash, is_guest=is_guest, **_columns(profile))
            .on_conflict_do_nothing(index_elements=[User.email])
            .returning(User.id)
        )
        if user_id:
            # Every user has a cart row from the start, because it is also their lock.
            db.add(Cart(user_id=user_id, avoid_allergens=[]))
        return user_id


def create_guest(sessions: Sessions, visit: GuestInput) -> UUID:
    """A visitor who wants to look and choose first.

    Nobody has asked for the diet yet, so "nonveg" stands for "nothing excluded" here. It is
    asked before the first order, and the cart is checked against the answer.
    """
    profile = EvalProfile(diet=Diet.NONVEG, city=visit.city)
    user_id = create_user(sessions, profile, name="Guest", is_guest=True)
    assert user_id  # only an email can clash, and a visitor has none
    return user_id


def guest_of(sessions: Sessions, token: str | None, now: datetime) -> UUID | None:
    """The visitor this session belongs to. None for everybody who has an account."""
    user_id = verify_token(sessions, token, ("web",), now) if token else None
    with sessions() as db:
        return db.scalar(select(User.id).where(User.id == user_id, User.is_guest)) if user_id else None


def sign_up(sessions: Sessions, form: SignupInput, guest: Ctx | None = None) -> UUID | Refusal:
    if refusal := _too_far(form.city, form.home):
        return refusal
    password_hash = hash_password(form.password)
    user_id = (
        _become_account(guest, form, password_hash)
        if guest
        else create_user(sessions, form, name=form.name, password_hash=password_hash)
    )
    return user_id or Refusal(Code.EMAIL_TAKEN, "An account with this email already exists.", "Log in instead.")


def _become_account(guest: Ctx, form: SignupInput, password_hash: str) -> UUID | None:
    """The visitor stays the same user, so the cart and the chat are still theirs afterwards.

    The dishes were chosen before anybody asked about the diet. That is safe: the preview
    checks them again, and there was none before this.
    """
    try:
        with user_lock(guest) as db:
            user = _get_user(db, guest)
            if not user.is_guest:
                return None  # A double click: the first one has made the account.
            for column, value in _columns(form).items():
                setattr(user, column, value)
            user.name, user.password_hash, user.is_guest = form.name, password_hash, False
            db.flush()
            record(db, guest, "sign_up", None, {})
            return user.id
    except IntegrityError:
        return None  # The email is the only unique column that changed.


def take_over(account: Ctx, guest_id: UUID) -> bool:
    """Gives an account what its owner chose before logging in. False if their own cart was in the way.

    Why the account's cart wins: nobody was asked whether it may be thrown away. The chat moves
    in any case, so Genie still knows what was chosen and can add it if they want that.
    """
    with user_lock(account) as db:
        mine = db.get_one(Cart, account.user_id)
        theirs = db.scalars(select(Cart).where(Cart.user_id == guest_id).with_for_update()).one()
        chosen = db.scalars(select(CartItem).where(CartItem.user_id == guest_id)).all()
        free = mine.restaurant_id is None
        if free and chosen:
            mine.restaurant_id = theirs.restaurant_id
            db.add_all(
                CartItem(user_id=account.user_id, dish_id=item.dish_id, quantity=item.quantity) for item in chosen
            )
        # An allergy counts whatever happens to the dishes.
        mine.avoid_allergens = sorted({*mine.avoid_allergens, *theirs.avoid_allergens})
        mine.version += 1
        db.execute(update(ChatMessage).where(ChatMessage.user_id == guest_id).values(user_id=account.user_id))
        db.execute(delete(CartItem).where(CartItem.user_id == guest_id))
        theirs.restaurant_id = None
        theirs.version += 1
        moved = [item.dish_id for item in chosen] if free else []
        record(db, account, "take_over_visit", None, {"dishes": moved})
        return free or not chosen


def log_in(sessions: Sessions, email: str, password: str) -> UUID | Refusal:
    with sessions() as db:
        user = db.scalar(select(User).where(User.email == email))
    # Why: checking a password takes noticeable time. Doing the same work for an
    # unknown email hides which emails have accounts.
    stored = user.password_hash if user else None
    matches = _password_matches(password, stored or _decoy_hash())
    return user.id if user and stored and matches else Refusal(Code.LOGIN_FAILED, "Wrong email or password.")


def _describe_profile(user: User) -> ProfileView:
    return ProfileView(
        is_guest=user.is_guest,
        name=user.name,
        email=user.email,
        diet=Diet(user.diet),
        allergens=user.allergens,
        unverified_allergens=unverified_allergens(user.allergens),
        city=user.city,
        address=user.address,
        address_parts=AddressParts(**user.address_parts) if user.address_parts else None,
        home=Point(lat=user.lat, lng=user.lng),
        home_is_pinned=(user.lat, user.lng) != CITIES[user.city],
        budget=user.default_budget,
    )


def _get_user(db: Session, ctx: Ctx) -> User:
    return db.get_one(User, ctx.user_id)


def get_profile(ctx: Ctx) -> ProfileView:
    with ctx.sessions() as db:
        return _describe_profile(_get_user(db, ctx))


def update_profile(ctx: Ctx, patch: ProfilePatch) -> ProfileView | Refusal:
    """Only the web app can call this. No MCP tool changes a profile.

    Why (M5): if a model could edit the diet, allergens or address, injected text
    could ask it to, and every other guardrail would follow the new values.
    """
    changes = patch.model_dump(exclude_unset=True, exclude={"home", "address_parts"})
    with user_lock(ctx) as db:
        user = _get_user(db, ctx)
        city = patch.city or user.city
        if refusal := _too_far(city, patch.home):
            return refusal
        if patch.city and patch.city != user.city:
            user.lat, user.lng = CITIES[city]
            # The old street address is in another city. A new one in this patch replaces this below.
            user.address, user.address_parts = f"City centre, {patch.city}", None
        for field, value in changes.items():
            setattr(user, "default_budget" if field == "budget" else field, value)
        if patch.address_parts:
            user.address, user.address_parts = patch.address_parts.line(), patch.address_parts.model_dump()
        elif patch.address:
            user.address_parts = None  # They would describe the address that was just replaced.
        if patch.home:
            user.lat, user.lng = patch.home.lat, patch.home.lng
        result = _describe_profile(user)
        # Field names only. The audit log does not need a copy of someone's address.
        record(db, ctx, "update_profile", result, {"changed": sorted(patch.model_fields_set)})
        return result
