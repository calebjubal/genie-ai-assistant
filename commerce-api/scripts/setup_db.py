"""Creates the tables, loads the dataset and adds the demo users.

Run with `uv run python -m scripts.setup_db`. For the deployed database, run it on
your own computer with DATABASE_URL set. The dataset never has to be uploaded.
"""

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, make_url

from app.db.seed import seed_catalogue, seed_demo_users
from app.db.session import local_database_url, make_engine, make_sessions
from app.settings import get_settings


def migrate(engine: Engine) -> None:
    config = Config()
    config.set_main_option("script_location", str(Path(__file__).parent.parent / "migrations"))
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")


def main() -> None:
    settings = get_settings()
    # Table changes need a direct connection. Neon's pooler does not keep the session they use.
    url = settings.database_url_unpooled or settings.database_url
    engine = make_engine(url or local_database_url())
    migrate(engine)
    sessions = make_sessions(engine)
    places, dishes = seed_catalogue(sessions, Path(settings.dataset_dir))
    demo = "no demo users, because DEMO_PASSWORD is not set"
    if settings.demo_password:
        demo = f"{seed_demo_users(sessions, settings.demo_password)} new demo users"
    engine.dispose()
    where = make_url(url).host if url else ".data/pg"
    print(f"Database ready at {where}: {places} restaurants, {dishes} dishes, {demo}.")


if __name__ == "__main__":
    main()
