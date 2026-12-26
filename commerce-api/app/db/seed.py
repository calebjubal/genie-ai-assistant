"""Loads the supplied dataset and the demo users. Safe to run again."""

import json
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, TypeAdapter
from sqlalchemy.dialects.postgresql import insert

from app.db.models import Base, Dish, Restaurant
from app.db.session import Sessions
from app.domain.profile import Diet
from app.domain.result import Refusal
from app.domain.users import sign_up
from app.schemas import SignupInput


# Why: checked on load, so a damaged file stops here with a clear message and not
# later as a dish with no allergens.
class RestaurantRow(BaseModel):
    id: str
    name: str
    city: str
    cuisine: str
    description: str
    lat: float
    lng: float
    rating: float
    open_hours: str = Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$")
    is_open: bool
    price_band: int


class DishRow(BaseModel):
    id: str
    restaurant_id: str
    name: str
    veg_type: Literal["veg", "egg", "nonveg"]
    jain_friendly: bool
    spice_level: int
    allergens: list[Literal["gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"]]
    price: int
    prep_minutes: int
    rating: float


def _read(path: Path) -> Any:
    if not path.exists():
        raise SystemExit(
            f"{path.resolve()} is missing. The dataset is not in the repository: copy the supplied files into "
            "the data folder, or set DATASET_DIR to their folder."
        )
    return json.loads(path.read_text("utf-8"))


def _upsert(sessions: Sessions, table: type[Base], rows: list[dict[str, Any]]) -> int:
    with sessions.begin() as db:
        # In batches, because Postgres allows 65,535 values in one statement.
        for start in range(0, len(rows), 1000):
            statement = insert(table).values(rows[start : start + 1000])
            changes = {name: statement.excluded[name] for name in rows[0] if name != "id"}
            db.execute(statement.on_conflict_do_update(index_elements=["id"], set_=changes))
    return len(rows)


def seed_catalogue(sessions: Sessions, folder: Path) -> tuple[int, int]:
    places = TypeAdapter(list[RestaurantRow]).validate_python(_read(folder / "restaurants.json"))
    dishes = TypeAdapter(list[DishRow]).validate_python(_read(folder / "dishes.json"))
    place_rows = [
        place.model_dump(exclude={"description"}) | {"description_untrusted": place.description} for place in places
    ]
    return _upsert(sessions, Restaurant, place_rows), _upsert(sessions, Dish, [dish.model_dump() for dish in dishes])


# Email, name, diet, allergens, city, budget
_DEMO_USERS: list[tuple[str, str, str, list[str], str, int]] = [
    ("veg@twiggy.test", "Asha", "veg", ["peanut"], "Bengaluru", 500),
    ("jain@twiggy.test", "Jinesh", "jain", ["gluten"], "Mumbai", 500),
    ("egg@twiggy.test", "Esha", "eggetarian", [], "Hyderabad", 500),
    ("nonveg@twiggy.test", "Naveen", "nonveg", ["shellfish"], "Chennai", 800),
]


def seed_demo_users(sessions: Sessions, password: str) -> int:
    """Returns how many were created. Existing ones keep their password and orders."""
    created = 0
    for email, name, diet, allergens, city, budget in _DEMO_USERS:
        form = SignupInput(
            email=email,
            password=password,
            name=name,
            diet=Diet(diet),
            allergens=allergens,
            city=city,
            address=f"City centre, {city}",
            budget=budget,
        )
        created += not isinstance(sign_up(sessions, form), Refusal)
    return created
