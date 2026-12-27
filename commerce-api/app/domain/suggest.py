"""Something that goes with the cart, or a first idea, chosen by the hour and the weather (bonus).

Why code chooses and not the model: a suggestion must be a real dish, open now, safe for
this person and from the restaurant already in the cart. Those are facts, so they come from
the database and the same policy as everything else (M5). A model only words them.

The supplied dataset sells no drinks, so a coffee or a coke can never be suggested. What
can be is what the same kitchen really sells: a vada with a dosa, rice with a curry.
"""

from sqlalchemy import select

from app.db.models import CartItem, Dish, Restaurant
from app.domain import moment
from app.domain.catalogue import Option, base_name, describe_dish, load_eater
from app.domain.context import Ctx
from app.domain.eta import order_eta, travel_minutes
from app.domain.moment import local_time, part_of_day, weather_in
from app.domain.policy import dish_problems, rupees, takes_orders
from app.schemas import Moment, PartOfDay, RestaurantRef, Sky, Suggestion, SuggestionsInput, SuggestionsView

MOST = 3

# What each dish is, and when it is especially welcome. The dataset has 46 dish names in
# up to four sizes. A test fails if a name is missing here.
_DISHES: dict[str, tuple[str, str]] = {
    "Masala Dosa": ("tiffin", "breakfast"),
    "Mysore Masala Dosa": ("tiffin", "breakfast"),
    "Rava Upma": ("tiffin", "breakfast cold"),
    "Idli Sambar": ("tiffin", "breakfast late cold"),
    "Medu Vada": ("side", "breakfast tea rain"),
    "Lemon Rice": ("staple", "hot"),
    "Chettinad Chicken": ("gravy", "cold"),
    "Veg Manchurian": ("gravy", "rain"),
    "Kung Pao Chicken": ("gravy", "cold"),
    "Chilli Paneer": ("gravy", "tea rain"),
    "Schezwan Fried Rice": ("staple", "cold"),
    "Egg Fried Rice": ("staple", ""),
    "Veg Hakka Noodles": ("staple", "late"),
    "Paneer Biryani": ("meal", ""),
    "Egg Biryani": ("meal", ""),
    "Veg Dum Biryani": ("meal", ""),
    "Mutton Biryani": ("meal", "cold"),
    "Hyderabadi Chicken Biryani": ("meal", ""),
    "Pav Bhaji": ("snack", "tea rain cold"),
    "Vada Pav": ("snack", "tea rain"),
    "Pani Puri": ("snack", "tea hot"),
    "Dabeli": ("snack", "tea"),
    "Bhel Puri": ("snack", "tea hot"),
    "Chicken Kathi Roll": ("snack", "tea late"),
    "Sprouts Chaat": ("side", "tea hot"),
    "Paneer Tikka Salad": ("side", "hot"),
    "Quinoa Salad": ("side", "hot"),
    "Millet Khichdi": ("staple", "late rain cold"),
    "Grilled Chicken Bowl": ("meal", ""),
    "Rasmalai": ("sweet", "hot"),
    "Fruit Custard": ("sweet", "hot"),
    "Peanut Chikki": ("sweet", "tea cold"),
    "Gulab Jamun": ("sweet", "late rain cold"),
    "Chocolate Brownie": ("sweet", "late cold"),
    "Jeera Rice": ("staple", ""),
    "Aloo Paratha": ("staple", "breakfast cold"),
    "Chole Bhature": ("meal", "breakfast"),
    "Dal Makhani": ("gravy", "cold"),
    "Rogan Josh": ("gravy", "cold"),
    "Butter Chicken": ("gravy", ""),
    "Paneer Butter Masala": ("gravy", ""),
    "Kadai Paneer": ("gravy", ""),
    "Veg Thali": ("meal", ""),
    "Fish Fry": ("side", "tea rain"),
    "Crab Masala": ("gravy", "cold"),
    "Prawn Curry": ("gravy", ""),
}

_GOES_WITH: dict[str, tuple[str, ...]] = {
    "staple": ("gravy", "side"),
    "gravy": ("staple", "side"),
    "tiffin": ("side",),
    "side": ("tiffin", "staple", "gravy", "meal"),
    "meal": ("side", "sweet"),
    "snack": ("snack",),
    "sweet": ("sweet",),
}

