import json
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from itertools import count
from pathlib import Path
from typing import Any

import pixeltable_pgserver
import pytest
from fastapi.testclient import TestClient

from app.db.seed import seed_catalogue
from app.db.session import Sessions, get_sessions, make_engine, make_sessions
from app.domain.context import Ctx
from app.domain.result import Refusal
from app.domain.users import create_user
from app.main import app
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


@pytest.fixture(autouse=True)
def _no_weather(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests must not depend on today's rain, nor call another company's service."""
    monkeypatch.setattr("app.domain.suggest.weather_in", lambda city: None)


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
    """A clock the test moves by hand.

    It starts at 20:30 in India, when restaurants with either kind of hours are open.
    """

    time: datetime = field(default_factory=lambda: datetime(2026, 12, 22, 15, tzinfo=UTC))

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


def is_open_at(place: dict[str, Any], minutes: int) -> bool:
    """Opening hours, written a second time and in another way: minutes since midnight in India."""
    start, end = (int(part[:2]) * 60 + int(part[3:]) for part in place["open_hours"].split("-"))
    return place["is_open"] and (minutes - start) % 1440 < (end - start) % 1440


def find_dish(test: Callable[[dict[str, Any], dict[str, Any]], bool]) -> str:
    return next(d["id"] for d in DISHES.values() if test(d, RESTAURANTS[d["restaurant_id"]]))


PASSWORD = "correct horse battery"
PROFILE = {"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}
SECRET = "s" * 32
_addresses = count(1)


@pytest.fixture
def settings(monkeypatch):
    def change(**values):
        for name, value in values.items():
            monkeypatch.setenv(name, value)
        get_settings.cache_clear()

    yield change
    monkeypatch.undo()
    get_settings.cache_clear()


@pytest.fixture
def new_client(sessions, monkeypatch):
    """Every client has its own address, so rate limits do not mix."""
    monkeypatch.setitem(app.dependency_overrides, get_sessions, lambda: sessions)
    # These tests run on the real clock, and must also pass at three in the morning.
    monkeypatch.setattr("app.domain.moment.kitchen_time", lambda now: None)
    return lambda: TestClient(
        app, base_url="http://localhost:8000", headers={"x-real-ip": f"10.0.0.{next(_addresses)}"}
    )


@pytest.fixture
def signed_up(new_client):
    def make(**changes):
        client = new_client()
        email = f"user{next(_addresses)}@x.test"
        form = PROFILE | {"allergens": ["peanuts"], "email": email, "password": PASSWORD, "name": "Asha"}
        answer = client.post("/api/auth/signup", json=form | {"address": "1 MG Road"} | changes)
        assert answer.status_code == 201, answer.text
        client.email = email
        return client

    return make


@pytest.fixture
def assistant(signed_up, new_client):
    """Returns a logged-in browser and an assistant connected to the same account."""
    browser, helper = signed_up(), new_client()
    helper.headers["Authorization"] = f"Bearer {browser.post('/api/tokens').json()['token']}"
    return browser, helper
