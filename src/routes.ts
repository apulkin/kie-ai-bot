import type { Api, Bot } from "grammy";
import type { Update } from "grammy/types";
import type { MyContext } from "./bot/context";
import { markUpdateProcessed } from "./db/updates";
import type { Env } from "./env";
import { T } from "./texts";

function secretOk(given: string | null, env: Env): boolean {
  return env.WEBHOOK_SECRET !== "" && given === env.WEBHOOK_SECRET;
}

export async function handleTelegram(
  req: Request,
  env: Env,
  getBot: () => Promise<Bot<MyContext>>,
  now: number,
): Promise<Response> {
  if (!secretOk(req.headers.get("X-Telegram-Bot-Api-Secret-Token"), env)) return new Response("unauthorized", { status: 401 });
  try {
    const update = (await req.json()) as Update;
    if (!(await markUpdateProcessed(env.DB, update.update_id, now))) return new Response("ok");
    const bot = await getBot();
    await bot.handleUpdate(update);
  } catch (e) {
    console.error("update failed:", e instanceof Error ? e.message : "unknown");
  }
  return new Response("ok");
}

export async function handleSetup(req: Request, env: Env, api: Api): Promise<Response> {
  if (env.WEBHOOK_SECRET === "" || req.headers.get("Authorization") !== `Bearer ${env.WEBHOOK_SECRET}`) {
    return new Response("unauthorized", { status: 401 });
  }
  const origin = new URL(req.url).origin;
  await api.setWebhook(`${origin}/tg`, {
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query"],
  });
  await api.setMyCommands(T.commands);
  await api.setMyDescription(T.botDescription);
  await api.setMyShortDescription(T.botShortDescription);
  return Response.json(await api.getWebhookInfo());
}
