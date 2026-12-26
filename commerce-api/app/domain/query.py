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
# --- Allergies in a chat message ---------------------------------------------

_KNOWN = rf"{ALLERGEN_PATTERN}\b"
_MORE_KNOWN = rf"(?:(?:\s*,\s*(?:and\s+)?|\s+(?:and|or|&)\s+){_KNOWN})*"
# Names of allergens themselves. "No paneer" is a wish about one dish, not a dairy allergy.
_NAMED = r"(?:pea|ground|tree[\s-]?)?nuts?\b|(?:gluten|dairy|lactose|milk|soya?|eggs?|shellfish)\b"
_NOT_ALLERGIC = re.compile(
    rf"(?:\bnot|n't|\bnever|\bno longer)\s+(?:\w+\s+)?allergic\s+to\s+{_WORD}{_MORE_KNOWN}"
    rf"|\bno\s+{_KNOWN}{_MORE_KNOWN}\s+allerg\w*"
)
_ALLERGIES = [
    re.compile(pattern)
    for pattern in (
        # Here the first word can be anything: an allergen we do not track must be kept too.
        rf"\b(?:allergic|allergy|allergies)\s+to\s+(?:(?:any|all|the|most)\s+)?({_WORD}(?:\s+or\s+{_WORD})?{_MORE_KNOWN})",
        rf"\ballerg(?:y|ies)\s*(?::|-|is|are)\s*({_KNOWN}{_MORE_KNOWN})",
        rf"\b({_KNOWN}{_MORE_KNOWN})\s+(?:se\s+|ki\s+)?(?:allerg|intoleran)\w*",
        rf"\b(?:can't|cant|cannot|can not)\s+(?:eat|have|take|tolerate)\s+(?:any\s+)?({_KNOWN}{_MORE_KNOWN})",
        rf"\b(?:no|without|avoid)\s+(?:any\s+)?((?:{_NAMED}){_MORE_KNOWN})",
        rf"\b({_NAMED})[\s-]free\b",
    )
]
_NOT_A_FOOD = _FILLER | {"it", "that", "this", "them", "these", "those", "you", "anything", "nothing", "everything"}


def mentioned_allergies(message: str) -> list[str]:
    """Allergens a person says they must avoid, in the dataset's names.

    Why in code (M5): Genie's model should pass these on by itself. If it forgets, the
    user must still be safe, so the API reads the message too and does not rely on it.
    """
    text = _NOT_ALLERGIC.sub(" ", message.lower().replace("\u2019", "'"))
    names = [match.group(1) for pattern in _ALLERGIES for match in pattern.finditer(text)]
    words = [word for name in names for word in re.split(r"\s*,\s*(?:and\s+)?|\s+(?:and|or|&)\s+", name)]
    return normalise_allergens(word for word in words if word not in _NOT_A_FOOD)


_SEPARATOR = re.compile(r"\s*,\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+", re.ASCII)


@dataclass
class ParsedQuery:
    words: list[str] = field(default_factory=list)
    # The same words before synonyms. Why: "Sweet Corner 85" is a name, not a wish for dessert.
    typed: list[str] = field(default_factory=list, compare=False)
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
    parsed.typed = [word for word in words if word not in _FILLER]
    parsed.words = with_synonyms(parsed.typed)
    return parsed


def with_synonyms(words: Sequence[str]) -> list[str]:
    return [_SYNONYMS.get(word, word) for word in words]


def without_name(words: Sequence[str], name: str) -> list[str] | None:
    """The words left once a restaurant's full name is taken out, or None if it is not all there."""
    left = list(words)
    for part in re.split(r"[^a-z0-9]+", name.lower()):
        if singular(part) not in left:
            return None
        left.remove(singular(part))
    return left


def matches_words(words: Sequence[str], text: str) -> bool:
    """True if every word starts some word of the text. "biryani" matches "Biryanis", not "ice" in "Rice"."""
    parts = [part for part in re.split(r"[^a-z0-9]+", text.lower()) if part]

    def found(word: str) -> bool:
        if word.isdigit():
            return word in parts
        return any(part.startswith(word) or singular(part) == word for part in parts)

    return all(found(word) for word in words)