_TIME: dict[PartOfDay, tuple[str, str]] = {
    "breakfast": ("breakfast", "a breakfast favourite"),
    "tea time": ("tea", "a good evening snack"),
    "late night": ("late", "easy to eat late at night"),
    # Any full dish is lunch or dinner.
    "lunch": ("staple gravy meal", "a proper lunch"),
    "dinner": ("staple gravy meal", "a proper dinner"),
}
_WEATHER: dict[Sky, str] = {
    "rain": "good in the rain",
    "cold": "warming when it is cold",
    "hot": "light on a hot day",
}


def _reasons(name: str, part: PartOfDay, sky: Sky | None) -> list[str]:
    kind, tags = _DISHES[name]
    wanted, words = _TIME[part]
    found = [words] if set(wanted.split()) & {kind, *tags.split()} else []
    return found + ([_WEATHER[sky]] if sky in _WEATHER and sky in tags.split() else [])


def _partner(name: str, in_cart: list[str]) -> str | None:
    """The cart's dish that this one goes with. None also if the cart has that kind already."""
    kind = _DISHES[name][0]
    kinds = {_DISHES[other][0] for other in in_cart if other in _DISHES}
    if name in in_cart or (kind in kinds and kind not in ("snack", "sweet")):
        return None
    return next((other for other in in_cart if other in _DISHES and kind in _GOES_WITH[_DISHES[other][0]]), None)


def get_suggestions(ctx: Ctx, asked: SuggestionsInput) -> SuggestionsView:
    """Up to three safe dishes with the reasons for each: sides for a filled cart, or else first ideas.

    Each dish that can be ordered now gets a rank: within the usual budget first, then the one with
    the most reasons, and of two that tie the cheaper side or the better rated idea.
    """
    with ctx.sessions() as db:
        user, eater = load_eater(db, ctx, asked.avoid_allergens)
        cart = db.execute(
            select(Dish, CartItem.quantity).join(CartItem).where(CartItem.user_id == ctx.user_id).order_by(Dish.id)
        ).all()
        query = select(Dish, Restaurant).join(Restaurant).where(Restaurant.city == eater.city)
        if cart:
            # An order comes from one restaurant, so a side from anywhere else would empty the cart.
            query = query.where(Restaurant.id == cart[0][0].restaurant_id)
        rows = db.execute(query).all()

    now = ctx.now()
    at = moment.kitchen_time(now)
    part, weather = part_of_day(now), weather_in(eater.city)
    in_cart = [base_name(dish.name) for dish, _ in cart]
    total = sum(dish.price * quantity for dish, quantity in cart)
    budget = user.default_budget

    ranked: list[tuple[tuple[float, ...], str, Option, list[str]]] = []
    for dish, place in rows:
        name = base_name(dish.name)
        if name not in _DISHES or not takes_orders(place, at) or dish_problems(eater, dish):
            continue
        because = _reasons(name, part, weather.sky if weather else None)
        score = len(because)
        if in_cart:
            if not (partner := _partner(name, in_cart)):
                continue
            because = [f"goes well with {partner}", *because]
        elif not because:
            continue
        over = budget is not None and total + dish.price > budget
        if over and not in_cart:
            continue
        if over and budget is not None:
            because.append(f"takes the total to {rupees(total + dish.price)}, over your usual {rupees(budget)}")
        travel = travel_minutes(place, user)
        option = Option(dish, place, travel, order_eta([dish.prep_minutes], travel))
        # A side should be small, so the cheaper size wins. A first idea is chosen by its rating.
        last = float(dish.price) if in_cart else -(dish.rating + place.rating)
        ranked.append(((over, -score, last), name, option, because))

    ranked.sort(key=lambda row: (row[0], row[2].dish.id))
    best: dict[str, Suggestion] = {}
    for _, name, option, because in ranked:
        if name not in best and len(best) < MOST:
            best[name] = Suggestion(
                **describe_dish(option.dish, option.eta).model_dump(),
                restaurant=RestaurantRef(restaurant_id=option.restaurant.id, name=option.restaurant.name),
                because=because,
            )
    return SuggestionsView(
        moment=Moment(local_time=local_time(now), part_of_day=part, weather=weather),
        goes_with_cart=bool(in_cart),
        suggestions=list(best.values()),
    )
