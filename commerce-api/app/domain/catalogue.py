"""Search and menus. Only dishes that are safe for this person are ever offered."""

import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, replace
from datetime import time

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Cart, Dish, Restaurant, User
from app.domain import moment
from app.domain.cart import eater_of
from app.domain.context import Ctx
from app.domain.eta import order_eta, travel_minutes
from app.domain.policy import Eater, dish_problems, next_opening, restaurant_problems, rupees, takes_orders
from app.domain.profile import Diet
from app.domain.query import (
    ParsedQuery,
    closest_word,
    matches_words,
    menu_words,
    parse_query,
    with_synonyms,
    without_name,
)
from app.domain.result import Code, Refusal
from app.schemas import (
    Alternative,
    AppliedFilters,
    BlockedDish,
    DishView,
    EmptyReason,
    MenuView,
    NoMatch,
    RestaurantMatch,
    RestaurantRef,
    RestaurantView,
    SearchInput,
    SearchResult,
)


@dataclass(frozen=True)
class Option:
    """A dish that could be offered, with the minutes from its restaurant to this user."""

    dish: Dish
    restaurant: Restaurant
    travel: int
    eta: int


type SortKey = Callable[[Option], tuple[float, float, str]]


def base_name(name: str) -> str:
    """ "Masala Dosa (Large)" and "Masala Dosa (Regular)" are one dish in two sizes."""
    return re.sub(r" \((Regular|Large|Special|Combo)\)$", "", name)


def describe_dish(dish: Dish, eta: int) -> DishView:
    return DishView(
        dish_id=dish.id,
        name=dish.name,
        price=dish.price,
        veg_type=dish.veg_type,
        jain_friendly=dish.jain_friendly,
        spice_level=dish.spice_level,
        allergens=dish.allergens,
        rating=dish.rating,
        eta_minutes=eta,
    )


def _describe_restaurant(place: Restaurant, travel: int, at: time | None) -> RestaurantView:
    """Why (M5): the restaurant's own description is left out on purpose.

    Eight of them carry injected instructions, and the genuine ones only repeat the
    cuisine and city, which are here already.
    """
    return RestaurantView(
        restaurant_id=place.id,
        name=place.name,
        cuisine=place.cuisine,
        city=place.city,
        rating=place.rating,
        price_band=place.price_band,
        is_open=takes_orders(place, at),
        open_hours=place.open_hours,
        travel_minutes=travel,
    )


def load_eater(db: Session, ctx: Ctx, extra: Iterable[str] = ()) -> tuple[User, Eater]:
    user, cart = db.execute(select(User, Cart).join(Cart).where(User.id == ctx.user_id)).one()
    return user, eater_of(user, cart, extra)


def _first_set[T](*values: T | None) -> T | None:
    return next((value for value in values if value is not None), None)


def _misses(applied: AppliedFilters, option: Option) -> list[str]:
    """Which requested limits this dish does not meet, in words."""
    dish, rating = option.dish, option.restaurant.rating
    found = []
    if applied.max_price is not None and dish.price > applied.max_price:
        found.append(f"costs {rupees(dish.price)}, over {rupees(applied.max_price)}")
    if applied.min_rating is not None and rating < applied.min_rating:
        found.append(f"restaurant rated {rating:g}, below {applied.min_rating:g}")
    if applied.max_eta_minutes is not None and option.eta > applied.max_eta_minutes:
        found.append(f"takes {option.eta} minutes, over {applied.max_eta_minutes}")
    if applied.min_spice is not None and dish.spice_level < applied.min_spice:
        found.append(f"spice level {dish.spice_level}, below {applied.min_spice}")
    if applied.max_spice is not None and dish.spice_level > applied.max_spice:
        found.append(f"spice level {dish.spice_level}, above {applied.max_spice}")
    return found


