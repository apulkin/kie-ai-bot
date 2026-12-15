import { Api } from "grammy";
import { createBot } from "./bot/create-bot";
import type { BotInfo, Deps } from "./bot/context";
import type { Env } from "./env";
import { createKieClient } from "./kie/client";
import { handleKieCallback, handleSetup, handleTelegram } from "./routes";

let botInfo: BotInfo | undefined;   // getMe один раз на изолят

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const makeDeps = (workerUrl: string): Deps => ({
      kie: (apiKey) => createKieClient(apiKey),
      fetchFn: fetch,
      now: () => Date.now(),
      workerUrl,
      enqueueChat: async (job) => { await env.JOBS.send(job); },
      waitUntil: (p) => ctx.waitUntil(p),
    });
    if (request.method === "GET" && url.pathname === "/") return new Response("ok");
    if (request.method === "POST" && url.pathname === "/tg") {
      const deps = makeDeps(url.origin);
      const getBot = async () => {
        botInfo ??= await new Api(env.BOT_TOKEN).getMe();
        return createBot(env, deps, botInfo);
      };
      return handleTelegram(request, env, getBot, Date.now());
    }
    if (request.method === "POST" && url.pathname === "/kie/callback") {
      return handleKieCallback(request, env, { ...makeDeps(url.origin), api: new Api(env.BOT_TOKEN) });
    }
    if (request.method === "POST" && url.pathname === "/admin/setup") {
      return handleSetup(request, env, new Api(env.BOT_TOKEN));
    }
    return new Response("not found", { status: 404 });
  },
  async queue(_batch: MessageBatch<unknown>, _env: Env): Promise<void> {},
  async scheduled(_controller: ScheduledController, _env: Env): Promise<void> {},
} satisfies ExportedHandler<Env>;
