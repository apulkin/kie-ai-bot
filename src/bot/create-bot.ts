import { Bot } from "grammy";
import { touchUser } from "../db/users";
import type { Env } from "../env";
import { T } from "../texts";
import { accessDecision } from "./access";
import { registerChat } from "./chat-mode";
import { registerGeneration } from "./generation";
import { registerOnboarding } from "./onboarding";
import { registerSettings } from "./settings";
import type { BotInfo, Deps, MyContext } from "./context";

export function createBot(env: Env, deps: Deps, botInfo: BotInfo): Bot<MyContext> {
  const bot = new Bot<MyContext>(env.BOT_TOKEN, { botInfo });

  // (1) доступ: чужим и при закрытии отвечаем и дальше не идём, в БД не пишем
  bot.use(async (ctx, next) => {
    ctx.env = env;
    ctx.deps = deps;
    const from = ctx.from;
    if (!from) return;
    const decision = accessDecision(env, from.id);
    if (decision === "ok") return next();
    if (ctx.callbackQuery) await ctx.answerCallbackQuery();
    const text = decision === "closed" ? T.closed(env.GITHUB_URL) : T.privateBot(from.id, env.GITHUB_URL);
    await ctx.api.sendMessage(ctx.chat?.id ?? from.id, text, { parse_mode: "HTML" });
  });

  // (2) пользователь
  bot.use(async (ctx, next) => {
    ctx.user = await touchUser(env.DB, ctx.from!.id, ctx.chat?.id ?? ctx.from!.id, deps.now());
    return next();
  });

  // (3) обработчики Tasks 9–12 подключаются здесь:
  registerOnboarding(bot);
  registerGeneration(bot);
  registerSettings(bot);   // до чата: кнопки меню и команды не должны уходить в чат
  registerChat(bot);   // после generation: её текстовый обработчик сбрасывает flow и зовёт next()

  // (4) ошибки: без ключей в логе
  bot.catch(async (err) => {
    console.error("bot error:", err.error instanceof Error ? err.error.message : "unknown");
    try {
      await err.ctx.api.sendMessage(err.ctx.chat?.id ?? err.ctx.from!.id, T.errors.other, { parse_mode: "HTML" });
    } catch {
      /* пользователю не доставили — ничего не делаем */
    }
  });

  return bot;
}
