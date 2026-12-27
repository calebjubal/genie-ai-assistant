/** What stands in one of Genie's answers: its steps, dishes to choose from, and the summary with the button. */
import { describe, rupees } from "@/genie/trace";
import type { Cart, Dish, GenieMessage, Preview, ToolCall } from "@/genie/types";
import { modelName } from "./models";

const MARKS = { working: "…", done: "✓", refused: "✕", "needs you": "!" };
const sameItems = (a: Cart, b: Cart) =>
  JSON.stringify(a.items.map((item) => [item.dish_id, item.quantity]).sort()) ===
  JSON.stringify(b.items.map((item) => [item.dish_id, item.quantity]).sort());

function TraceLine({ call, past }: { call: ToolCall; past: boolean }) {
  const { verdict: then, text } = describe(call);
  // A question from an earlier answer is settled. Only the open one may ask for attention.
  const verdict = past && then === "needs you" ? "done" : then;
  return (
    <li className={verdict.replace(" ", "-")}>
      <details>
        <summary>
          <i aria-hidden>{MARKS[verdict]}</i>
          <span>
            {text} <code>{call.tool}</code>
          </span>
          {verdict !== "done" && verdict !== "working" && <b>{verdict}</b>}
        </summary>
        <pre>
          {call.tool}({JSON.stringify(call.input, null, 1)}){"\n→ "}
          {JSON.stringify(call.output, null, 1)}
        </pre>
      </details>
    </li>
  );
}

/**
 * What Genie did (G1). Open while it works. Afterwards more than two steps fold into the
 * last one, so the answer stays in view. A refusal is counted there and never hidden.
 */
export function Trace({ calls, working, past }: { calls: ToolCall[]; working: boolean; past: boolean }) {
  const list = (
    <ul className="trace">
      {calls.map((call) => (
        <TraceLine key={call.id} call={call} past={past} />
      ))}
    </ul>
  );
  if (working || calls.length < 3) return list;
  const steps = calls.map(describe);
  const last = steps.at(-1)!;
  const refused = steps.filter(({ verdict }) => verdict === "refused").length;
  return (
    <details className="steps">
      <summary>
        <span>{last.text}</span>
        <small>
          {calls.length} steps{refused > 0 && <b className="refused">, {refused} refused</b>}
        </small>
        <code>{calls.map((call) => call.tool).join(" → ")}</code>
      </summary>
      {list}
    </details>
  );
}

/** India's own marks for food: a green dot, a yellow one for egg, and a red-brown triangle for meat. */
function FoodMark({ type }: { type: string }) {
  const [colour, words] =
    type === "veg"
      ? ["#1c6e3e", "Vegetarian"]
      : type === "egg"
        ? ["#a86f00", "Contains egg"]
        : ["#8f2d16", "Not vegetarian"];
  return (
    <svg className="food-mark" viewBox="0 0 16 16" role="img" aria-label={words}>
      <rect x="1" y="1" width="14" height="14" rx="2" fill="none" stroke={colour} strokeWidth="1.6" />
      {type === "veg" || type === "egg" ? (
        <circle cx="8" cy="8" r="3.6" fill={colour} />
      ) : (
        <path d="M8 4 L12.4 11.6 H3.6 Z" fill={colour} />
      )}
    </svg>
  );
}

/** Choosing sends a normal message. The tools then check the dish like any other request. */
export function Dishes({ dishes, onChoose }: { dishes: Dish[]; onChoose?: (text: string) => void }) {
  return (
    <ul className="dishes">
      {dishes.map((dish) => (
        <li key={dish.dish_id}>
          <FoodMark type={dish.veg_type} />
          <div>
            <b>{dish.name}</b>
            <p>{dish.restaurant.name}</p>
            <p className="about">
              <span>{dish.eta_minutes} min</span>
              <span>★ {dish.rating}</span>
              <span className="spice" role="img" aria-label={`Spice ${dish.spice_level} of 5`}>
                {[1, 2, 3, 4, 5].map((level) => (
                  <i key={level} className={level <= dish.spice_level ? "on" : ""} />
                ))}
              </span>
            </p>
          </div>
          <b className="figure">{rupees(dish.price)}</b>
          {onChoose && (
            <button
              aria-label={`Choose ${dish.name} from ${dish.restaurant.name}`}
              onClick={() => onChoose(`${dish.name} from ${dish.restaurant.name}, please`)}
            >
              Choose
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function PreviewCard({
  preview,
  cart,
  held,
  onYes,
  onCheck,
}: {
  preview: Preview;
  cart: Cart | null;
  held: boolean;
  onYes?: () => void;
  onCheck: () => void;
}) {
  // An old summary must not look like something still to decide.
  if (!onYes)
    return (
      <p className="closed">
        {preview.restaurant?.name}, {rupees(preview.total)}
        <small>no longer open</small>
      </p>
    );
  // The API would refuse the order (CART_CHANGED). Better to say so before the click.
  if (cart && !sameItems(preview, cart)) {
    if (cart.items.length === 0) return <p className="closed">Your cart is empty now, so this summary is closed.</p>;
    return (
      <div className="preview">
        <p>Your cart changed after this summary.</p>
        <button className="primary" onClick={onCheck}>
          Show the new summary
        </button>
      </div>
    );
  }
  return (
    <div className="preview">
      <h3>{preview.restaurant?.name}</h3>
      <ul className="items">
        {preview.items.map((item) => (
          <li key={item.dish_id}>
            <span>
              {item.quantity} × {item.name}
            </span>
            <b className="figure">{rupees(item.line_total ?? 0)}</b>
          </li>
        ))}
      </ul>
      <p className="total">
        <span>
          Total<small>about {preview.eta_minutes} min</small>
        </span>
        <b className="figure">{rupees(preview.total)}</b>
      </p>
      <p>To {preview.delivery_address}</p>
      {preview.warnings.map((warning) => (
        <p key={warning} className="note">
          {warning}
        </p>
      ))}
      <button className="primary" disabled={held} onClick={onYes}>
        Yes, place the order
      </button>
    </div>
  );
}

export function Facts({ message }: { message: GenieMessage }) {
  const { model, switched, seconds } = message.metadata ?? {};
  if (!model) return null;
  return (
    <p className="facts">
      Answered by {modelName(model)}
      {seconds ? ` in ${Math.max(1, Math.round(seconds))} s` : ""}
      {switched && ", because the first model did not answer"}
    </p>
  );
}
