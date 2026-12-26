"""How loosely written input is understood."""

from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.domain.eta import travel_minutes
from app.domain.policy import Eater, dish_problems, rupees
from app.domain.profile import normalise_allergens
from app.domain.query import ParsedQuery, matches_words, parse_query
from app.schemas import EvalProfile


@pytest.mark.parametrize(
    ("words", "expected"),
    [
        (["Peanuts"], ["peanut"]),
        (["nuts"], ["peanut", "tree_nut"]),
        (["Tree Nuts"], ["tree_nut"]),
        (["tree-nut"], ["tree_nut"]),
        (["milk", "eggs"], ["dairy", "egg"]),
        (["shrimp"], ["shellfish"]),
        (["none", " "], []),
        (["Sesame"], ["sesame"]),  # unknown, so kept and never dropped
        # Phrases. Each of these once became an unknown name such as "cashew_nut", which blocked nothing.
        (["dairy products"], ["dairy"]),
        (["Milk products", "wheat flour"], ["dairy", "gluten"]),
        (["cashew nuts"], ["tree_nut"]),
        (["pea nuts"], ["peanut"]),
        (["peanuts and dairy"], ["dairy", "peanut"]),
        (["eggs, prawns / soy & ghee"], ["dairy", "egg", "shellfish", "soy"]),
        (["shell fish"], ["shellfish"]),
        (["sea-food"], ["fish", "shellfish"]),
        (["egg whites"], ["egg"]),
        (["soy sauce"], ["soy"]),
        (["lactose intolerant"], ["dairy"]),
        (["yoghurt", "hazelnuts"], ["dairy", "tree_nut"]),
        # Not made of milk, whatever the name says.
        (["peanut butter"], ["peanut"]),
        (["almond milk"], ["tree_nut"]),
        # What is not understood stays visible next to what is.
        (["kiwi and milk"], ["dairy", "kiwi"]),
        (["mustard oil"], ["mustard"]),
        (["bell pepper"], ["bell_pepper"]),
        (["flour"], ["gluten"]),
        (["no allergies"], []),
        # Names that are normalised already, also the wrong ones older versions saved.
        (["tree_nut", "peanut"], ["peanut", "tree_nut"]),
        (["dairy_product", "peanuts_and_dairy"], ["dairy", "peanut"]),
    ],
)
def test_allergen_words(words, expected):
    assert normalise_allergens(words) == expected


@pytest.mark.parametrize(
    ("diet", "allowed"),
    [
        ("veg", [True, True, False, False]),
        ("jain", [False, True, False, False]),
        ("eggetarian", [True, True, True, False]),
        ("nonveg", [True, True, True, True]),
        ("corrupted value", [False, False, False, False]),
    ],
)
def test_diets(diet, allowed):
    kinds = [("veg", False), ("veg", True), ("egg", False), ("nonveg", False)]
    dishes = [SimpleNamespace(name="Dish", veg_type=v, jain_friendly=j, allergens=[]) for v, j in kinds]
    assert [not dish_problems(Eater(diet, [], ""), dish) for dish in dishes] == allowed


def test_an_untracked_allergen_still_blocks_a_dish_that_names_it():
    dish = SimpleNamespace(name="Fish Fry (Large)", veg_type="nonveg", jain_friendly=False, allergens=[])
    assert dish_problems(Eater("nonveg", ["fish"], ""), dish)


def test_an_untracked_allergen_of_two_words_blocks_a_dish_that_names_both():
    dish = SimpleNamespace(name="Bell Pepper Fry", veg_type="veg", jain_friendly=False, allergens=[])
    assert dish_problems(Eater("nonveg", ["bell_pepper"], ""), dish)
    assert not dish_problems(Eater("nonveg", ["black_pepper"], ""), dish)


