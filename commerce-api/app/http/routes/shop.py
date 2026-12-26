"""Search, menus and the cart (M2, M5)."""

from typing import Annotated

from fastapi import APIRouter, Query

from app.domain.cart import add_to_cart, clear_cart, update_cart_item, view_cart
from app.domain.catalogue import get_menu, search_restaurants
from app.domain.suggest import get_suggestions
from app.http.deps import CurrentUser
from app.http.errors import ITEM_ERRORS, SIGNED_IN_ERRORS, unwrap
from app.schemas import (
    AddItemInput,
    CartView,
    MenuView,
    SearchInput,
    SearchResult,
    SuggestionsInput,
    SuggestionsView,
    UpdateItemInput,
)

router = APIRouter(responses=SIGNED_IN_ERRORS)


@router.get("/restaurants", tags=["Browse"])
def search(ctx: CurrentUser, filters: Annotated[SearchInput, Query()]) -> SearchResult:
    """Finds open restaurants in the user's city with dishes that are safe for them.

    `query` takes a whole phrase: *"spicy dosa under 300, no peanuts"* becomes filters.
    If nothing matches, `no_match` says why and offers the nearest safe dishes.
    """
    return search_restaurants(ctx, filters)


@router.get("/restaurants/{restaurant_id}/menu", tags=["Browse"], responses=ITEM_ERRORS)
def menu(restaurant_id: str, ctx: CurrentUser) -> MenuView:
    """Safe dishes, plus the blocked ones with the reason."""
    return unwrap(get_menu(ctx, restaurant_id))


@router.get("/suggestions", tags=["Browse"])
def suggestions(ctx: CurrentUser, asked: Annotated[SuggestionsInput, Query()]) -> SuggestionsView:
    """What suits the hour and the weather. With a cart: what goes with it, from the same restaurant."""
    return get_suggestions(ctx, asked)


@router.get("/cart", tags=["Cart"])
def read_cart(ctx: CurrentUser) -> CartView:
    return view_cart(ctx)


@router.delete("/cart", tags=["Cart"])
def start_over(ctx: CurrentUser) -> CartView:
    """Empties the cart. An outside assistant's extra allergens end here, those said to Genie end with that chat."""
    return clear_cart(ctx)


@router.post("/cart/items", tags=["Cart"], responses=ITEM_ERRORS)
def add_item(item: AddItemInput, ctx: CurrentUser) -> CartView:
    """Refuses allergens, diet conflicts, closed restaurants, other cities and a second restaurant.

    There is no parameter to override a refusal.
    """
    return unwrap(add_to_cart(ctx, item))


@router.patch("/cart/items", tags=["Cart"], responses=ITEM_ERRORS)
def set_quantity(item: UpdateItemInput, ctx: CurrentUser) -> CartView:
    """Sets a quantity. 0 removes the dish."""
    return unwrap(update_cart_item(ctx, item))
