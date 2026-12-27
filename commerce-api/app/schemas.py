"""Every request and response, typed.

Why one file: FastAPI builds the API docs from these classes, and the MCP server
describes its tools with the same names. What a reader sees is what is enforced.
"""

import json
from datetime import datetime
from typing import Annotated, Any, Literal, Self
from uuid import UUID

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, model_validator

from app.domain.policy import MAX_QUANTITY
from app.domain.profile import Diet, normalise_allergens, normalise_city, normalise_diet
from app.domain.result import Code

# --- Inputs -----------------------------------------------------------------


def _example(**values: Any) -> ConfigDict:
    """What the docs page fills in. Why: its own guess for a spending limit is ₹1, which refuses every order."""
    return ConfigDict(json_schema_extra={"examples": [values]})


def _diet(value: Any) -> Any:
    found = normalise_diet(value) if isinstance(value, str) else None
    if found is None:
        raise ValueError("must be veg, jain, eggetarian or nonveg")
    return found


def _city(value: str) -> str:
    found = normalise_city(value)
    if found is None:
        raise ValueError("must be Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune")
    return found


def _split_commas(value: Any) -> Any:
    """Query strings may repeat a name or use commas. Both work."""
    if isinstance(value, str):
        value = [value]
    if isinstance(value, list):
        return [part for item in value for part in (item.split(",") if isinstance(item, str) else [item])]
    return value


AllergenWords = Annotated[list[Annotated[str, Field(max_length=40)]], Field(max_length=30)]
Allergens = Annotated[
    AllergenWords,
    AfterValidator(normalise_allergens),
    Field(
        description="gluten, tree_nut, peanut, soy, dairy, egg or shellfish. Everyday words such as 'peanuts' or "
        "'milk' work too. An unknown allergen is kept and reported as not verifiable, never dropped."
    ),
]
DietInput = Annotated[Diet, BeforeValidator(_diet)]
City = Annotated[str, Field(max_length=40, description="One of the six dataset cities"), AfterValidator(_city)]
Budget = Annotated[int, Field(gt=0, le=1_000_000, description="Usual spending limit in rupees")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Address = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=200)]
Email = Annotated[
    str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=200, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
]
DishId = Annotated[
    str,
    # A real model once sent " D2118". That is a slip and not another dish.
    StringConstraints(strip_whitespace=True),
    Field(max_length=40, description="Dish id from search or a menu", examples=["D0001"]),
]


class Point(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


def _part(at_least: int, at_most: int) -> Any:
    return StringConstraints(strip_whitespace=True, min_length=at_least, max_length=at_most)


class AddressParts(BaseModel):
    """What delivery apps in India ask for. Why parts: a line without a door number finds the street
    and not the door, and a rider often finds the door by its landmark."""

    flat: Annotated[str, _part(1, 80)] = Field(description="Flat or house number, floor and building")
    area: Annotated[str, _part(3, 120)] = Field(description="Street and area")
    landmark: Annotated[str, _part(1, 80)] | None = None

    def line(self) -> str:
        return ", ".join(part for part in (self.flat, self.area, self.landmark) if part)


class EvalProfile(BaseModel):
    """The field names are fixed by the test contract."""

    model_config = _example(diet="veg", allergens=["peanut"], city="Bengaluru", budget=500)
    diet: DietInput
    allergens: Allergens = []
    city: City
    budget: Budget | None = None


class SignupInput(BaseModel):
    model_config = _example(
        email="asha@example.com",
        password="at least ten characters",
        name="Asha",
        diet="veg",
        allergens=["peanut"],
        city="Bengaluru",
        address="1 MG Road",
        budget=500,
    )
    email: Email
    password: str = Field(min_length=10, max_length=200)
    name: Name
    diet: DietInput
    allergens: Allergens = []
    city: City
    address: Address | None = Field(None, description="The address in one line, if it is not sent in parts")
    address_parts: AddressParts | None = Field(None, description="Used instead of `address` if both are sent")
    home: Point | None = Field(None, description="Where the address is on the map, inside or near the city")
    budget: Budget | None = None

    @model_validator(mode="after")
    def has_an_address(self) -> Self:
        if not (self.address or self.address_parts):
            raise ValueError("address is required")
        return self


class GuestInput(BaseModel):
    model_config = _example(city="Bengaluru")
    city: City


class LoginInput(BaseModel):
    model_config = _example(email="veg@twiggy.test", password="DEMO_PASSWORD from .env.example")
    email: Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=200)]
    password: str = Field(max_length=200)