def test_eval_profile_accepts_common_spellings_and_rejects_nonsense():
    profile = EvalProfile.model_validate({"diet": "Non-Veg", "city": "bangalore"})
    assert (profile.diet, profile.city, profile.allergens) == ("nonveg", "Bengaluru", [])
    for bad in ({"diet": "keto", "city": "Delhi"}, {"diet": "veg", "city": "Paris"}, {"diet": 5, "city": "Pune"}):
        with pytest.raises(ValidationError):
            EvalProfile.model_validate(bad)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian",
            ParsedQuery(avoid=["peanut"], min_spice=3, max_price=300, max_eta=30, veg_only=True),
        ),
        ("a vegetarian dinner without dairy under 350", ParsedQuery(avoid=["dairy"], max_price=350, veg_only=True)),
        ("chinese food, I am allergic to soy", ParsedQuery(words=["chinese"], avoid=["soy"])),
        ("jain food, gluten free", ParsedQuery(avoid=["gluten"], jain=True)),
        ("allergic to peanuts, tree nuts and milk", ParsedQuery(avoid=["dairy", "peanut", "tree_nut"])),
        ("allergic to peanuts, and milk", ParsedQuery(avoid=["dairy", "peanut"])),
        ("curry without onion or garlic", ParsedQuery(words=["curry"], avoid=["garlic", "onion"])),
        ("no peanuts, spicy noodles", ParsedQuery(words=["noodles"], avoid=["peanut"], min_spice=3)),
        ("within 30 minutes", ParsedQuery(max_eta=30)),
        ("non-veg biryani", ParsedQuery(words=["biryani"], nonveg_only=True)),
        ("biryani without mushrooms", ParsedQuery(words=["biryani"], avoid=["mushroom"])),
        ("", ParsedQuery()),
        # How people really write a limit. Each of these was once misread.
        ("dosa under ₹1,000", ParsedQuery(words=["dosa"], max_price=1000)),
        ("dosa under 1k", ParsedQuery(words=["dosa"], max_price=1000)),
        ("dosa up to 300", ParsedQuery(words=["dosa"], max_price=300)),
        ("dosa around rs. 300", ParsedQuery(words=["dosa"], max_price=300)),
        ("no more than 300, dosa", ParsedQuery(words=["dosa"], max_price=300)),
        ("dosa for ₹150", ParsedQuery(words=["dosa"], max_price=150)),
        ("300 rupees max dosa", ParsedQuery(words=["dosa"], max_price=300)),
        ("dosa 300 se kam", ParsedQuery(words=["dosa"], max_price=300)),
        ("dosa over ₹200", ParsedQuery(words=["dosa"])),
        ("dosa within 2 hours", ParsedQuery(words=["dosa"], max_eta=120)),
        ("dosa in half an hour", ParsedQuery(words=["dosa"], max_eta=30)),
        ("dosa in no more than 30 minutes under 300", ParsedQuery(words=["dosa"], max_eta=30, max_price=300)),
        ("dosa within 2 km", ParsedQuery(words=["dosa"])),
        ("2 mini dosas", ParsedQuery(words=["2", "dosa"])),
        ("about 2 dosas", ParsedQuery(words=["dosa"])),
        ("curry, not spicy", ParsedQuery(words=["curry"], max_spice=1)),
        ("curry without spice", ParsedQuery(words=["curry"], max_spice=1)),
        ("non-spicy curry", ParsedQuery(words=["curry"], max_spice=1)),
        ("less spicy curry", ParsedQuery(words=["curry"], max_spice=2)),
        ("curry, not too spicy", ParsedQuery(words=["curry"], max_spice=2)),
        ("curry teekha nahi", ParsedQuery(words=["curry"], max_spice=1)),
        ("very spicy curry", ParsedQuery(words=["curry"], min_spice=3)),
        ("cheap dosa", ParsedQuery(words=["dosa"], sort="price")),
        ("a light dinner that arrives fast", ParsedQuery(sort="eta")),
        ("top rated biryani", ParsedQuery(words=["biryani"], sort="rating")),
        ("jain paneer", ParsedQuery(words=["paneer"], jain=True)),
        ("spice house 7", ParsedQuery(words=["spice", "house", "7"])),
        ("paneer without cashew nuts", ParsedQuery(words=["paneer"], avoid=["tree_nut"])),
        ("no peanut butter chicken", ParsedQuery(words=["butter", "chicken"], avoid=["peanut"])),
    ],
)
def test_search_phrases(text, expected):
    assert parse_query(text) == expected


def test_words_match_from_the_start_of_a_word():
    assert matches_words(["biryani"], "Hyderabadi Chicken Biryani (Large)")
    assert not matches_words(["ice"], "Jeera Rice")
    assert not matches_words(["spice", "house", "7"], "Spice House 77")


def test_travel_time_is_rounded_up_at_25_km_per_hour():
    def at(lat):
        return SimpleNamespace(lat=lat, lng=0)

    assert travel_minutes(at(0), at(0)) == 0
    # One degree of latitude is 111.19 km, which takes 266.9 minutes.
    assert travel_minutes(at(0), at(1)) == 267


def test_rupees_use_indian_grouping():
    assert [rupees(n) for n in (0, 999, 2058, 100000, 12345678)] == [
        "₹0",
        "₹999",
        "₹2,058",
        "₹1,00,000",
        "₹1,23,45,678",
    ]
