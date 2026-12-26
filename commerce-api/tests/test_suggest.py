"""Suggestions by time and weather (bonus): always real, safe, open, and from the cart's own restaurant."""

import re
from datetime import UTC, datetime

import pytest

from app.domain import moment
from app.domain.cart import add_to_cart
from app.domain.suggest import _DISHES, get_suggestions
from app.schemas import AddItemInput, SuggestionsInput, Weather
from tests.conftest import DISHES, RESTAURANTS, Clock, data, find_dish, is_open_at, is_safe

TEN_AM, NOON, FIVE_PM, NINE_PM, ONE_AM = (
    datetime(2026, 12, 22, *at, tzinfo=UTC) for at in ((4, 30), (6, 30), (11, 30), (15, 30), (19, 30))
)
PROFILES = [
    {"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500},
    {"diet": "jain", "allergens": ["dairy"], "city": "Mumbai", "budget": 400},
    {"diet": "nonveg", "allergens": ["shellfish", "egg"], "city": "Chennai", "budget": None},
]


def suggest(ctx, **asked):
    return get_suggestions(ctx, SuggestionsInput(**asked))


def base(dish_id):
    return re.sub(r" \(.*\)$", "", DISHES[dish_id]["name"])


def weather(monkeypatch, sky, degrees=20):
    monkeypatch.setattr("app.domain.suggest.weather_in", lambda city: Weather(sky=sky, temperature_c=degrees))


def test_every_dish_name_of_the_dataset_is_known():
    assert {base(dish_id) for dish_id in DISHES} == set(_DISHES)


@pytest.mark.parametrize("profile", PROFILES)
@pytest.mark.parametrize("sky", ["rain", "hot", "cold", "mild"])
def test_only_safe_and_open_dishes_with_a_reason(new_user, monkeypatch, profile, sky):
    weather(monkeypatch, sky)
    for time in (TEN_AM, NOON, FIVE_PM, NINE_PM, ONE_AM):
        found = suggest(new_user(Clock(time), **profile))
        assert not found.goes_with_cart
        for dish in found.suggestions:
            assert is_safe(profile, dish.dish_id)
            at = (time.hour * 60 + time.minute + 330) % 1440
            assert is_open_at(RESTAURANTS[dish.restaurant.restaurant_id], at)
            assert dish.because
            assert profile["budget"] is None or dish.price <= profile["budget"]


def test_a_side_comes_from_the_carts_restaurant_and_says_what_it_goes_with(new_user):
    profile = PROFILES[0]
    tried = 0
    for dish_id, dish in DISHES.items():
        if base(dish_id) != "Masala Dosa" or not is_safe(profile, dish_id):
            continue
        ctx = new_user(Clock(TEN_AM), **profile)
        data(add_to_cart(ctx, AddItemInput(dish_id=dish_id)))
        found = suggest(ctx)
        assert found.goes_with_cart
        for side in found.suggestions:
            tried += 1
            assert is_safe(profile, side.dish_id)
            assert DISHES[side.dish_id]["restaurant_id"] == dish["restaurant_id"]
            assert base(side.dish_id) != "Masala Dosa"
            assert side.because[0] == "goes well with Masala Dosa"
    assert tried


def test_a_side_that_breaks_the_budget_says_so(new_user):
    dish_id = find_dish(lambda d, r: r["is_open"] and r["city"] == "Bengaluru" and d["name"].startswith("Dal Makhani"))
    ctx = new_user(diet="veg", budget=DISHES[dish_id]["price"] + 1)
    data(add_to_cart(ctx, AddItemInput(dish_id=dish_id)))
    sides = suggest(ctx).suggestions
    assert sides
    assert all("over your usual" in side.because[-1] for side in sides)


def test_an_allergy_from_chat_counts_here_too(new_user):
    ctx = new_user(Clock(FIVE_PM), diet="veg")
    assert all("gluten" not in dish.allergens for dish in suggest(ctx, avoid_allergens=["wheat"]).suggestions)


def test_the_hour_and_the_weather_change_the_answer(new_user, monkeypatch):
    morning, tea = suggest(new_user(Clock(TEN_AM), diet="veg")), suggest(new_user(Clock(FIVE_PM), diet="veg"))
    assert (morning.moment.part_of_day, tea.moment.part_of_day) == ("breakfast", "tea time")
    assert (morning.moment.local_time, morning.moment.weather) == ("10:00", None)
    assert {d.name for d in morning.suggestions} != {d.name for d in tea.suggestions}
    weather(monkeypatch, "rain")
    wet = suggest(new_user(Clock(FIVE_PM), diet="veg"))
    assert all("good in the rain" in dish.because for dish in wet.suggestions)


@pytest.mark.parametrize(
    ("current", "sky"),
    [((24, 0.4, 3), "rain"), ((24, 0, 95), "rain"), ((36, 0, 0), "hot"), ((12, 0, 0), "cold"), ((24, 0, 0), "mild")],
)
def test_reads_the_weather(current, sky):
    fields = dict(zip(("temperature_2m", "precipitation", "weather_code"), current, strict=True))
    assert moment.describe_weather(fields).sky == sky


def test_a_weather_service_that_is_down_is_asked_once_and_never_breaks_anything(monkeypatch):
    asked = []

    def down(city):
        asked.append(city)
        raise TimeoutError

    monkeypatch.setattr(moment, "_ask", down)
    monkeypatch.setattr(moment, "_known", {})
    assert moment.weather_in("Pune") is None
    assert moment.weather_in("Pune") is None
    assert asked == ["Pune"]


def test_over_http(signed_up, new_client):
    assert new_client().get("/api/suggestions").status_code == 401
    answer = signed_up().get("/api/suggestions", params={"avoid_allergens": "milk,soy"})
    assert answer.status_code == 200, answer.text
    for dish in answer.json()["suggestions"]:
        assert not {"dairy", "soy", "peanut"} & set(dish["allergens"])
        assert RESTAURANTS[dish["restaurant"]["restaurant_id"]]["is_open"]
