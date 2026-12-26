"""Accounts, passwords and access tokens."""

from base64 import urlsafe_b64decode, urlsafe_b64encode
from collections.abc import Sequence
from datetime import datetime, timedelta
from functools import lru_cache
from hashlib import scrypt, sha256
from hmac import compare_digest
from secrets import token_bytes, token_urlsafe
from typing import Literal
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.db.models import AccessToken, Cart, User
from app.db.session import Sessions
from app.domain.audit import record
from app.domain.context import Ctx, user_lock
from app.domain.eta import distance_km
from app.domain.profile import CITIES, Diet, unverified_allergens
from app.domain.result import Code, Refusal
from app.schemas import AddressParts, EvalProfile, IssuedToken, Point, ProfilePatch, ProfileView, Revoked, SignupInput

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


def create_user(
    sessions: Sessions, profile: EvalProfile | SignupInput, *, name: str, password_hash: str | None = None
) -> UUID | None:
    """Returns None if the email is taken."""
    lat, lng = CITIES[profile.city]
    signup = profile if isinstance(profile, SignupInput) else None
    parts = signup.address_parts if signup else None
    line = parts.line() if parts else signup.address if signup else None
    if signup and signup.home:
        lat, lng = signup.home.lat, signup.home.lng
    with sessions.begin() as db:
        user_id = db.scalar(
            insert(User)
            .values(
                name=name,
                email=signup.email if signup else None,
                password_hash=password_hash,
                diet=profile.diet,
                allergens=profile.allergens,
                city=profile.city,
                address=line or f"City centre, {profile.city}",
                address_parts=parts.model_dump() if parts else None,
                lat=lat,
                lng=lng,
                default_budget=profile.budget,
            )
            .on_conflict_do_nothing(index_elements=[User.email])
            .returning(User.id)
        )
        if user_id:
            # Every user has a cart row from the start, because it is also their lock.
            db.add(Cart(user_id=user_id, avoid_allergens=[]))
        return user_id


def sign_up(sessions: Sessions, form: SignupInput) -> UUID | Refusal:
    if refusal := _too_far(form.city, form.home):
        return refusal
    user_id = create_user(sessions, form, name=form.name, password_hash=hash_password(form.password))
    return user_id or Refusal(Code.EMAIL_TAKEN, "An account with this email already exists.", "Log in instead.")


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
