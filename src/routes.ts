import type { Api, Bot } from "grammy";
import type { Update } from "grammy/types";
import type { JobDeps, MyContext } from "./bot/context";
import { markUpdateProcessed } from "./db/updates";
import { getTaskByToken } from "./db/tasks";
import type { Env } from "./env";
import { deliverTask } from "./jobs/deliver";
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
  // бот (getMe) — до отметки update: если не удалось, ничего не сделано и Telegram пришлёт update снова
  let bot: Bot<MyContext>;
  try {
    bot = await getBot();
  } catch (e) {
    console.error("bot init failed:", e instanceof Error ? e.message : "unknown");
    return new Response("bot init failed", { status: 503 });
  }
  try {
    const update = (await req.json()) as Update;
    if (!(await markUpdateProcessed(env.DB, update.update_id, now))) return new Response("ok");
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

/** Уведомление Kie: тело не читаем, результат всегда перепроверяется через getTask с ключом пользователя. */
export async function handleKieCallback(req: Request, env: Env, deps: JobDeps): Promise<Response> {
  const token = new URL(req.url).searchParams.get("t");
  if (token) {
    const task = await getTaskByToken(env.DB, token);
    // expired — бот перестал ждать, но поздний результат всё равно доставляем
    if (task && (task.status === "pending" || task.status === "expired")) {
      deps.waitUntil(deliverTask(deps, env, task.id).catch((e) => {
        console.error("deliver failed:", e instanceof Error ? e.message : "unknown");
      }));
    }
  }
  return new Response("ok");
}