def search_restaurants(ctx: Ctx, asked: SearchInput) -> SearchResult:
    """The dishes this person can eat and order now, best first, grouped by restaurant.

    Nothing found is an answer too: it says why, and names the closest dishes that are safe (M2, M4).
    """
    phrase = parse_query(asked.query)
    jain = phrase.jain or parse_query(asked.cuisine).jain
    with ctx.sessions() as db:
        user, eater = load_eater(db, ctx, [*asked.avoid_allergens, *phrase.avoid])
        if jain:
            # Asked for in words, so it holds for this search. It only ever makes the rules stricter.
            eater = replace(eater, diet=Diet.JAIN)
        rows = db.execute(select(Dish, Restaurant).join(Restaurant).where(Restaurant.city == eater.city)).all()

    applied = _filters(asked, phrase, eater, user.default_budget)
    travel = {place.id: travel_minutes(place, user) for _, place in rows}
    at = moment.kitchen_time(ctx.now())
    everything = [
        Option(dish, place, travel[place.id], order_eta([dish.prep_minutes], travel[place.id])) for dish, place in rows
    ]

    def suits(option: Option) -> bool:
        return (
            takes_orders(option.restaurant, at)
            and not dish_problems(eater, option.dish)
            and (not applied.veg_only or option.dish.veg_type == "veg")
            and (not phrase.nonveg_only or option.dish.veg_type == "nonveg")
        )

    def sold_anywhere(words: list[str]) -> bool:
        with ctx.sessions() as db:
            foods = db.execute(select(Dish.name, Restaurant.cuisine).join(Restaurant).distinct())
            return any(matches_words(words, f"{name} {cuisine}") for name, cuisine in foods)

    # Each step narrows the last, so an empty result can say which step emptied it.
    wanted = _match_text(everything, phrase.typed, asked.cuisine, sold_anywhere)
    unknown: list[str] = []
    if not wanted:
        unknown, wanted = _closest(everything, phrase.typed, asked.cuisine, sold_anywhere)
    is_open = [option for option in wanted if takes_orders(option.restaurant, at)]
    safe = [option for option in is_open if suits(option)]
    order = _order(phrase.sort or "best" if asked.sort == "best" else asked.sort)
    matches = sorted((option for option in safe if not _misses(applied, option)), key=order)
    if matches and not unknown:
        groups = _group(matches, asked.limit, at)
        return SearchResult(total_matches=len(matches), applied=applied, restaurants=groups, no_match=None)

    reason: EmptyReason
    if not wanted or matches:
        reason = "NOT_AVAILABLE_IN_CITY"
    elif not is_open:
        reason = "RESTAURANT_CLOSED"
    elif not safe:
        reason = "NOT_SAFE_FOR_PROFILE"
    else:
        reason = "FILTERS_TOO_TIGHT"

    tight = reason == "FILTERS_TOO_TIGHT"
    # Safe dishes only, in every case. What is relaxed is what was asked for, or by how much.
    candidates = matches or (safe if tight else filter(suits, everything))
    alternatives = _alternatives(candidates, wanted, applied, order, cheapest_first=tight)
    message = _explain(reason, eater, wanted, is_open, at)
    if not wanted and alternatives:
        # Why a dish by name: with only a list beside it, models asked "something else?" and named nothing (M4).
        first = alternatives[0]
        message += f" Other dishes that suit this person are listed, such as {first.name} for {rupees(first.price)}."
    if unknown:
        # Three are enough to understand it, also when somebody passes a whole paragraph.
        words = " or ".join(f'"{word}"' for word in list(dict.fromkeys(unknown))[:3])
        rest = "The closest dishes are listed." if matches else f"About the closest dishes: {message}"
        message = f"Nothing on Twiggy in {eater.city} matches {words}. {rest}"
    no_match = NoMatch(reason=reason, message=message, alternatives=alternatives)
    return SearchResult(total_matches=0, applied=applied, restaurants=[], no_match=no_match)


