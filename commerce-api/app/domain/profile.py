"""Diets, allergens and cities, and how loosely written input maps onto them."""

import re
from collections.abc import Iterable
from enum import StrEnum


class Diet(StrEnum):
    VEG = "veg"
    JAIN = "jain"
    EGGETARIAN = "eggetarian"
    NONVEG = "nonveg"


TRACKED_ALLERGENS = frozenset({"gluten", "tree_nut", "peanut", "soy", "dairy", "egg", "shellfish"})
"""The only allergens the dataset records."""

_ALLERGEN_WORDS: dict[str, tuple[str, ...]] = {
    # Someone who says only "nuts" may mean either kind, so assume both.
    "nut": ("peanut", "tree_nut"),
    # Fish is not tracked by the dataset, so it is kept and handled as unverified.
    "seafood": ("shellfish", "fish"),
    **{word: ("peanut",) for word in ("peanut", "groundnut", "moongphali")},
    **{word: ("tree_nut",) for word in (
        "tree_nut", "treenut", "cashew", "almond", "walnut", "pistachio", "kaju", "badam")},
    **{word: ("dairy",) for word in (
        "dairy", "milk", "lactose", "cheese", "butter", "ghee", "curd", "cream", "paneer")},
    **{word: ("gluten",) for word in ("gluten", "wheat", "maida", "atta")},
    **{word: ("soy",) for word in ("soy", "soya", "soybean", "tofu")},
    **{word: ("egg",) for word in ("egg", "anda")},
    **{word: ("shellfish",) for word in ("shellfish", "shrimp", "prawn", "crab", "lobster")},
}  # fmt: skip

ALLERGEN_PATTERN = rf"(?:tree[\s-]nut|{'|'.join(w for w in _ALLERGEN_WORDS if w != 'tree_nut')})s?"
"""Matches any allergen word we know, for reading lists such as "peanuts, soy and milk"."""


def singular(word: str) -> str:
    return word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word


def normalise_allergens(words: Iterable[str]) -> list[str]:
    """Maps "Peanuts", "tree nuts" or "milk" to the dataset's names.

    Why (M5): a word we do not know is kept, never dropped. Silently ignoring an
    allergy is the one mistake here that could hurt somebody.
    """
    found: set[str] = set()
    for raw in words:
        word = singular(re.sub(r"[\s-]+", "_", raw.strip().lower()))
        if word and word != "none":
            found.update(_ALLERGEN_WORDS.get(word, (word,)))
    return sorted(found)


def unverified_allergens(allergens: Iterable[str]) -> list[str]:
    """Allergens the dataset cannot confirm either way."""
    return [a for a in allergens if a not in TRACKED_ALLERGENS]


_DIET_WORDS = {
    "veg": Diet.VEG, "vegetarian": Diet.VEG, "jain": Diet.JAIN, "eggetarian": Diet.EGGETARIAN,
    "egg": Diet.EGGETARIAN, "nonveg": Diet.NONVEG, "nonvegetarian": Diet.NONVEG,
}  # fmt: skip


def _letters(text: str) -> str:
    return re.sub(r"[^a-z]", "", text.lower())


def normalise_diet(text: str) -> Diet | None:
    return _DIET_WORDS.get(_letters(text))


CITIES: dict[str, tuple[float, float]] = {
    "Bengaluru": (12.968, 77.587),
    "Mumbai": (19.059, 72.878),
    "Delhi": (28.622, 77.215),
    "Hyderabad": (17.389, 78.48),
    "Pune": (18.512, 73.874),
    "Chennai": (13.069, 80.275),
}
"""The average position of each city's restaurants in the dataset. Used as the
default address, because we have no address lookup."""

_CITY_WORDS = {city.lower(): city for city in CITIES} | {
    "bangalore": "Bengaluru", "bombay": "Mumbai", "newdelhi": "Delhi", "madras": "Chennai", "poona": "Pune",
}  # fmt: skip


def normalise_city(text: str) -> str | None:
    return _CITY_WORDS.get(_letters(text))
