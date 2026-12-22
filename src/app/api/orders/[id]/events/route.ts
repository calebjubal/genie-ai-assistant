/** Live order status as server-sent events (G3). */
import { trackOrder } from "@/domain/orders";
import { userRoute } from "@/http/route";

export const maxDuration = 300;
// Ends a little before Vercel would cut it off. The browser then reconnects by itself.
const LIFETIME_MS = 280_000;
const HEARTBEAT_MS = 15_000;

export const GET = userRoute({}, async (ctx, _data, { id }, request) => {
  const first = await trackOrder(ctx, id!);
  if (!first.ok) return first;
  const encoder = new TextEncoder();
  const endsAt = Date.now() + LIFETIME_MS;
  let stopped = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const stop = () => { if (!stopped) { stopped = true; controller.close(); } };
      request.signal.addEventListener("abort", stop);
      const send = (text: string) => { if (!stopped) controller.enqueue(encoder.encode(text)); };
      try {
        let order = first.data;
        send(`event: status\ndata: ${JSON.stringify(order)}\n\n`);
        while (!stopped && order.next_step && Date.now() < endsAt) {
          // Why: sleeps until the next step is due and does not poll the
          // database. The short waits only keep the connection open.
          const wait = new Date(order.next_step.due_at).getTime() - Date.now();
          await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(wait, 0) + 20, HEARTBEAT_MS)));
          if (stopped) return;
          if (wait > HEARTBEAT_MS) { send(": waiting\n\n"); continue; }
          const next = await trackOrder(ctx, id!);
          if (!next.ok) break;
          if (next.data.status !== order.status) send(`event: status\ndata: ${JSON.stringify(next.data)}\n\n`);
          order = next.data;
        }
      } catch (error) {
        console.error(error);
      }
      stop();
    },
    cancel() { stopped = true; },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" },
  });
});
