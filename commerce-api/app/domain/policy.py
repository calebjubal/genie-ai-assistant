"""The only place that decides whether a dish or a cart is allowed.

Why (M5): search, menu, add, preview and place all call these functions, so the
rules cannot drift apart. They are pure: no database, no clock, no model. The idea
of one policy that runs again at the moment of payment comes from
github.com/Sanchay117/nightclerk.
"""

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import time
from typing import Protocol

from app.domain.profile import TRACKED_ALLERGENS, singular
from app.domain.result import Code

HIGH_VALUE_LIMIT = 2000
"""Above this total, one "yes" is not enough. A constant, so changing it shows up in review."""
MAX_QUANTITY = 50


@dataclass(frozen=True)
class Eater:
    diet: str
    allergens: Sequence[str]
    city: str


class DishFacts(Protocol):
    @property
    def name(self) -> str: ...
    @property
    def veg_type(self) -> str: ...
    @property
    def jain_friendly(self) -> bool: ...
    @property
    def allergens(self) -> Sequence[str]: ...


class RestaurantFacts(Protocol):
    @property
    def name(self) -> str: ...
    @property
    def city(self) -> str: ...
    @property
    def is_open(self) -> bool: ...
    @property
    def open_hours(self) -> str: ...


@dataclass(frozen=True)
class Problem:
    code: Code
    message: str


def rupees(amount: int) -> str:
    """Indian digit grouping: 100000 becomes ₹1,00,000."""
    digits = str(amount)
    head, tail = digits[:-3], digits[-3:]
    head = re.sub(r"(?<=\d)(?=(\d\d)+$)", ",", head)
    return f"₹{head},{tail}" if head else f"₹{tail}"


def _diet_allows(diet: str, dish: DishFacts) -> bool:
    match diet:
        case "nonveg":
            return True
        case "eggetarian":
            return dish.veg_type in ("veg", "egg")
        case "veg":
            return dish.veg_type == "veg"
        case "jain":
            return dish.veg_type == "veg" and dish.jain_friendly
        case _:
            # Why: an unknown diet must block everything, not allow everything.
            return False


def _contains(dish: DishFacts, allergen: str) -> bool:
    if allergen in TRACKED_ALLERGENS:
        return allergen in dish.allergens
    # The dataset has no "fish" allergen, but "Fish Fry" is still a clear no.
    return set(allergen.split("_")) <= {singular(word) for word in re.split(r"[^a-z]+", dish.name.lower())}


def dish_problems(eater: Eater, dish: DishFacts) -> list[Problem]:
    """Reasons this person must not be served this dish. Empty means it is safe."""
    problems = []
    if hits := [a.replace("_", " ") for a in eater.allergens if _contains(dish, a)]:
        problems.append(Problem(Code.ALLERGEN, f"{dish.name} contains {' and '.join(hits)}, which you avoid."))
    if not _diet_allows(eater.diet, dish):
        only_jain = eater.diet == "jain" and dish.veg_type == "veg"
        why = "is not Jain-friendly" if only_jain else f"does not fit a {eater.diet} diet"
        problems.append(Problem(Code.DIET, f"{dish.name} {why}."))
    return problems


def _hours(restaurant: RestaurantFacts) -> tuple[time, time]:
    opens, closes = restaurant.open_hours.split("-")
    return time.fromisoformat(opens), time.fromisoformat(closes)


def takes_orders(restaurant: RestaurantFacts, at: time | None) -> bool:
    """The one answer to "is it open?". `at` is the time in India, or None if hours do not count.

    Why both facts: `is_open: false` in the dataset means closed for good. The others are
    open, but only within their own hours.
    """
    if not restaurant.is_open or at is None:
        return restaurant.is_open
    opens, closes = _hours(restaurant)
    # 18:00-02:00 goes past midnight, so it is open after the first time or before the second.
    return opens <= at < closes if opens < closes else at >= opens or at < closes


def next_opening(restaurants: Iterable[RestaurantFacts], at: time) -> str | None:
    """When the first of these closed restaurants opens, as "10:00". None: they are all closed for good."""
    opening = [_hours(place)[0] for place in restaurants if place.is_open]
    # Later today comes before tomorrow morning.
    return min(opening, key=lambda opens: (opens < at, opens)).strftime("%H:%M") if opening else None


def closed_message(restaurant: RestaurantFacts) -> str:
    if not restaurant.is_open:
        return f"{restaurant.name} is closed and cannot take orders."
    opens, closes = restaurant.open_hours.split("-")
    return f"{restaurant.name} is closed now. It takes orders from {opens} to {closes}, India time."


def restaurant_problems(eater: Eater, restaurant: RestaurantFacts, at: time | None) -> list[Problem]:
    """Reasons this restaurant cannot serve this person right now."""
    problems = []
    if not takes_orders(restaurant, at):
        problems.append(Problem(Code.RESTAURANT_CLOSED, closed_message(restaurant)))
    if restaurant.city != eater.city:
        message = f"{restaurant.name} is in {restaurant.city} and does not deliver to {eater.city}."
        problems.append(Problem(Code.OUT_OF_AREA, message))
    return problems


@dataclass(frozen=True)
class Check:
    name: str
    problems: list[Problem] = field(default_factory=list)

    @property
    def passed(self) -> bool:
        return not self.problems


def check_cart(
    eater: Eater,
    restaurant: RestaurantFacts | None,
    dishes: Sequence[DishFacts],
    total: int,
    max_total: int | None = None,
    *,
    at: time | None,
) -> list[Check]:
    """Every rule an order must meet, as named results.

    Why named: the preview shows them and the audit log stores them, so a person
    can see which rules were checked and not only that "it was fine".
    """
    of_dishes = [p for dish in dishes for p in dish_problems(eater, dish)]
    of_place = restaurant_problems(eater, restaurant, at) if restaurant else []

    def only(problems: list[Problem], code: Code) -> list[Problem]:
        return [p for p in problems if p.code == code]

    empty = [] if dishes and restaurant else [Problem(Code.CART_EMPTY, "The cart is empty.")]
    over = []
    if max_total is not None and total > max_total:
        message = f"The total is {rupees(total)}, over the {rupees(max_total)} limit for this order."
        over = [Problem(Code.OVER_REQUEST_LIMIT, message)]
    return [
        Check("cart_has_items", empty),
        Check("allergens", only(of_dishes, Code.ALLERGEN)),
        Check("diet", only(of_dishes, Code.DIET)),
        Check("restaurant_open", only(of_place, Code.RESTAURANT_CLOSED)),
        Check("delivers_to_city", only(of_place, Code.OUT_OF_AREA)),
        Check("within_request_limit", over),
    ]
