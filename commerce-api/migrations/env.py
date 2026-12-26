"""Connects Alembic to the app's tables and database."""

from alembic import context

from app.db.models import Base
from app.db.session import local_database_url, make_engine
from app.settings import get_settings

connection = context.config.attributes.get("connection")
if connection is None:
    settings = get_settings()
    url = settings.database_url_unpooled or settings.database_url or local_database_url()
    connection = make_engine(url).connect()

context.configure(connection=connection, target_metadata=Base.metadata, compare_type=True)
with context.begin_transaction():
    context.run_migrations()
