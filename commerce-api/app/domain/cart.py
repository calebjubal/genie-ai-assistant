"""The cart: one per user, one restaurant at a time."""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import time

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.db.models import Cart, CartItem, Dish, Restaurant, User
from app.domain import moment
from app.domain.audit import record
from app.domain.context import Ctx, user_lock
from app.domain.eta import order_eta, travel_minutes
from app.domain.policy import (
    MAX_QUANTITY,
    Eater,
    closed_message,
    dish_problems,
    restaurant_problems,
    rupees,
    takes_orders,
)
from app.domain.profile import normalise_allergens, unverified_allergens
from app.domain.result import Code, Refusal
from app.schemas import AddItemInput, CartLine, CartView, RestaurantRef, UpdateItemInput


@dataclass(frozen=True)
class LoadedCart:
    user: User
    cart: Cart
    restaurant: Restaurant | None
    lines: list[tuple[Dish, int]]
    eater: Eater
    total: int
    eta_minutes: int | None
    at: time | None


def eater_of(user: User, cart: Cart, extra: Iterable[str] = ()) -> Eater:
    """Whom the rules protect: the profile, what was said in chat, and what this one request adds.

    Normalised again on every read, so names that an older version saved wrongly work too.
    """
    return Eater(user.diet, normalise_allergens([*user.allergens, *cart.avoid_allergens, *extra]), user.city)


def load_cart(db: Session, ctx: Ctx) -> LoadedCart:
    # Every user has a cart row from sign-up, so .one() only fails if the user is gone.
    user, cart = db.execute(select(User, Cart).join(Cart).where(User.id == ctx.user_id)).one()
    rows = db.execute(
        select(Dish, CartItem.quantity).join(CartItem).where(CartItem.user_id == ctx.user_id).order_by(Dish.id)
    ).all()
    lines = [(dish, quantity) for dish, quantity in rows]
    restaurant = db.get_one(Restaurant, lines[0][0].restaurant_id) if lines else None
    return LoadedCart(
        user=user,
        cart=cart,
        restaurant=restaurant,
        lines=lines,
        eater=eater_of(user, cart),
        total=sum(dish.price * quantity for dish, quantity in lines),
        eta_minutes=order_eta((d.prep_minutes for d, _ in lines), travel_minutes(restaurant, user))
        if restaurant
        else None,
        at=moment.kitchen_time(ctx.now()),
    )


def _warnings(loaded: LoadedCart) -> list[str]:
    warnings = []
    if loaded.restaurant and not takes_orders(loaded.restaurant, loaded.at):
        # Why here too: a cart can outlive the opening hours, and the user should not find out at the end.
        warnings.append(f"{closed_message(loaded.restaurant)} The cart is kept.")
    budget = loaded.user.default_budget
    if budget is not None and loaded.total > budget:
        warnings.append(f"The total of {rupees(loaded.total)} is over your usual budget of {rupees(budget)}.")
    if unverified := unverified_allergens(loaded.eater.allergens):
        warnings.append(
            f"Restaurants do not report {', '.join(unverified)}, so we cannot confirm these dishes are free of it."
        )
    return warnings


def describe_cart(loaded: LoadedCart) -> CartView:
    """The cart as a user or an assistant sees it: lines, total, delivery time, and what is wrong with a dish."""

    def line(dish: Dish, quantity: int) -> CartLine:
        problems = dish_problems(loaded.eater, dish)
        return CartLine(
            dish_id=dish.id,
            name=dish.name,
            quantity=quantity,
            unit_price=dish.price,
            line_total=dish.price * quantity,
            spice_level=dish.spice_level,
            veg_type=dish.veg_type,
            allergens=dish.allergens,
            problem=problems[0].message if problems else None,
        )

    place = loaded.restaurant
    return CartView(
        restaurant=RestaurantRef(restaurant_id=place.id, name=place.name) if place else None,
        items=[line(dish, quantity) for dish, quantity in loaded.lines],
        total=loaded.total,
        eta_minutes=loaded.eta_minutes,
        avoiding_allergens=list(loaded.eater.allergens),
        warnings=_warnings(loaded),
    )


def empty_cart(db: Session, ctx: Ctx, cart: Cart) -> None:
    db.execute(delete(CartItem).where(CartItem.user_id == cart.user_id))
    cart.restaurant_id = None
    # Why (M5): "I'm allergic to dairy" is still true after the order. Genie's chats are saved here, so
    # their allergies last until a new chat (see chat.py). An outside assistant's chat is unknown to us,
    # and its allergies would never end. Its tools tell it to pass them with every order.
    if ctx.via not in ("web", "genie"):
        cart.avoid_allergens = []
    cart.version += 1


