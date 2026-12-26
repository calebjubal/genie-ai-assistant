"""A per-user record of every change that was allowed or refused.

Why: when someone asks "why did it order that?", the answer should come from a
record and not from a model's memory. Each row carries the hash of the row before
it, so an edited or deleted row is detectable. The hash-chained trail is a pattern
shared by copyhold, warden and nightclerk (see ARCHITECTURE.md).

Limit: the hashes are not signed. Someone with write access to the database could
rebuild the whole chain, and removing the newest rows leaves no gap.
"""

import json
from datetime import UTC
from hashlib import sha256
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import AuditEntry
from app.domain.context import Ctx
from app.domain.result import Refusal
from app.schemas import AuditTrail, AuditView

_FIRST = "0" * 64


def _hash(previous: str, entry: AuditEntry) -> str:
    content = {
        "user_id": str(entry.user_id),
        "at": entry.at.astimezone(UTC).isoformat(),
        "via": entry.via,
        "action": entry.action,
        "outcome": entry.outcome,
        "detail": entry.detail,
    }
    # Sorted, because Postgres does not keep the key order of jsonb.
    return sha256((previous + json.dumps(content, sort_keys=True)).encode()).hexdigest()


def record(db: Session, ctx: Ctx, action: str, result: object, detail: dict[str, Any]) -> None:
    """Must run inside user_lock, or two rows could follow the same one."""
    if isinstance(result, Refusal):
        detail = {**detail, "code": result.code.value, "reason": result.message}
    last = db.scalar(
        select(AuditEntry.hash).where(AuditEntry.user_id == ctx.user_id).order_by(AuditEntry.id.desc()).limit(1)
    )
    entry = AuditEntry(
        user_id=ctx.user_id,
        at=ctx.now(),
        via=ctx.via,
        action=action,
        outcome="refused" if isinstance(result, Refusal) else "allowed",
        detail=detail,
        prev_hash=last or _FIRST,
    )
    entry.hash = _hash(entry.prev_hash, entry)
    db.add(entry)


def read_audit(ctx: Ctx, newest: int | None = None) -> AuditTrail:
    """Always checks the whole chain. `newest` only limits how many entries are returned."""
    with ctx.sessions() as db:
        rows = db.scalars(select(AuditEntry).where(AuditEntry.user_id == ctx.user_id).order_by(AuditEntry.id)).all()
    previous, broken_at = _FIRST, None
    for row in rows:
        if row.prev_hash != previous or row.hash != _hash(previous, row):
            broken_at = row.id
            break
        previous = row.hash
    entries = [
        AuditView.model_validate(row, from_attributes=True)
        for row in rows[max(0, len(rows) - newest) if newest is not None else 0 :]
    ]
    return AuditTrail(intact=broken_at is None, broken_at=broken_at, entries=entries)