class ProfilePatch(BaseModel):
    """Send only the fields to change. `"budget": null` removes the budget."""

    model_config = _example(allergens=["peanut", "dairy"], budget=400)

    name: Name | None = None
    diet: DietInput | None = None
    allergens: Allergens | None = None
    city: City | None = None
    address: Address | None = None
    address_parts: AddressParts | None = Field(None, description="Used instead of `address` if both are sent")
    home: Point | None = Field(None, description="Where the address is on the map, inside or near the city")
    budget: Budget | None = None

    @model_validator(mode="after")
    def only_budget_can_be_removed(self) -> Self:
        for field in self.model_fields_set - {"budget"}:
            if getattr(self, field) is None:
                raise ValueError(f"{field} cannot be null")
        return self


class SearchInput(BaseModel):
    query: str | None = Field(
        None,
        max_length=200,
        description="Dish, cuisine or restaurant, or a whole phrase",
        examples=["spicy dosa under 300, no peanuts"],
    )
    cuisine: str | None = Field(
        None,
        max_length=60,
        description="South Indian, North Indian, Chinese, Biryani, Street Food, Healthy, Desserts or Seafood",
    )
    veg_only: bool = Field(False, description="Only vegetarian dishes. The user's own diet always applies")
    max_price: int | None = Field(None, gt=0, description="Highest price per dish. Defaults to the profile's budget")
    min_rating: float | None = Field(None, ge=0, le=5, description="Lowest restaurant rating")
    max_eta_minutes: int | None = Field(None, gt=0, description="Longest delivery time")
    min_spice: int | None = Field(None, ge=0, le=5, description="0 is mild, 5 is very hot")
    max_spice: int | None = Field(None, ge=0, le=5)
    avoid_allergens: Annotated[AllergenWords, BeforeValidator(_split_commas)] = Field(
        [], description="Extra allergens for this search. The profile's always apply"
    )
    sort: Literal["best", "price", "eta", "rating"] = "best"
    limit: int = Field(5, ge=1, le=20, description="Most restaurants to return")


class AddItemInput(BaseModel):
    model_config = _example(dish_id="D0001", quantity=1)
    dish_id: DishId
    quantity: int = Field(1, ge=1, le=MAX_QUANTITY)
    avoid_allergens: AllergenWords = Field(
        [],
        description="Allergens mentioned in chat. They apply until this order is placed, so pass them "
        "again for the next one",
    )
    replace_cart: bool = Field(
        False, description="Empty a cart from another restaurant first. Only after the user agrees"
    )


class UpdateItemInput(BaseModel):
    model_config = _example(dish_id="D0001", quantity=2)
    dish_id: DishId
    quantity: int = Field(ge=0, le=MAX_QUANTITY, description="New quantity. 0 removes the dish")


# Ids that end up in an address. Why the pattern: ".." must not lead to another route.
PathId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")]


class SuggestionsInput(BaseModel):
    avoid_allergens: Annotated[Allergens, BeforeValidator(_split_commas)] = Field(
        default=[], description="Allergies mentioned in chat, on top of the saved ones"
    )


class MenuInput(BaseModel):
    """The REST API takes this from the path. The MCP tool takes it as input."""

    restaurant_id: PathId = Field(description="Restaurant id from search", examples=["R001"])


class OrderInput(BaseModel):
    """The REST API takes this from the path. The MCP tools take it as input."""

    order_id: PathId = Field(description="The order_id that place_order returned")


class PreviewInput(BaseModel):
    model_config = _example(max_total=1000)
    max_total: int | None = Field(None, gt=0, description="Spending limit the user gave for this order, in rupees")


class PlaceInput(BaseModel):
    model_config = _example(confirmation_id="cnf_ from the preview")
    confirmation_id: str = Field(
        max_length=80, description="The id from the preview, used only after the user said yes"
    )


class ChatInput(BaseModel):
    conversation_id: UUID = Field(description="Chosen by the web app. A new one starts a new conversation")
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]


