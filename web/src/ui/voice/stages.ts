/**
 * Tells somebody who talks to Genie how the order is doing (bonus voice, G3).
 *
 * Only what is new is told, and only the newest: three stages that passed while Genie was
 * speaking become one sentence. The words are fixed, so no model can say that food has arrived when it has not.
 */
import { useEffect, useRef } from "react";
import type { Order, Trip } from "@/genie/types";
import { request } from "../request";
import { away, NEAR, riderAt, viewAt } from "../trip";
import { LINES } from "./aloud";

const STAGES = ["placed", "accepted", "preparing", "rider", "onway", "near", "arrived"] as const;
export type Stage = (typeof STAGES)[number];
const BY_STATUS = {
  PLACED: "placed",
  ACCEPTED: "accepted",
  PREPARING: "preparing",
  OUT_FOR_DELIVERY: "onway",
  DELIVERED: "arrived",
  CANCELLED: null,
} as const;

/** The API has the five statuses of the brief (M2). The rider's part comes from the trip, as on the map. */
export function stageOf(status: Order["status"], trip: Trip | null, now: number): Stage | null {
  if (trip && status === "PREPARING" && riderAt(trip, now).stage !== "none") return "rider";
  if (trip && status === "OUT_FOR_DELIVERY") {
    const { rider } = viewAt(trip, null, now);
    if (riderAt(trip, now).stage === "bringing" && rider && away(rider, trip.home) < NEAR) return "near";
  }
  return BY_STATUS[status];
}

/** The later of two, or null if nothing new happened. */
export const newer = (known: Stage | null, stage: Stage | null) =>
  stage && STAGES.indexOf(stage) > (known ? STAGES.indexOf(known) : -1) ? stage : null;

export type Update = { id: string; restaurant: string; stage: Stage };
/** With two orders on their way, "your food" could be either. */
export const updateAloud = ({ restaurant, stage }: Update, several: boolean) => {
  if (stage === "placed") return "";
  return several ? `About your order from ${restaurant}. ${LINES[stage]}` : LINES[stage];
};

/**
 * News waits for its turn. If the order was cancelled meanwhile, "the restaurant has accepted" is not true any more.
 */
export const stillTrue = (updates: Update[], orders: Order[]) =>
  updates.filter(({ id }) => orders.find((order) => order.order_id === id)?.status !== "CANCELLED");

/** More at once would use up the connections a browser allows to one site. */
const MOST = 3;
export const underWay = (orders: Order[]) =>
  orders.filter((order) => order.status !== "DELIVERED" && order.status !== "CANCELLED").slice(0, MOST);

/** Follows every order that is under way while the voice is on. */
export function useStages(on: boolean, orders: Order[], tell: (update: Update) => void) {
  const latest = useRef(tell);
  latest.current = tell;
  /** What the user knows already. "first" takes the next status as known: it is on the page, and is not news. */
  const known = useRef(new Map<string, Stage | "first">());
  const begun = useRef(false);
  const ids = underWay(orders)
    .map((order) => order.order_id)
    .join(" ");
  useEffect(() => {
    if (!on) {
      known.current.clear();
      begun.current = false;
      return;
    }
    const stops = ids
      .split(" ")
      .filter(Boolean)
      .map((id) => {
        if (!known.current.has(id)) known.current.set(id, begun.current ? "placed" : "first");
        let order: Order | undefined,
          trip: Trip | null = null,
          ahead = 0;
        const look = () => {
          if (!order) return;
          const stage = stageOf(order.status, trip, Date.now() + ahead);
          const before = known.current.get(id)!;
          const news = before === "first" ? null : newer(before, stage);
          if (before === "first" ? stage : news) known.current.set(id, stage!);
          if (news) latest.current({ id, restaurant: order.restaurant.name, stage: news });
        };
        const path = `/api/orders/${encodeURIComponent(id)}`;
        const events = new EventSource(`${path}/events`);
        const timer = setInterval(look, 500);
        const close = () => {
          events.close();
          clearInterval(timer);
        };
        events.addEventListener("status", (event) => {
          order = JSON.parse((event as MessageEvent<string>).data) as Order;
          look();
          if (order.status === "DELIVERED" || order.status === "CANCELLED") close();
        });
        // Without the trip there is no word about the rider, and everything else is still told.
        request<Trip>(`${path}/trip`).then((found) => {
          trip = found;
          ahead = Date.parse(found.now) - Date.now();
        }, console.warn);
        return close;
      });
    begun.current = true;
    return () => stops.forEach((stop) => stop());
  }, [on, ids]);
}
