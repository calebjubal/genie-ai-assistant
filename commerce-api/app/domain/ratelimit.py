"""Fixed-window request counting, shared by every copy of the app."""

from datetime import datetime

from sqlalchemy import delete
from sqlalchemy.dialects.postgresql import insert

from app.db.models import RateLimit
from app.db.session import Sessions


def within_limit(sessions: Sessions, key: str, limit: int, now: datetime) -> bool:
    """Counts one request. Returns False once `limit` is passed in the current minute."""
    window = now.replace(second=0, microsecond=0)
    with sessions.begin() as db:
        count = db.scalar(
            insert(RateLimit)
            .values(key=key, window_start=window, count=1)
            .on_conflict_do_update(
                index_elements=[RateLimit.key, RateLimit.window_start], set_={"count": RateLimit.count + 1}
            )
            .returning(RateLimit.count)
        )
        if count == 1:
            # The first request of a new window clears that key's old rows, so no cleanup job is needed.
            db.execute(delete(RateLimit).where(RateLimit.key == key, RateLimit.window_start < window))
    return count is not None and count <= limit
