"""How the domain layer says no.

Why: a refusal is a normal answer, not a crash. Returning it as a value lets the
transaction commit, so the refusal reaches the audit log. It also gives a model a
stable code and a next step, instead of an error it would blindly retry.
"""

from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any


class Code(StrEnum):
    ALLERGEN = "ALLERGEN"
    DIET = "DIET"
    RESTAURANT_CLOSED = "RESTAURANT_CLOSED"
    OUT_OF_AREA = "OUT_OF_AREA"
    NOT_FOUND = "NOT_FOUND"
    INVALID_INPUT = "INVALID_INPUT"
    DIFFERENT_RESTAURANT = "DIFFERENT_RESTAURANT"
    QUANTITY_LIMIT = "QUANTITY_LIMIT"
    CART_EMPTY = "CART_EMPTY"
    OVER_REQUEST_LIMIT = "OVER_REQUEST_LIMIT"
    CONFIRMATION_INVALID = "CONFIRMATION_INVALID"
    CONFIRMATION_EXPIRED = "CONFIRMATION_EXPIRED"
    CONFIRMATION_USED = "CONFIRMATION_USED"
    CART_CHANGED = "CART_CHANGED"
    TOO_LATE_TO_CANCEL = "TOO_LATE_TO_CANCEL"
    ACCOUNT_NEEDED = "ACCOUNT_NEEDED"
    EMAIL_TAKEN = "EMAIL_TAKEN"
    LOGIN_FAILED = "LOGIN_FAILED"
    RATE_LIMITED = "RATE_LIMITED"
    UNAUTHORIZED = "UNAUTHORIZED"
    INTERNAL = "INTERNAL"


@dataclass(frozen=True)
class Refusal:
    code: Code
    message: str
    next_step: str | None = None
    details: dict[str, Any] = field(default_factory=dict)
