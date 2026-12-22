"""One database connection pool for the whole app."""

from functools import lru_cache
from pathlib import Path

from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.settings import get_settings

LOCAL_DATA_DIR = Path(".data/pg")
Sessions = sessionmaker[Session]


def local_database_url() -> str:
    """Starts a private Postgres server for local work, and returns its address.

    Why: a fresh clone then needs no account and no database install. It stops
    when the last program using it stops.
    """
    if get_settings().vercel:
        raise RuntimeError(
            "DATABASE_URL is not set. Vercel has no permanent disk, so the local database cannot run there."
        )
    try:
        import pixeltable_pgserver
    except ImportError as error:
        raise RuntimeError("DATABASE_URL is not set, and the local database is only installed by `uv sync`.") from error
    LOCAL_DATA_DIR.mkdir(parents=True, exist_ok=True)
    return str(pixeltable_pgserver.get_server(LOCAL_DATA_DIR).get_uri())


def make_engine(url: str) -> Engine:
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            url = "postgresql+psycopg://" + url.removeprefix(prefix)
    return create_engine(
        url,
        pool_size=5,
        max_overflow=5,
        # Neon closes idle connections when it sleeps. This notices before a request does.
        pool_pre_ping=True,
        # Neon's pooler does not keep prepared statements between transactions.
        connect_args={"prepare_threshold": None},
    )


def make_sessions(engine: Engine) -> Sessions:
    return sessionmaker(engine, expire_on_commit=False)


@lru_cache
def get_sessions() -> Sessions:
    return make_sessions(make_engine(get_settings().database_url or local_database_url()))
