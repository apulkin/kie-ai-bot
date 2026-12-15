import type { Env } from "./env";

export default {
  async fetch(request: Request, _env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") return new Response("ok");
    return new Response("not found", { status: 404 });
  },
  async queue(_batch: MessageBatch<unknown>, _env: Env): Promise<void> {},
  async scheduled(_controller: ScheduledController, _env: Env): Promise<void> {},
} satisfies ExportedHandler<Env>;
