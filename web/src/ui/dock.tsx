/** What stands above the message box: an order on its way, a cart that waits, and the countdown after a yes. */
import { rupees } from "@/genie/trace";
import type { Cart, Order } from "@/genie/types";
import { statusOf } from "./panels";

/** On a small screen the map is in the other view. This says how the order is doing and leads there. */
export function OnItsWay({ order, onTrack }: { order: Order; onTrack: () => void }) {
  return (
    <button className="on-way" onClick={onTrack}>
      <img src="/map/rider.svg" alt="" />
      <span>{statusOf(order)}</span>
      <b>See map</b>
    </button>
  );
}

/** A cart filled by hand or by another assistant can be ordered from the chat too. */
export function CartBar({ cart, onOrder }: { cart: Cart; onOrder: () => void }) {
  return (
    <div className="cart-bar">
      <span>
        In your cart: {cart.items.reduce((sum, item) => sum + item.quantity, 0)} from {cart.restaurant?.name}
      </span>
      <b className="figure">{rupees(cart.total)}</b>
      <button className="primary" onClick={onOrder}>
        Order this
      </button>
    </div>
  );
}

type CountdownProps = {
  /** When the yes is sent. Null while somebody is still writing or speaking. */
  until: number | null;
  now: number;
  spoken: boolean;
  onWait: () => void;
  onOrder: () => void;
};

/** The last moment to change your mind. Nothing has been sent yet. */
export function Countdown({ until, now, spoken, onWait, onOrder }: CountdownProps) {
  const paused = spoken
    ? "Nothing is ordered while one of us is speaking."
    : "Finish writing. Nothing is ordered until you send it.";
  return (
    <div className="hold" role="status">
      <span>
        {until === null ? paused : `Ordering in ${Math.max(1, Math.ceil((until - Math.max(now, 0)) / 1000))} s`}
      </span>
      <button onClick={onWait}>Wait, not yet</button>
      {until !== null && (
        <button className="primary" onClick={onOrder}>
          Order now
        </button>
      )}
    </div>
  );
}