def view_cart(ctx: Ctx) -> CartView:
    with ctx.sessions() as db:
        return describe_cart(load_cart(db, ctx))


def add_to_cart(ctx: Ctx, item: AddItemInput) -> CartView | Refusal:
    with user_lock(ctx) as db:
        result = _add(db, ctx, item)
        record(db, ctx, "add_to_cart", result, item.model_dump())
        return result


def _add(db: Session, ctx: Ctx, item: AddItemInput) -> CartView | Refusal:
    """Adds a dish if the user may have it, or says why not. A refusal leaves the dishes in the cart as they were."""
    loaded = load_cart(db, ctx)

    # Why (M5): remembered first, even if the add is refused below. "No peanuts"
    # must keep applying to whatever the user picks next.
    avoid = normalise_allergens([*loaded.cart.avoid_allergens, *item.avoid_allergens])
    if avoid != loaded.cart.avoid_allergens:
        loaded.cart.avoid_allergens = avoid
        loaded.cart.version += 1
        loaded = load_cart(db, ctx)

    dish = db.get(Dish, item.dish_id)
    if dish is None:
        return Refusal(Code.NOT_FOUND, f"There is no dish {item.dish_id}.", "Use a dish_id from a search or a menu.")
    restaurant = db.get_one(Restaurant, dish.restaurant_id)

    if problems := [*dish_problems(loaded.eater, dish), *restaurant_problems(loaded.eater, restaurant, loaded.at)]:
        return Refusal(problems[0].code, problems[0].message, "Offer a different dish. This rule cannot be overridden.")

    if loaded.restaurant and loaded.restaurant.id != restaurant.id:
        if not item.replace_cart:
            return Refusal(
                Code.DIFFERENT_RESTAURANT,
                f"The cart already has dishes from {loaded.restaurant.name}. An order comes from one restaurant.",
                "Ask the user whether to start a new cart, then call again with replace_cart: true.",
                # For an app that shows the choice as two buttons.
                {"cart_restaurant": loaded.restaurant.name, "new_restaurant": restaurant.name},
            )
        db.execute(delete(CartItem).where(CartItem.user_id == ctx.user_id))

    line = db.get(CartItem, (ctx.user_id, dish.id))
    quantity = item.quantity + (line.quantity if line else 0)
    if quantity > MAX_QUANTITY:
        return Refusal(Code.QUANTITY_LIMIT, f"The limit is {MAX_QUANTITY} of one dish.")
    if line:
        line.quantity = quantity
    else:
        db.add(CartItem(user_id=ctx.user_id, dish_id=dish.id, quantity=quantity))
    loaded.cart.restaurant_id = restaurant.id
    loaded.cart.version += 1
    return describe_cart(load_cart(db, ctx))


def update_cart_item(ctx: Ctx, item: UpdateItemInput) -> CartView | Refusal:
    """Sets a quantity. Zero removes the dish."""
    with user_lock(ctx) as db:
        result = _update(db, ctx, item)
        record(db, ctx, "update_cart_item", result, item.model_dump())
        return result


def _update(db: Session, ctx: Ctx, item: UpdateItemInput) -> CartView | Refusal:
    loaded = load_cart(db, ctx)
    line = db.get(CartItem, (ctx.user_id, item.dish_id))
    if line is None:
        return Refusal(Code.NOT_FOUND, f"{item.dish_id} is not in the cart.", "View the cart to see what is in it.")
    if item.quantity == 0:
        db.delete(line)
        # Why: avoided allergens stay, even when this empties the cart. A swap is a
        # remove followed by an add, and "no peanuts" must survive the gap.
        if len(loaded.lines) == 1:
            loaded.cart.restaurant_id = None
    else:
        # Why: removing is always allowed, but asking for more of a dish that has
        # become unsafe is not.
        if problems := dish_problems(loaded.eater, db.get_one(Dish, item.dish_id)):
            return Refusal(problems[0].code, problems[0].message, "Remove it by setting the quantity to 0.")
        line.quantity = item.quantity
    loaded.cart.version += 1
    return describe_cart(load_cart(db, ctx))


def clear_cart(ctx: Ctx) -> CartView:
    """Takes everything out. No MCP tool offers this."""
    with user_lock(ctx) as db:
        empty_cart(db, ctx, load_cart(db, ctx).cart)
        result = describe_cart(load_cart(db, ctx))
        record(db, ctx, "clear_cart", result, {})
        return result