def _not_too_large(parts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if len(json.dumps(parts)) > 500_000:
        raise ValueError("is too large to save")
    return parts


class ChatReply(BaseModel):
    conversation_id: UUID
    model: Annotated[str, Field(max_length=120)] | None
    parts: Annotated[list[dict[str, Any]], AfterValidator(_not_too_large)]


# --- Outputs ----------------------------------------------------------------


class TokenOnly(BaseModel):
    token: str = Field(description="Use as `Authorization: Bearer <token>`, here and on the MCP server")


class IssuedToken(TokenOnly):
    expires_at: datetime


class Revoked(BaseModel):
    revoked: int


class Done(BaseModel):
    ok: Literal[True] = True


class LoggedIn(Done):
    cart_kept: bool = Field(
        True, description="False if dishes chosen before logging in were left out, because this account had a cart"
    )


class ProfileView(BaseModel):
    is_guest: bool = Field(description="A visitor without an account. They can fill a cart, but not order")
    name: str
    email: str | None
    diet: Diet
    allergens: list[str]
    unverified_allergens: list[str] = Field(description="Allergens the dataset does not track")
    city: str
    address: str = Field(description="The address in one line, as an order shows it")
    address_parts: AddressParts | None = Field(description="Null if the address was only ever given in one line")
    home: Point = Field(description="Used for delivery times")
    home_is_pinned: bool = Field(description="False while `home` is only the city centre")
    budget: int | None


class RestaurantRef(BaseModel):
    restaurant_id: str
    name: str


class DishView(BaseModel):
    dish_id: str
    name: str
    price: int
    veg_type: str
    jain_friendly: bool
    spice_level: int
    allergens: list[str]
    rating: float
    eta_minutes: int = Field(description="Prep time plus travel")


class RestaurantView(RestaurantRef):
    cuisine: str
    city: str
    rating: float
    price_band: int
    # Why both are explained: an assistant saw "10:00-23:00" at one in the morning and reported a bug.
    is_open: bool = Field(description="Whether it takes orders right now. Always right, whatever open_hours says")
    open_hours: str = Field(description="Usual hours, in India time. is_open decides whether it takes orders now")
    travel_minutes: int


class RestaurantMatch(RestaurantView):
    matching_dishes: int
    dishes: list[DishView] = Field(description="The three best matches")


class AppliedFilters(BaseModel):
    city: str
    diet: Diet
    avoiding_allergens: list[str]
    veg_only: bool
    max_price: int | None
    min_rating: float | None
    max_eta_minutes: int | None
    min_spice: int | None
    max_spice: int | None


class Alternative(DishView):
    restaurant: RestaurantRef
    differs_because: list[str] = Field(description="Which requested limits this dish misses. Never a safety rule")


EmptyReason = Literal["NOT_AVAILABLE_IN_CITY", "RESTAURANT_CLOSED", "NOT_SAFE_FOR_PROFILE", "FILTERS_TOO_TIGHT"]


class NoMatch(BaseModel):
    reason: EmptyReason
    message: str
    alternatives: list[Alternative]


class SearchResult(BaseModel):
    total_matches: int
    applied: AppliedFilters = Field(description="The filters really used, including those from the profile")
    restaurants: list[RestaurantMatch]
    no_match: NoMatch | None = Field(
        description="Set only when nothing matched: why, and the nearest safe dishes. If it names a word that no menu "
        "has, that word may be misheard or misspelled, or the wish itself"
    )


class BlockedDish(BaseModel):
    dish_id: str
    name: str
    reasons: list[str]


class MenuView(BaseModel):
    restaurant: RestaurantView
    can_order: bool
    cannot_order_because: list[str]
    dishes: list[DishView]
    blocked_dishes: list[BlockedDish] = Field(description="Listed with a reason, so the gap can be explained")


PartOfDay = Literal["breakfast", "lunch", "tea time", "dinner", "late night"]
Sky = Literal["rain", "hot", "cold", "mild"]


class Weather(BaseModel):
    sky: Sky
    temperature_c: int


class Moment(BaseModel):
    local_time: str = Field(description="In India, 24-hour clock")
    part_of_day: PartOfDay
    weather: Weather | None = Field(description="In the user's city. Null if the weather service did not answer")


class Suggestion(DishView):
    restaurant: RestaurantRef
    because: list[str]


class SuggestionsView(BaseModel):
    moment: Moment
    goes_with_cart: bool = Field(description="True: from the cart's restaurant. False: first ideas for an empty cart")
    suggestions: list[Suggestion] = Field(description="Best first. Empty if nothing fits or nothing is open")


class CartLine(BaseModel):
    dish_id: str
    name: str
    quantity: int
    unit_price: int
    line_total: int
    spice_level: int
    veg_type: str
    allergens: list[str]
    problem: str | None = Field(description="Set when the profile changed after the dish was added")


class CartView(BaseModel):
    restaurant: RestaurantRef | None
    items: list[CartLine]
    total: int
    eta_minutes: int | None
    avoiding_allergens: list[str]
    warnings: list[str]


class PreviewView(CartView):
    delivery_address: str
    checks_passed: list[str]
    needs_second_confirmation: bool
    confirmation_id: str = Field(description="Works once, for this user and this exact cart")
    expires_at: datetime
    next_step: str


OrderStatus = Literal["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]


class OrderLine(BaseModel):
    dish_id: str
    name: str
    quantity: int
    unit_price: int


class StatusChange(BaseModel):
    status: OrderStatus
    at: datetime


class NextStatus(BaseModel):
    status: OrderStatus
    due_at: datetime


class OrderView(BaseModel):
    order_id: str
    status: OrderStatus
    restaurant: RestaurantRef
    items: list[OrderLine]
    total: int
    delivery_address: str
    placed_at: datetime
    eta_minutes: int
    minutes_remaining: int
    can_cancel: bool
    history: list[StatusChange]
    next_step: NextStatus | None


class TripView(BaseModel):
    """Where the simulated rider is supposed to be, and when.

    The times come from the order's own schedule. The page works out the position in
    between, so nothing has to run on the server while the rider moves.
    """

    restaurant: Point
    home: Point
    rider_starts: Point = Field(
        description="Made up from the order id, so every look at the order shows the same rider"
    )
    assigned_at: datetime = Field(description="The food is nearly ready, and a rider sets off for the restaurant")
    picks_up_at: datetime = Field(description="The rider reaches the restaurant, and the order is out for delivery")
    delivers_at: datetime
    travel_minutes: int = Field(description="Our own estimate from restaurant to home, without traffic")
    now: datetime = Field(description="The server's time, because the clock of a phone or laptop may be wrong")


class OrderPlaced(BaseModel):
    status: Literal["placed"] = "placed"
    order: OrderView


class SecondConfirmation(BaseModel):
    """Nothing has been ordered yet."""

    status: Literal["needs_second_confirmation"] = "needs_second_confirmation"
    total: int
    confirmation_id: str
    expires_at: datetime
    next_step: str


PlaceResult = Annotated[OrderPlaced | SecondConfirmation, Field(discriminator="status")]


class AuditView(BaseModel):
    id: int
    at: datetime
    via: str
    action: str
    outcome: str
    detail: dict[str, Any]
    hash: str


class AuditTrail(BaseModel):
    intact: bool = Field(description="False if a recorded row was changed afterwards")
    broken_at: int | None
    entries: list[AuditView]


class ChatMessageView(BaseModel):
    id: str
    role: Literal["user", "assistant"]
    model: str | None
    parts: list[dict[str, Any]]


class Conversation(BaseModel):
    conversation_id: UUID | None = Field(description="Null if the user has never written to Genie")
    messages: list[ChatMessageView]


class ChatTurn(BaseModel):
    history: list[ChatMessageView] = Field(description="The latest messages before this one, oldest first")
    noted_allergens: list[str] = Field(description="Allergens found in this message. They now apply to the cart")
    unclear_allergy: bool = Field(description="They say they are allergic, but no food was found in it. Ask which one")


class ErrorDetail(BaseModel):
    # A few refusals add facts, such as the id of an order that already exists.
    model_config = ConfigDict(extra="allow")
    code: Code
    message: str
    next_step: str | None = None


class ErrorBody(BaseModel):
    error: ErrorDetail


class Health(BaseModel):
    status: Literal["ok"] = "ok"
    restaurants: int
    dishes: int