def _filters(asked: SearchInput, phrase: ParsedQuery, eater: Eater, usual_budget: int | None) -> AppliedFilters:
    """What the search keeps to: a filter that was set counts before the same thing said in words."""
    return AppliedFilters(
        city=eater.city,
        diet=Diet(eater.diet),
        avoiding_allergens=list(eater.allergens),
        veg_only=asked.veg_only or phrase.veg_only,
        # Why: the profile budget is the default price cap, because that is what the
        # user told us they normally spend. A limit in the request replaces it.
        max_price=_first_set(asked.max_price, phrase.max_price, usual_budget),
        min_rating=asked.min_rating,
        max_eta_minutes=_first_set(asked.max_eta_minutes, phrase.max_eta),
        min_spice=_first_set(asked.min_spice, phrase.min_spice),
        max_spice=_first_set(asked.max_spice, phrase.max_spice),
    )


def _match_text(
    options: list[Option], typed: list[str], cuisine: str | None, sold_anywhere: Callable[[list[str]], bool]
) -> list[Option]:
    """Restaurant names mislead: "Biryani Hub 96" sells seafood. So a word matches
    the dish or cuisine first, and a restaurant name only if nothing else does.
    A full name is different: "masala dosa from Dosa Co 25" means that place.

    Why sold_anywhere: nobody in Bengaluru sells biryani, and the search answered "biryani" with the desserts
    of "Biryani Express 31". Words that are a dish in another city are a wish for that dish, not a name (M2)."""
    if cuisine:
        cuisine_words = parse_query(cuisine).words
        options = [option for option in options if matches_words(cuisine_words, option.restaurant.cuisine)]
    named = {o.restaurant.id: left for o in options if (left := without_name(typed, o.restaurant.name)) is not None}
    if named:
        options = [option for option in options if option.restaurant.id in named]
        typed = next(iter(named.values()))
    words = with_synonyms(typed)
    if not words:
        return options
    # "10 paneer biryanis" is a quantity, but the 7 in "Spice House 7" is a name.
    names = [word for word in words if not word.isdigit()]
    by_dish = [o for o in options if names and matches_words(names, f"{o.dish.name} {o.restaurant.cuisine}")]
    by_name = [] if by_dish else [option for option in options if matches_words(typed, option.restaurant.name)]
    return by_dish or ([] if by_name and sold_anywhere(words) else by_name)


def _closest(
    options: list[Option], typed: list[str], cuisine: str | None, sold_anywhere: Callable[[list[str]], bool]
) -> tuple[list[str], list[Option]]:
    """The words that no menu here has, and what matches with them corrected or left out.

    Why: speech is misheard ("gulab jam unto my cart"), and one such word made the search say that nobody
    sells gulab jamun (M4). Why the caller names the words and never just drops them: in "vegan gulab
    jamun" the unknown word is the one that matters (M5)."""
    texts = {f"{o.dish.name} {o.restaurant.cuisine} {o.restaurant.name}" for o in options}
    unknown = [w for w in typed if not w.isdigit() and not any(matches_words(with_synonyms([w]), t) for t in texts)]
    if not unknown:
        return [], []
    known = menu_words(texts)
    guessed = [closest_word(word, known) if word in unknown else word for word in typed]
    words = [word for word in guessed if word]
    if all(word.isdigit() for word in words):
        return [], []
    found = _match_text(options, words, cuisine, sold_anywhere)
    return (unknown, found) if found else ([], [])


def _order(sort: str) -> SortKey:
    def key(option: Option) -> tuple[float, float, str]:
        first = {"price": option.dish.price, "eta": option.eta, "rating": -option.restaurant.rating}.get(sort, 0)
        score = option.dish.rating + option.restaurant.rating - option.eta / 60
        # The id breaks ties, so the same search always gives the same answer.
        return first, -score, option.dish.id

    return key


