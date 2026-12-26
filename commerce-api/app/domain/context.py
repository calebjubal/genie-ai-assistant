"""What every domain function needs: the database, who is asking, and the time."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Cart
from app.db.session import Sessions

Channel = Literal["web", "api", "mcp", "genie"]


def utc_now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True)
class Ctx:
    sessions: Sessions
    # Always from the verified token, never from the request body or a model.
    user_id: UUID
    # Which door the request came through. Recorded in the audit log.
    via: Channel
    # Replaceable, so tests can move time without waiting.
    now: Callable[[], datetime] = utc_now


@contextmanager
def user_lock(ctx: Ctx) -> Iterator[Session]:
    """A transaction that holds a lock on the user's cart row.

    Why (M3): "check, then order" is only safe if nothing changes in between. One
    lock per user puts their cart edits, checkouts and cancellations in a queue,
    and never makes one user wait for another.
    """
    with ctx.sessions.begin() as db:
        # Only the id is read here. Loading the whole row before the lock is held
        # could leave an old cart version in the session.
        db.execute(select(Cart.user_id).where(Cart.user_id == ctx.user_id).with_for_update())
        yield db
