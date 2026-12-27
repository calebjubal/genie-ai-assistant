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
    # Why so many spellings: speech recognition writes the Hindi word a little differently each time.
    **{word: ("peanut",) for word in (
        "peanut", "groundnut", "moongphali", "moongfali", "mungphali", "mungfali", "mumfali", "moomfali")},
    **{word: ("tree_nut",) for word in (
        "tree_nut", "treenut", "cashew", "almond", "walnut", "pistachio", "hazelnut", "pecan", "kaju", "badam")},
    **{word: ("dairy",) for word in (
        "dairy", "milk", "lactose", "cheese", "butter", "ghee", "curd", "cream", "paneer", "yogurt", "yoghurt",
        "dahi", "buttermilk", "whey", "casein", "doodh", "dudh", "makhan")},
    **{word: ("gluten",) for word in (
        "gluten", "wheat", "maida", "atta", "flour", "barley", "semolina", "gehu", "gehun")},
    **{word: ("soy",) for word in ("soy", "soya", "soybean", "tofu")},
    **{word: ("egg",) for word in ("egg", "anda", "ande")},
    **{word: ("shellfish",) for word in (
        "shellfish", "shrimp", "prawn", "crab", "lobster", "jhinga", "jheenga", "jhinge")},
}  # fmt: skip

ALLERGEN_PATTERN = rf"(?:tree[\s-]nut|{'|'.join(w for w in _ALLERGEN_WORDS if w != 'tree_nut')})s?"
"""Matches any allergen word we know, for reading lists such as "peanuts, soy and milk"."""


def singular(word: str) -> str:
    return word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word


# Names of two words, joined before the words are looked up one by one.
_JOINED = (
    (re.compile(r"\b(pea|ground|hazel|wal) ?nuts?\b"), r"\1nut"),
    (re.compile(r"\b(cashew|almond|walnut|pistachio|pecan|kaju|badam) nuts?\b"), r"\1"),
    (re.compile(r"\btree nuts?\b"), "tree_nut"),
    (re.compile(r"\b(shell|sea) (fish|food)\b"), r"\1\2"),
    # Peanut butter and almond milk are not dairy.
    (re.compile(r"\b(peanut|cashew|almond|soya?|coconut|oat) (?:butter|milk|cream|cheese|flour)\b"), r"\1"),
)
# Words around an allergen that name none themselves.
_AROUND = frozenset(
    "a an any all the my some no not with of to is am i none nil free product item food thing stuff based contain "
    "containing allergy allergie allergic allergen intolerant intolerance severe severely mild flour sauce powder "
    "oil seed white yolk raw".split()
)


def normalise_allergens(words: Iterable[str]) -> list[str]:
    """Maps "Peanuts", "cashew nuts" or "eggs and dairy products" to the dataset's names.

    Why (M5): a word we do not know is kept, never dropped. Silently ignoring an
    allergy is the one mistake here that could hurt somebody. Phrases are read word
    by word for the same reason: "dairy_product" is a name no dish has.
    """
    found: set[str] = set()
    for phrase in words:
        for part in re.split(r"[,;/&+\n]|[\s_](?:and|or|aur)[\s_]", phrase.lower()):
            found.update(_read_allergen(re.sub(r"[\s_.()-]+", " ", part).strip()))
    return sorted(found)


def _read_allergen(text: str) -> set[str]:
    if whole := _ALLERGEN_WORDS.get(singular(text)):
        return set(whole)
    for pattern, name in _JOINED:
        text = pattern.sub(name, text)
    names = [singular(word) for word in text.split()]
    found = {allergen for name in names for allergen in _ALLERGEN_WORDS.get(name, ()) if name not in _AROUND}
    unknown = [name for name in names if name not in _ALLERGEN_WORDS and name not in _AROUND]
    return found | ({"_".join(unknown)} if unknown else set())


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