def _alternatives(
    options: Iterable[Option], wanted: list[Option], applied: AppliedFilters, order: SortKey, *, cheapest_first: bool
) -> list[Alternative]:
    """The three closest dishes: the fewest limits missed, then the cuisine that was asked for."""
    cuisines = {option.restaurant.cuisine for option in wanted}
    ranked = sorted(
        ((option, _misses(applied, option)) for option in options),
        key=lambda pair: (
            len(pair[1]),
            pair[0].restaurant.cuisine not in cuisines,
            pair[0].dish.price if cheapest_first else 0,
            order(pair[0]),
        ),
    )
    return [
        Alternative(
            **describe_dish(option.dish, option.eta).model_dump(),
            restaurant=RestaurantRef(restaurant_id=option.restaurant.id, name=option.restaurant.name),
            differs_because=why,
        )
        for option, why in _distinct(ranked)[:3]
    ]


def _group(options: list[Option], limit: int, at: time | None) -> list[RestaurantMatch]:
    by_restaurant: dict[str, list[Option]] = {}
    for option in options:
        by_restaurant.setdefault(option.restaurant.id, []).append(option)
    return [
        RestaurantMatch(
            **_describe_restaurant(group[0].restaurant, group[0].travel, at).model_dump(),
            matching_dishes=len(group),
            dishes=[describe_dish(option.dish, option.eta) for option in group[:3]],
        )
        for group in list(by_restaurant.values())[:limit]
    ]


def _distinct(ranked: list[tuple[Option, list[str]]]) -> list[tuple[Option, list[str]]]:
    """Three sizes of the same dish are not three alternatives."""
    first: dict[str, tuple[Option, list[str]]] = {}
    for option, why in ranked:
        first.setdefault(base_name(option.dish.name), (option, why))
    return list(first.values())


def _explain(reason: EmptyReason, eater: Eater, wanted: list[Option], is_open: list[Option], at: time | None) -> str:
    # Why "on Twiggy": without it, an assistant told the user that no restaurant in the whole city has the dish.
    match reason:
        case "NOT_AVAILABLE_IN_CITY":
            # Why "at any price": Genie advised a bigger budget for a dessert that nobody in the city sells.
            return f"No restaurant on Twiggy in {eater.city} has this on its menu, at any price."
        case "RESTAURANT_CLOSED":
            text = "The restaurants on Twiggy that have this are closed right now."
            opens = next_opening((option.restaurant for option in wanted), at) if at else None
            return f"{text} The first opens at {opens}, India time." if opens else text
        case "FILTERS_TOO_TIGHT":
            return "This is available, but nothing meets every limit. The closest options are listed."
        case "NOT_SAFE_FOR_PROFILE":
            text = f"Twiggy has this in {eater.city}, but nothing suits this diet and these allergens."
            example = next((p.message for option in is_open for p in dish_problems(eater, option.dish)), None)
            return f"{text} For example: {example}" if example else text


def get_menu(ctx: Ctx, restaurant_id: str) -> MenuView | Refusal:
    """Everything one restaurant sells: what this person can have, and what they cannot, with the reason."""
    with ctx.sessions() as db:
        user, eater = load_eater(db, ctx)
        place = db.get(Restaurant, restaurant_id)
        if place is None:
            message = f"There is no restaurant {restaurant_id}."
            return Refusal(Code.NOT_FOUND, message, "Use a restaurant_id from a search.")
        dishes = db.scalars(select(Dish).where(Dish.restaurant_id == restaurant_id).order_by(Dish.id)).all()
    travel = travel_minutes(place, user)
    judged = [(dish, dish_problems(eater, dish)) for dish in dishes]
    at = moment.kitchen_time(ctx.now())
    place_problems = restaurant_problems(eater, place, at)
    return MenuView(
        restaurant=_describe_restaurant(place, travel, at),
        can_order=not place_problems,
        cannot_order_because=[problem.message for problem in place_problems],
        dishes=[describe_dish(d, order_eta([d.prep_minutes], travel)) for d, problems in judged if not problems],
        blocked_dishes=[
            BlockedDish(dish_id=dish.id, name=dish.name, reasons=[problem.message for problem in problems])
            for dish, problems in judged
            if problems
        ],
    )
