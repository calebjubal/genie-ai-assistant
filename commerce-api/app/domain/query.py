"""Turns a loose search phrase into filters and words to match.

Why: we do not control how other assistants call the search tool. Many pass the
user's sentence as the query. "biryani without peanuts" must not search for peanuts.
"""

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from app.domain.profile import ALLERGEN_PATTERN, normalise_allergens, singular

_FILLER = frozenset(
    "a an the and or of for with to me i im am is my some something any anything food foods dish meal "
    "lunch dinner breakfast snack order get want need please nice good best under below than less more two one that "
    "in within max rs inr rupees minute min arrive delivery veg vegetarian jain light tasty near from their whatever "
    "restaurant place friendly allergic allergy office party home people person family friend kid team tonight today "
    "now".split()
)
_SYNONYMS = {"sweet": "dessert", "mithai": "dessert", "meetha": "dessert", "noodle": "noodles", "idly": "idli"}

_WORD = r"(?:tree[\s-])?[a-z]+"
# After "no", the first word can be anything. After "or" it still belongs to the
# "no". After a comma or "and" it only does if it is an allergen, because
# "no peanuts, spicy" does not mean spicy is an allergy.
_AVOID = re.compile(
    rf"\b(?:no|without|allergic to|avoid)\s+"
    rf"({_WORD}(?:(?:\s*,\s*|\s+)or\s+{_WORD}|(?:\s*,\s*(?:and\s+)?|\s+and\s+){ALLERGEN_PATTERN}\b)*)",
    re.ASCII,
)
_SEPARATOR = re.compile(r"\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+", re.ASCII)


@dataclass
class ParsedQuery:
    words: list[str] = field(default_factory=list)
    avoid: list[str] = field(default_factory=list)
    veg_only: bool = False
    nonveg_only: bool = False
    min_spice: int | None = None
    max_spice: int | None = None
    max_price: int | None = None
    max_eta: int | None = None


def parse_query(query: str | None) -> ParsedQuery:
    parsed = ParsedQuery()
    text = f" {(query or '').lower()} "

    def take(pattern: str | re.Pattern[str], use: Callable[[str], None]) -> None:
        nonlocal text

        def replace(match: re.Match[str]) -> str:
            use(match.group(1))
            return " "

        text = re.sub(pattern, replace, text, flags=re.ASCII if isinstance(pattern, str) else 0)

    def avoid(names: str) -> None:
        parsed.avoid += normalise_allergens(w for w in _SEPARATOR.split(names) if w not in _FILLER)

    def eta(minutes: str) -> None:
        parsed.max_eta = int(minutes)

    def price(amount: str) -> None:
        parsed.max_price = int(amount)

    def nonveg(_: str) -> None:
        parsed.nonveg_only = True

    def spicy(_: str) -> None:
        parsed.min_spice = 3

    def mild(_: str) -> None:
        parsed.max_spice = 1

    take(_AVOID, avoid)
    take(r"\b([a-z]+)[\s-]free\b", avoid)
    take(r"(\d{1,6})\s*min[a-z]*", eta)
    take(r"(?:under|below|less than|within|max)\s*(?:rs\.?|inr|₹)?\s*(\d{1,6})\b", price)
    take(r"\b(non[\s-]?veg[a-z]*)\b", nonveg)
    parsed.veg_only = re.search(r"\bveg(etarian)?\b", text) is not None
    take(r"\b(spicy|hot|teekha)\b", spicy)
    take(r"\b(mild)\b", mild)

    words = (singular(word) for word in re.split(r"[^a-z0-9]+", text) if word)
    parsed.words = [_SYNONYMS.get(word, word) for word in words if word not in _FILLER]
    return parsed


def matches_words(words: Sequence[str], text: str) -> bool:
    """True if every word starts some word of the text. "biryani" matches "Biryanis", not "ice" in "Rice"."""
    parts = [part for part in re.split(r"[^a-z0-9]+", text.lower()) if part]

    def found(word: str) -> bool:
        if word.isdigit():
            return word in parts
        return any(part.startswith(word) or singular(part) == word for part in parts)

    return all(found(word) for word in words)
