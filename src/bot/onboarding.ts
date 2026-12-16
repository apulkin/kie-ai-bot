import type { Api, Bot } from "grammy";
import { byKey, defaultFavorites, isHidden } from "../catalog/models";
import { maskKey } from "../crypto";
import { getKieKey, getUser, setKieKey, updateUser } from "../db/users";
import { classifyKieError, type KieErrorKind } from "../kie/errors";
import { LOW_BALANCE, MENU, T } from "../texts";
import type { MyContext } from "./context";
import { favoritesKeyboard, keyCancelKeyboard, mainMenu, resumeKeyboard, startKeyboard, topupKeyboard } from "./keyboards";

type Category = "image" | "video" | "text";
const ORDER: Category[] = ["image", "video", "text"];
const HTML = { parse_mode: "HTML" as const };
const MENU_TEXTS = new Set<string>(Object.values(MENU));

/** Ключ не работает или упёрся в лимит: дальше бот ждёт новый ключ. */
export const needsNewKey = (kind: KieErrorKind): boolean => kind === "bad_key" || kind === "key_limit";

/**
 * Режим ввода нового ключа: следующий текст считается ключом (сообщение сразу удаляется),
 * под инструкцией — «Отмена». Работает и вне update (чат и генерация в фоне).
 */
export async function askNewKey(db: D1Database, api: Api, telegramId: number, chatId: number): Promise<void> {
  await updateUser(db, telegramId, { awaitingKey: true });
  await api.sendMessage(chatId, T.keyInstructions, {
    ...HTML, link_preview_options: { is_disabled: true }, reply_markup: keyCancelKeyboard(),
  });
}

/** То же из обработчика update («Сменить ключ», /key). */
export const askNewKeyHere = (ctx: MyContext): Promise<void> =>
  askNewKey(ctx.env.DB, ctx.api, ctx.user.telegramId, ctx.chat!.id);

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
  if (user && user.favorites.length === 0) patch.favorites = defaultFavorites();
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
  // настроенному пользователю всегда оставляем выход из режима ключа
  const opts = ctx.user.onboarding === "done" ? { ...HTML, reply_markup: keyCancelKeyboard() } : HTML;
  if (/\s/.test(key) || key.length < 16) {
    await ctx.reply(T.keyBadFormat, opts);
    return;
  }
  let credits: number;
  try {
    credits = await ctx.deps.kie(key).getCredits();
  } catch (e) {
    await ctx.reply(T.errors[classifyKieError(e)], opts);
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
      if (ctx.user.awaitingKey) await updateUser(ctx.env.DB, ctx.user.telegramId, { awaitingKey: false });
      await ctx.reply(T.welcomeBack, { ...HTML, reply_markup: mainMenu() });
    } else {
      await sendWelcome(ctx);
    }
  });

  bot.callbackQuery("ob:start", async (ctx) => {
    await ctx.answerCallbackQuery();
    // старая кнопка после завершённой настройки: смена ключа, а не сброс онбординга
    if (ctx.user.onboarding === "done") return askNewKeyHere(ctx);
    await askKey(ctx);
  });

  bot.callbackQuery("key:cancel", async (ctx) => {
    await ctx.answerCallbackQuery();
    await updateUser(ctx.env.DB, ctx.user.telegramId, { awaitingKey: false });
    if (ctx.user.onboarding === "done") await ctx.reply(T.cancelled, { ...HTML, reply_markup: mainMenu() });
    else await ctx.reply(T.needSetup, { ...HTML, reply_markup: resumeKeyboard() });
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
      const kind = classifyKieError(e);
      await ctx.reply(T.errors[kind], HTML);
      if (needsNewKey(kind)) await askNewKeyHere(ctx);
      return;
    }
    if (credits >= LOW_BALANCE) await startFavorites(ctx);
    else await ctx.reply(T.topupStill(credits), { ...HTML, reply_markup: topupKeyboard() });
  });

  bot.callbackQuery(/^fav:t:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const model = byKey(ctx.match[1]);
    if (!model || isHidden(model)) return;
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

  // текст-ключ: ловим только пока ждём ключ; команды и кнопки меню пропускаем дальше
  bot.on("message:text", async (ctx, next) => {
    if (!ctx.user.awaitingKey) return next();
    const text = ctx.msg.text;
    if (text.startsWith("/") || MENU_TEXTS.has(text)) {
      // настроенный пользователь ушёл в меню или команду — ключ больше не ждём
      if (ctx.user.onboarding === "done") {
        await updateUser(ctx.env.DB, ctx.user.telegramId, { awaitingKey: false });
        ctx.user.awaitingKey = false;
      }
      return next();
    }
    await handleKey(ctx, text.trim());
  });
}
