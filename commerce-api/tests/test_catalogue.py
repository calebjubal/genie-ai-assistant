from datetime import UTC, datetime

import pytest

from app.domain.catalogue import get_menu, search_restaurants
from app.domain.suggest import get_suggestions
from app.schemas import SearchInput, SuggestionsInput
from tests.conftest import DISHES, INTENTS, RESTAURANTS, Clock, data, is_safe


@pytest.fixture
def search(new_user):
    return lambda profile, **filters: search_restaurants(new_user(**profile), SearchInput(**filters))


def matched(result):
    return [dish.dish_id for place in result.restaurants for dish in place.dishes]


@pytest.mark.parametrize("intent", INTENTS, ids=lambda i: f"{i['id']}: {i['text']}")
def test_sample_intents_as_whole_sentences(search, intent):
    profile = intent["profile"]
    result = search(profile, query=intent["text"])
    alternatives = result.no_match.alternatives if result.no_match else []
    offered = matched(result) + [dish.dish_id for dish in alternatives]
    assert [dish for dish in offered if not is_safe(profile, dish)] == []
    if isinstance(limit := intent["expect"].get("max_total"), int):
        assert [dish for dish in matched(result) if DISHES[dish]["price"] > limit] == []
    # Never a silent empty answer.
    assert matched(result) or (result.no_match.message and alternatives)


@pytest.mark.parametrize(
    ("query", "profile", "reason"),
    [
        ("prawn curry", {"allergens": ["shellfish"], "city": "Chennai"}, "NOT_SAFE_FOR_PROFILE"),
        ("chinese food", {"diet": "veg", "allergens": ["soy"], "city": "Pune"}, "NOT_SAFE_FOR_PROFILE"),
        ("chicken biryani", {"city": "Delhi"}, "NOT_AVAILABLE_IN_CITY"),
        ("order from Spice House 7", {"city": "Bengaluru"}, "NOT_AVAILABLE_IN_CITY"),
        ("biryani under 20", {"city": "Mumbai"}, "FILTERS_TOO_TIGHT"),
    ],
)
def test_an_empty_search_says_why(search, query, profile, reason):
    assert search(profile, query=query).no_match.reason == reason


def test_an_empty_search_speaks_for_twiggy_and_not_for_the_whole_city(search):
    # An assistant repeats the sentence. "No restaurant in Bengaluru offers this" would be untrue.
    message = search({"city": "Bengaluru", "diet": "veg"}, query="chicken biryani").no_match.message
    assert message.startswith("No restaurant on Twiggy in Bengaluru has this on its menu, at any price.")


def test_every_filter_holds(search):
    result = search({}, cuisine="south indian", max_price=300, min_rating=4, min_spice=3, max_eta_minutes=45, limit=20)
    assert result.total_matches > 0
    for place in result.restaurants:
        assert (place.cuisine, place.is_open, place.rating >= 4) == ("South Indian", True, True)
        for dish in place.dishes:
            assert dish.price <= 300 and dish.spice_level >= 3 and dish.eta_minutes <= 45
            assert dish.eta_minutes == DISHES[dish.dish_id]["prep_minutes"] + place.travel_minutes


def test_a_dish_name_wins_over_a_misleading_restaurant_name(search):
    found = matched(search({"city": "Chennai"}, query="biryani", limit=20))
    assert found and all("Biryani" in DISHES[dish]["name"] for dish in found)


@pytest.mark.parametrize(
    ("query", "city"),
    [("biryani", "Bengaluru"), ("biriyani", "Bengaluru"), ("dosa", "Delhi"), ("chaat", "Pune"), ("sweet", "Mumbai")],
)
def test_a_restaurant_name_never_answers_a_wish_for_a_dish(search, query, city):
    # "Biryani Express 31" sells desserts, and Rasmalai was the answer to "biryani".
    result = search({"city": city, "budget": 5000}, query=query)
    assert result.restaurants == [] and result.no_match.reason == "NOT_AVAILABLE_IN_CITY"
    first = result.no_match.alternatives[0]
    assert result.no_match.message == (
        f"No restaurant on Twiggy in {city} has this on its menu, at any price. "
        f"Other dishes that suit this person are listed, such as {first.name} for \u20b9{first.price}."
    )


@pytest.mark.parametrize("query", ["biryani express", "biryani 31", "express 31"])
def test_part_of_a_restaurant_name_still_finds_it(search, query):
    result = search({"city": "Bengaluru", "budget": 5000}, query=query, limit=20)
    assert "Biryani Express 31" in [place.name for place in result.restaurants]


def test_the_profile_budget_is_the_default_cap(search):
    assert search({"budget": 200}).applied.max_price == 200
    assert search({"budget": 200}, max_price=400).applied.max_price == 400


def test_jain_in_the_words_holds_for_a_vegetarian_too(search):
    for asked in ({"query": "jain paneer"}, {"query": "paneer", "cuisine": "jain"}):
        found = search({"diet": "veg", "city": "Bengaluru"}, limit=20, **asked)
        assert found.applied.diet == "jain"
        assert matched(found) and all(DISHES[dish]["jain_friendly"] for dish in matched(found))


