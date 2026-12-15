import type { Bot } from "grammy";
import { InlineKeyboard } from "grammy";
import { deleteUserData, getKieKey, getUser, updateUser } from "../db/users";
import { classifyKieError } from "../kie/errors";
import { KIE_TOPUP_URL, MENU, T } from "../texts";
import type { MyContext } from "./context";
import { defaultAspectKeyboard, deleteConfirmKeyboard, settingsKeyboard } from "./keyboards";
import { requireReady, showFavorites } from "./onboarding";

const HTML = { parse_mode: "HTML" as const };

async function showBalance(ctx: MyContext): Promise<void> {
  if (!(await requireReady(ctx))) return;
  const apiKey = await getKieKey(ctx.env.DB, ctx.user.telegramId, ctx.env.ENCRYPTION_KEY);
  if (!apiKey) {
    await ctx.reply(T.needSetup, HTML);
    return;
  }
  try {
    const credits = await ctx.deps.kie(apiKey).getCredits();
    await ctx.reply(T.balance(credits), { ...HTML, reply_markup: new InlineKeyboard().url(T.btn.topupLink, KIE_TOPUP_URL) });
  } catch (e) {
    await ctx.reply(T.errors[classifyKieError(e)], HTML);
  }
}

async function askKey(ctx: MyContext): Promise<void> {
  await updateUser(ctx.env.DB, ctx.user.telegramId, { awaitingKey: true });
  await ctx.reply(T.keyInstructions, { ...HTML, link_preview_options: { is_disabled: true } });
}

async function askDelete(ctx: MyContext): Promise<void> {
  await ctx.reply(T.deleteConfirm, { ...HTML, reply_markup: deleteConfirmKeyboard() });
}

export function registerSettings(bot: Bot<MyContext>): void {
  bot.hears(MENU.balance, showBalance);
  bot.command("balance", showBalance);

  bot.hears(MENU.settings, async (ctx) => {
    await ctx.reply(T.settings, { ...HTML, reply_markup: settingsKeyboard() });
  });

  bot.command("key", askKey);
  bot.callbackQuery("set:key", async (ctx) => {
    await ctx.answerCallbackQuery();
    await askKey(ctx);
  });

  bot.command("models", (ctx) => showFavorites(ctx, "image"));
  bot.callbackQuery("set:fav", async (ctx) => {
    await ctx.answerCallbackQuery();
    await showFavorites(ctx, "image");
  });

  bot.callbackQuery("set:ar", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.reply(T.chooseDefaultAspect, { ...HTML, reply_markup: defaultAspectKeyboard() });
  });
  bot.callbackQuery(/^set:ar:(\d+:\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const ratio = ctx.match[1];
    const user = (await getUser(ctx.env.DB, ctx.user.telegramId)) ?? ctx.user;
    await updateUser(ctx.env.DB, user.telegramId, { settings: { ...user.settings, defaultAspect: ratio } });
    await ctx.reply(T.defaultAspectSet(ratio), HTML);
  });

  bot.command("delete", askDelete);
  bot.callbackQuery("set:del", async (ctx) => {
    await ctx.answerCallbackQuery();
    await askDelete(ctx);
  });
  bot.callbackQuery("del:yes", async (ctx) => {
    await ctx.answerCallbackQuery();
    await deleteUserData(ctx.env.DB, ctx.user.telegramId);
    await ctx.reply(T.deleted, { ...HTML, reply_markup: { remove_keyboard: true } });
  });
  bot.callbackQuery("del:no", async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.reply(T.cancelled, HTML);
  });

  bot.command("privacy", (ctx) => ctx.reply(T.privacy(Number(ctx.env.INACTIVE_DAYS)), { ...HTML, link_preview_options: { is_disabled: true } }));
  bot.command("about", (ctx) => ctx.reply(T.about(ctx.env.GITHUB_URL), { ...HTML, link_preview_options: { is_disabled: true } }));
  bot.command("help", (ctx) => ctx.reply(T.help, HTML));
}
