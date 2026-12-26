"""Database tables. The diagram and the reasons for this shape are in ARCHITECTURE.md, "Data model"."""

from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import BigInteger, DateTime, ForeignKey, Identity, Index, Text, false, func
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    type_annotation_map = {
        str: Text,
        datetime: DateTime(timezone=True),
        list[str]: ARRAY(Text),
        dict[str, Any]: JSONB,
        list[dict[str, Any]]: JSONB,
    }


def _owner(**kwargs: Any) -> Mapped[UUID]:
    return mapped_column(ForeignKey("users.id", ondelete="CASCADE"), **kwargs)


class User(Base):
    __tablename__ = "users"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    # Null for visitors, and for users created by the eval token endpoint, who never log in.
    email: Mapped[str | None] = mapped_column(unique=True)
    password_hash: Mapped[str | None]
    # A visitor who has not signed up. They can fill a cart and talk to Genie, but not order.
    is_guest: Mapped[bool] = mapped_column(default=False, server_default=false())
    name: Mapped[str]
    diet: Mapped[str]
    allergens: Mapped[list[str]]
    city: Mapped[str]
    # The one line that orders and assistants use. The parts are only kept to edit it again.
    address: Mapped[str]
    address_parts: Mapped[dict[str, Any] | None]
    lat: Mapped[float]
    lng: Mapped[float]
    default_budget: Mapped[int | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class AccessToken(Base):
    __tablename__ = "access_tokens"
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = _owner(index=True)
    # Why (M1): only a hash is stored, so a leaked database holds no usable token.
    token_hash: Mapped[str] = mapped_column(unique=True)
    kind: Mapped[str]
    expires_at: Mapped[datetime]
    revoked_at: Mapped[datetime | None]


class Restaurant(Base):
    __tablename__ = "restaurants"
    id: Mapped[str] = mapped_column(primary_key=True)
    name: Mapped[str]
    city: Mapped[str] = mapped_column(index=True)
    cuisine: Mapped[str]
    # Why (M5): some descriptions contain prompt injections. The name warns anyone
    # tempted to return this to a model. Nothing in app/domain reads it.
    description_untrusted: Mapped[str] = mapped_column(deferred=True)
    lat: Mapped[float]
    lng: Mapped[float]
    rating: Mapped[float]
    open_hours: Mapped[str]
    is_open: Mapped[bool]
    price_band: Mapped[int]


class Dish(Base):
    __tablename__ = "dishes"
    id: Mapped[str] = mapped_column(primary_key=True)
    restaurant_id: Mapped[str] = mapped_column(ForeignKey("restaurants.id"), index=True)
    name: Mapped[str]
    veg_type: Mapped[str]
    jain_friendly: Mapped[bool]
    spice_level: Mapped[int]
    allergens: Mapped[list[str]]
    price: Mapped[int]
    prep_minutes: Mapped[int]
    rating: Mapped[float]


class Cart(Base):
    __tablename__ = "carts"
    user_id: Mapped[UUID] = _owner(primary_key=True)
    restaurant_id: Mapped[str | None] = mapped_column(ForeignKey("restaurants.id"))
    # Allergens the user mentioned for this order but has not saved to the profile.
    avoid_allergens: Mapped[list[str]]
    # Why (M3): goes up on every change. A confirmation stores the version it was
    # issued for, so any edit voids it. Never reset, or an old id could match again.
    version: Mapped[int] = mapped_column(default=0, server_default="0")


class CartItem(Base):
    __tablename__ = "cart_items"
    user_id: Mapped[UUID] = mapped_column(ForeignKey("carts.user_id", ondelete="CASCADE"), primary_key=True)
    dish_id: Mapped[str] = mapped_column(ForeignKey("dishes.id"), primary_key=True)
    quantity: Mapped[int]


class Confirmation(Base):
    __tablename__ = "confirmations"
    id: Mapped[str] = mapped_column(primary_key=True)
    user_id: Mapped[UUID] = _owner(index=True)
    cart_version: Mapped[int]
    # Exactly what the user was shown: dishes, quantities, prices and address.
    snapshot: Mapped[dict[str, Any]]
    total: Mapped[int]
    # 1 for a normal confirmation, 2 for the second one needed above the limit.
    step: Mapped[int]
    expires_at: Mapped[datetime]
    consumed_at: Mapped[datetime | None]


class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (Index("ix_orders_user_placed", "user_id", "placed_at"),)
    id: Mapped[str] = mapped_column(primary_key=True)
    user_id: Mapped[UUID] = _owner()
    restaurant_id: Mapped[str] = mapped_column(ForeignKey("restaurants.id"))
    # Why (M3): unique, so even if two calls race past every check, one id makes one order.
    confirmation_id: Mapped[str] = mapped_column(ForeignKey("confirmations.id"), unique=True)
    status: Mapped[str]
    total: Mapped[int]
    eta_minutes: Mapped[int]
    delivery_address: Mapped[str]
    # Copied from the user, because a pin moved later must not move an old delivery.
    # Empty for orders placed before there was a map.
    lat: Mapped[float | None]
    lng: Mapped[float | None]
    schedule: Mapped[dict[str, Any]]
    placed_at: Mapped[datetime]


class OrderItem(Base):
    __tablename__ = "order_items"
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"), primary_key=True)
    dish_id: Mapped[str] = mapped_column(ForeignKey("dishes.id"), primary_key=True)
    # Copied, so an old order stays correct if the menu changes.
    name: Mapped[str]
    unit_price: Mapped[int]
    quantity: Mapped[int]


class OrderEvent(Base):
    """An order enters each status once, so replaying a step cannot duplicate it."""

    __tablename__ = "order_events"
    order_id: Mapped[str] = mapped_column(ForeignKey("orders.id", ondelete="CASCADE"), primary_key=True)
    status: Mapped[str] = mapped_column(primary_key=True)
    at: Mapped[datetime]


class AuditEntry(Base):
    __tablename__ = "audit_log"
    __table_args__ = (Index("ix_audit_user", "user_id", "id"),)
    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    user_id: Mapped[UUID] = _owner()
    at: Mapped[datetime]
    via: Mapped[str]
    action: Mapped[str]
    outcome: Mapped[str]
    detail: Mapped[dict[str, Any]]
    prev_hash: Mapped[str]
    hash: Mapped[str]


class RateLimit(Base):
    __tablename__ = "rate_limits"
    key: Mapped[str] = mapped_column(primary_key=True)
    window_start: Mapped[datetime] = mapped_column(primary_key=True)
    count: Mapped[int]


class ChatMessage(Base):
    """Genie's conversations. Why here and not in the web app: this service owns every table,
    so "a conversation belongs to one user" is checked in the same place as carts and orders (M1)."""

    __tablename__ = "chat_messages"
    # A running number, so two messages saved in the same instant keep their order.
    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[UUID] = _owner()
    conversation_id: Mapped[UUID]
    role: Mapped[str]
    # Which model answered. Null for the user's own messages.
    model: Mapped[str | None]
    # Text and tool calls with their results, in the AI SDK's own format.
    parts: Mapped[list[dict[str, Any]]]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

    __table_args__ = (Index("ix_chat_messages_conversation", "user_id", "conversation_id", "id"),)
