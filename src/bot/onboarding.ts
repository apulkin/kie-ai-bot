import type { Bot } from "grammy";
import { byKey, MODELS } from "../catalog/models";
import { maskKey } from "../crypto";
import { getKieKey, getUser, setKieKey, updateUser } from "../db/users";
import { classifyKieError, KieError } from "../kie/errors";
import { LOW_BALANCE, T } from "../texts";
import type { MyContext } from "./context";
import { favoritesKeyboard, mainMenu, resumeKeyboard, startKeyboard, topupKeyboard } from "./keyboards";

type Category = "image" | "video" | "text";
const ORDER: Category[] = ["image", "video", "text"];
const HTML = { parse_mode: "HTML" as const };

/** true, если ключ есть и настройка завершена; иначе просит завершить настройку. */
export async function requireReady(ctx: MyContext): Promise<boolean> {
  if (ctx.user.kieKeyEnc && ctx.user.onboarding === "done") return true;
  await ctx.reply(T.needSetup, { ...HTML, reply_markup: resumeKeyboard() });
  return false;
}

/** Экран выбора избранных моделей для категории (используется и в /models). */
export async function showFavorites(ctx: MyContext, category: Category): Promise<void> {
  const user = (await getUser(ctx.env.DB, ctx.user.telegramId)) ?? ctx.user;
  await ctx.reply(T.favoritesTitle(category), { ...HTML, reply_markup: favoritesKeyboard(category, user.favorites) });
}

async function startFavorites(ctx: MyContext): Promise<void> {
  const id = ctx.user.telegramId;
  const user = await getUser(ctx.env.DB, id);
  const patch: Parameters<typeof updateUser>[2] = { onboarding: "favorites" };
  if (user && user.favorites.length === 0) patch.favorites = MODELS.filter((m) => m.recommended).map((m) => m.key);
  await updateUser(ctx.env.DB, id, patch);
  await showFavorites(ctx, "image");
}

async function showTopup(ctx: MyContext): Promise<void> {
  await updateUser(ctx.env.DB, ctx.user.telegramId, { onboarding: "topup" });
  await ctx.reply(T.topup, { ...HTML, reply_markup: topupKeyboard() });
}

async function askKey(ctx: MyContext): Promise<void> {
  await updateUser(ctx.env.DB, ctx.user.telegramId, { onboarding: "key", awaitingKey: true });
  await ctx.reply(T.keyInstructions, { ...HTML, link_preview_options: { is_disabled: true } });
}

async function sendWelcome(ctx: MyContext): Promise<void> {
  await ctx.reply(T.welcome, { ...HTML, link_preview_options: { is_disabled: true }, reply_markup: startKeyboard() });
}

async function handleKey(ctx: MyContext, key: string): Promise<void> {
  const id = ctx.user.telegramId;
  try {
    await ctx.deleteMessage();
  } catch {
    /* не удалось удалить — не мешаем */
  }
  if (/\s/.test(key) || key.length < 16) {
    await ctx.reply(T.keyBadFormat, HTML);
    return;
  }
  let credits: number;
  try {
    credits = await ctx.deps.kie(key).getCredits();
  } catch (e) {
    await ctx.reply(T.errors[e instanceof KieError ? classifyKieError(e) : "other"], HTML);
    return;
  }
  await setKieKey(ctx.env.DB, id, key, ctx.env.ENCRYPTION_KEY);
  await updateUser(ctx.env.DB, id, { awaitingKey: false });
  await ctx.reply(T.keyAccepted(maskKey(key), credits), HTML);
  if (ctx.user.onboarding === "done") return;
  if (credits < LOW_BALANCE) await showTopup(ctx);
  else await startFavorites(ctx);
}

async function resume(ctx: MyContext): Promise<void> {
  const user = (await getUser(ctx.env.DB, ctx.user.telegramId)) ?? ctx.user;
  switch (user.onboarding) {
    case "new": return sendWelcome(ctx);
    case "key": return askKey(ctx);
    case "topup": return showTopup(ctx);
    case "favorites": return showFavorites(ctx, "image");
    case "done": await ctx.reply(T.welcomeBack, { ...HTML, reply_markup: mainMenu() });
  }
}

export function registerOnboarding(bot: Bot<MyContext>): void {
  bot.command("start", async (ctx) => {
    if (ctx.user.onboarding === "done") {
      await ctx.reply(T.welcomeBack, { ...HTML, reply_markup: mainMenu() });
    } else {
      await sendWelcome(ctx);
    }
  });

  bot.callbackQuery("ob:start", async (ctx) => {
    await ctx.answerCallbackQuery();
    await askKey(ctx);
  });

  bot.callbackQuery("ob:resume", async (ctx) => {
    await ctx.answerCallbackQuery();
    await resume(ctx);
  });

  bot.callbackQuery("ob:skip", async (ctx) => {
    await ctx.answerCallbackQuery();
    await startFavorites(ctx);
  });

  bot.callbackQuery("ob:topped", async (ctx) => {
    await ctx.answerCallbackQuery();
    const apiKey = await getKieKey(ctx.env.DB, ctx.user.telegramId, ctx.env.ENCRYPTION_KEY);
    if (!apiKey) return askKey(ctx);
    let credits: number;
    try {
      credits = await ctx.deps.kie(apiKey).getCredits();
    } catch (e) {
      await ctx.reply(T.errors[e instanceof KieError ? classifyKieError(e) : "other"], HTML);
      return;
    }
    if (credits >= LOW_BALANCE) await startFavorites(ctx);
    else await ctx.reply(T.topupStill(credits), { ...HTML, reply_markup: topupKeyboard() });
  });

  bot.callbackQuery(/^fav:t:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const model = byKey(ctx.match[1]);
    if (!model) return;
    const user = (await getUser(ctx.env.DB, ctx.user.telegramId)) ?? ctx.user;
    const favorites = user.favorites.includes(model.key)
      ? user.favorites.filter((k) => k !== model.key)
      : [...user.favorites, model.key];
    await updateUser(ctx.env.DB, user.telegramId, { favorites });
    await ctx.editMessageReplyMarkup({ reply_markup: favoritesKeyboard(model.category, favorites) });
  });

  bot.callbackQuery(/^fav:n:(image|video|text)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const category = ctx.match[1] as Category;
    const next = ORDER[ORDER.indexOf(category) + 1];
    if (next) return showFavorites(ctx, next);
    const user = (await getUser(ctx.env.DB, ctx.user.telegramId)) ?? ctx.user;
    if (user.onboarding === "done") {
      await ctx.reply(T.saved, { ...HTML, reply_markup: mainMenu() });
    } else {
      await updateUser(ctx.env.DB, user.telegramId, { onboarding: "done" });
      await ctx.reply(T.finish, { ...HTML, reply_markup: mainMenu() });
    }
  });

  // текст-ключ: ловим только пока ждём ключ; команды и прочее пропускаем дальше
  bot.on("message:text", async (ctx, next) => {
    if (!ctx.user.awaitingKey || ctx.msg.text.startsWith("/")) return next();
    await handleKey(ctx, ctx.msg.text.trim());
  });
}
