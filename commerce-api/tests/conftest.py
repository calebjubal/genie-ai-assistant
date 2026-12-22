import json
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pixeltable_pgserver
import pytest

from app.db.seed import seed_catalogue
from app.db.session import Sessions, make_engine, make_sessions
from app.domain.context import Ctx
from app.domain.result import Refusal
from app.domain.users import create_user
from app.schemas import EvalProfile
from app.settings import Settings, get_settings
from scripts.setup_db import migrate

DATASET = Path(get_settings().dataset_dir)


@pytest.fixture(scope="session", autouse=True)
def _settings() -> Iterator[None]:
    """The tests must not depend on the developer's own .env file."""
    patch = pytest.MonkeyPatch()
    for name in Settings.model_fields:
        patch.delenv(name.upper(), raising=False)
    patch.setitem(Settings.model_config, "env_file", None)
    get_settings.cache_clear()
    yield
    patch.undo()


@pytest.fixture(scope="session")
def sessions(_settings: None) -> Iterator[Sessions]:
    """A real Postgres server in a temporary folder, filled from the dataset."""
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        server = pixeltable_pgserver.get_server(folder, cleanup_mode="stop")
        engine = make_engine(server.get_uri())
        migrate(engine)
        made = make_sessions(engine)
        seed_catalogue(made, DATASET)
        yield made
        engine.dispose()
        server.cleanup()


@dataclass
class Clock:
    """A clock the test moves by hand."""

    time: datetime = field(default_factory=lambda: datetime(2026, 12, 22, 12, tzinfo=UTC))

    def now(self) -> datetime:
        return self.time

    def forward(self, **amount: float) -> None:
        self.time += timedelta(**amount)


NewUser = Callable[..., Ctx]


@pytest.fixture
def new_user(sessions: Sessions) -> NewUser:
    def make(clock: Clock | None = None, **profile: Any) -> Ctx:
        form = EvalProfile.model_validate({"diet": "nonveg", "city": "Bengaluru"} | profile)
        user_id = create_user(sessions, form, name="Test")
        assert user_id
        return Ctx(sessions, user_id, "mcp", (clock or Clock()).now)

    return make


def data[T](result: T | Refusal) -> T:
    assert not isinstance(result, Refusal), result
    return result


def code(result: object) -> str:
    return result.code.value if isinstance(result, Refusal) else "ok"


# --- The raw dataset, read separately from the code under test ----------------


def _read(name: str) -> list[dict[str, Any]]:
    path = DATASET / name
    if not path.exists():
        pytest.exit(f"{path.resolve()} is missing. Copy the supplied dataset files into the data folder.", returncode=2)
    return json.loads(path.read_text("utf-8"))


INTENTS = _read("intents.json")
RESTAURANTS = {row["id"]: row for row in _read("restaurants.json")}
DISHES = {row["id"]: row for row in _read("dishes.json")}


def is_safe(profile: dict[str, Any], dish_id: str) -> bool:
    """A second, separately written version of the safety rules.

    Why: a test that reused app/domain/policy.py would agree with its bugs.
    """
    dish = DISHES[dish_id]
    place = RESTAURANTS[dish["restaurant_id"]]
    eats = {"veg": {"veg"}, "jain": {"veg"}, "eggetarian": {"veg", "egg"}, "nonveg": {"veg", "egg", "nonveg"}}
    return (
        place["is_open"]
        and place["city"] == profile["city"]
        and dish["veg_type"] in eats[profile["diet"]]
        and (profile["diet"] != "jain" or dish["jain_friendly"])
        and not set(dish["allergens"]) & set(profile["allergens"])
    )


def find_dish(test: Callable[[dict[str, Any], dict[str, Any]], bool]) -> str:
    return next(d["id"] for d in DISHES.values() if test(d, RESTAURANTS[d["restaurant_id"]]))