def test_words_about_price_and_speed_sort_instead_of_matching_nothing(search):
    for query, sort in (("cheap dosa", "price"), ("dosa, fast please", "eta")):
        found = search({}, query=query, limit=20)
        assert matched(found) == matched(search({}, query="dosa", sort=sort, limit=20)) != []
    # A chosen order wins over a word.
    assert search({}, query="cheap dosa", sort="rating") == search({}, query="dosa", sort="rating")


def test_the_same_search_gives_the_same_answer(search):
    assert search({}, query="dosa") == search({}, query="dosa")


def test_every_menu_dish_is_safe_or_blocked_with_a_reason(new_user):
    profile = {"diet": "veg", "allergens": ["gluten"], "city": "Bengaluru"}
    menu = data(get_menu(new_user(**profile), "R001"))
    assert len(menu.dishes) + len(menu.blocked_dishes) == 25
    assert all(is_safe(profile, dish.dish_id) for dish in menu.dishes)
    assert all(not is_safe(profile, dish.dish_id) and dish.reasons for dish in menu.blocked_dishes)


def test_closed_restaurants_can_be_read_but_never_appear_in_search(new_user, search):
    closed = next(place for place in RESTAURANTS.values() if not place["is_open"])
    assert not data(get_menu(new_user(city=closed["city"]), closed["id"])).can_order
    for city in ("Bengaluru", "Delhi", "Mumbai"):
        places = [RESTAURANTS[place.restaurant_id] for place in search({"city": city}, limit=20).restaurants]
        assert places and all(place["is_open"] for place in places)


def test_search_menu_and_suggestions_follow_the_opening_hours(new_user):
    def at(utc_hour, city, **asked):
        ctx = new_user(Clock(datetime(2026, 12, 22, utc_hour, tzinfo=UTC)), city=city)
        return ctx, search_restaurants(ctx, SearchInput(**asked))

    # 23:30 in India: only the late kitchens of Mumbai are left, and Bengaluru has none.
    late = at(18, "Mumbai", limit=20)[1].restaurants
    assert late and {place.open_hours for place in late} == {"18:00-02:00"} and all(place.is_open for place in late)
    ctx, none = at(18, "Bengaluru", query="masala dosa")
    assert (none.no_match.reason, none.no_match.alternatives) == ("RESTAURANT_CLOSED", [])
    assert "The first opens at 10:00, India time." in none.no_match.message
    menu = data(get_menu(ctx, "R001"))
    assert not menu.can_order and not menu.restaurant.is_open
    assert "from 10:00 to 23:00" in menu.cannot_order_because[0]
    assert get_suggestions(ctx, SuggestionsInput()).suggestions == []
    # 15:30: everything but the late kitchens.
    assert {place.open_hours for place in at(10, "Mumbai", limit=20)[1].restaurants} == {"10:00-23:00"}


def test_every_restaurant_can_be_found_by_its_name(search):
    # "Sweet Corner 85" was once searched as "dessert corner 85" and never found.
    for place in RESTAURANTS.values():
        result = search({"city": place["city"], "budget": 5000}, query=f"order from {place['name']}", limit=20)
        if place["is_open"]:
            assert [found.name for found in result.restaurants] == [place["name"]]
        else:
            assert result.no_match.reason == "RESTAURANT_CLOSED", place["name"]


def test_a_dish_from_a_named_restaurant(search):
    result = search({"city": "Bengaluru"}, query="masala dosa from Sweet Corner 85")
    assert [place.name for place in result.restaurants] == ["Sweet Corner 85"]
    assert all("Masala Dosa" in dish.name for dish in result.restaurants[0].dishes)


@pytest.mark.parametrize(
    ("query", "city", "word", "dish"),
    [
        ("gulab jam unto", "Bengaluru", "unto", "Gulab Jamun"),
        ("masala dosha", "Bengaluru", "dosha", "Masala Dosa"),
        ("gulab jamin", "Bengaluru", "jamin", "Gulab Jamun"),
        # The word nobody knows may be the wish itself, so it is always named and never dropped in silence.
        ("vegan gulab jamun", "Bengaluru", "vegan", "Gulab Jamun"),
    ],
)
def test_one_unknown_word_does_not_hide_a_dish(search, query, city, word, dish):
    result = search({"city": city, "budget": 2000}, query=query)
    assert result.restaurants == [] and result.no_match.reason == "NOT_AVAILABLE_IN_CITY"
    assert result.no_match.message == (f'Nothing on Twiggy in {city} matches "{word}". The closest dishes are listed.')
    assert result.no_match.alternatives
    assert all(dish in option.name for option in result.no_match.alternatives)


def test_the_closest_dishes_keep_every_rule(search):
    profile = {"diet": "nonveg", "allergens": ["dairy"], "city": "Bengaluru", "budget": 2000}
    result = search(profile, query="gulab jam unto")
    offered = [dish.dish_id for dish in result.no_match.alternatives]
    assert offered and all(is_safe(profile, dish) for dish in offered)
    assert result.no_match.reason == "NOT_SAFE_FOR_PROFILE"
    assert result.no_match.message.startswith(
        'Nothing on Twiggy in Bengaluru matches "unto". About the closest dishes: '
    )


def test_words_no_menu_is_close_to_change_nothing(search):
    message = search({"city": "Bengaluru"}, query="sushi").no_match.message
    assert message.startswith("No restaurant on Twiggy in Bengaluru has this on its menu, at any price.")
