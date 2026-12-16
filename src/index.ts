import { Api } from "grammy";
import { createBot } from "./bot/create-bot";
import type { BotInfo, Deps, JobDeps } from "./bot/context";
import type { Env } from "./env";
import { runChatJob, type ChatJob } from "./jobs/chat-job";
import { createKieClient } from "./kie/client";
import { platformFetch } from "./platform-fetch";
import { sweep } from "./jobs/sweeper";
import { handleKieCallback, handleSetup, handleTelegram } from "./routes";

let botInfo: BotInfo | undefined;   // getMe один раз на изолят

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const makeDeps = (workerUrl: string): Deps => ({
      kie: (apiKey) => createKieClient(apiKey),
      fetchFn: platformFetch,
      now: () => Date.now(),
      workerUrl,
      enqueueChat: async (job) => { await env.JOBS.send(job); },   // отказ очереди обрабатывает sendToChat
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
  async queue(batch: MessageBatch<ChatJob>, env: Env): Promise<void> {
    const api = new Api(env.BOT_TOKEN);
    const deps: JobDeps = {
      kie: (apiKey) => createKieClient(apiKey),
      fetchFn: platformFetch,
      now: () => Date.now(),
      workerUrl: "",
      enqueueChat: async () => {},
      waitUntil: (p) => { p.catch(() => {}); },
      api,
    };
    for (const msg of batch.messages) {
      try {
        await runChatJob(deps, env, msg.body);
      } catch (e) {
        console.error("chat job failed:", e instanceof Error ? e.message : "unknown");
      }
      msg.ack();   // платный вызов не повторяем ни при каком исходе
    }
  },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const deps: JobDeps = {
      kie: (apiKey) => createKieClient(apiKey),
      fetchFn: platformFetch,
      now: () => Date.now(),
      workerUrl: "",
      enqueueChat: async () => {},
      waitUntil: (p) => { p.catch(() => {}); },
      api: new Api(env.BOT_TOKEN),
    };
    ctx.waitUntil(sweep(deps, env, controller.cron, Date.now()));
  },
} satisfies ExportedHandler<Env, ChatJob>;
