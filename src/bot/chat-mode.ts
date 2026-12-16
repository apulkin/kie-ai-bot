import type { Bot } from "grammy";
import type { ChatModel } from "../catalog/models";
import { byKey, isHidden, modelsOf } from "../catalog/models";
import { clearHistory } from "../db/chat";
import { clearPendingPhotos, getPendingPhotos } from "../db/photos";
import { updateUser } from "../db/users";
import { currentChatModel, runChatJob, type ChatJob } from "../jobs/chat-job";
import { MENU, T } from "../texts";
import type { PhotoRef } from "../types";
import type { MyContext } from "./context";
import { chatModelsKeyboard } from "./keyboards";
import { requireReady } from "./onboarding";

export { CHAT_SYSTEM_PROMPT, runChatJob, type ChatJob } from "../jobs/chat-job";

const HTML = { parse_mode: "HTML" as const };
const MENU_TEXTS = new Set<string>(Object.values(MENU));

/** «💭 Думаю…» + задача в очередь; если очередь отказала — обработка через waitUntil. */
export async function sendToChat(ctx: MyContext, text: string, photo?: PhotoRef): Promise<void> {
  const thinking = await ctx.reply(T.thinking);
  const job: ChatJob = {
    type: "chat", telegramId: ctx.user.telegramId, chatId: ctx.chat!.id, text,
    ...(photo ? { photo: { fileId: photo.fileId, ext: photo.ext } } : {}),
    thinkingMessageId: thinking.message_id,
  };
  try {
    await ctx.deps.enqueueChat(job);
  } catch (e) {
    console.error("enqueue failed:", e instanceof Error ? e.message : "unknown");
    ctx.deps.waitUntil(runChatJob({ ...ctx.deps, api: ctx.api }, ctx.env, job).catch((err) => {
      console.error("chat job failed:", err instanceof Error ? err.message : "unknown");
    }));
  }
}

/** Фото-вопрос ушёл в чат: сбрасываем flow и накопленные фото. */
export async function askAboutPhoto(ctx: MyContext, text: string, photo: PhotoRef): Promise<void> {
  await updateUser(ctx.env.DB, ctx.user.telegramId, { flow: null });
  ctx.user.flow = null;
  await clearPendingPhotos(ctx.env.DB, ctx.user.telegramId);
  await sendToChat(ctx, text, photo);
}

async function newDialog(ctx: MyContext): Promise<void> {
  await clearHistory(ctx.env.DB, ctx.user.telegramId);
  await ctx.reply(T.newDialog, HTML);
}

export function registerChat(bot: Bot<MyContext>): void {
  bot.hears(MENU.chat, async (ctx) => {
    if (!(await requireReady(ctx))) return;
    await updateUser(ctx.env.DB, ctx.user.telegramId, { flow: null });
    const text = modelsOfFavorites(ctx.user.favorites);
    await ctx.reply(T.chatMode(currentChatModel(ctx.user).title), { ...HTML, reply_markup: chatModelsKeyboard(text) });
  });

  bot.command("new", newDialog);
  bot.callbackQuery("chat:new", async (ctx) => {
    await ctx.answerCallbackQuery();
    await newDialog(ctx);
  });

  bot.callbackQuery(/^chat:m:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const model = byKey(ctx.match[1]);
    if (model?.category !== "text" || isHidden(model)) return;
    await updateUser(ctx.env.DB, ctx.user.telegramId, { chatModel: model.key });
    await ctx.reply(T.chatModelSet(model.title), HTML);
  });

  bot.on("message:text", async (ctx) => {
    const text = ctx.msg.text;
    if (text.startsWith("/") || MENU_TEXTS.has(text) || ctx.user.awaitingKey) return;
    if (!(await requireReady(ctx))) return;
    if (ctx.user.flow?.step === "await_question") {
      const photo = (await getPendingPhotos(ctx.env.DB, ctx.user.telegramId))[0];
      if (photo) return askAboutPhoto(ctx, text, photo);
    } else if (ctx.user.flow) {
      return;   // await_prompt обрабатывает генерация; остальное она уже сбросила
    }
    await updateUser(ctx.env.DB, ctx.user.telegramId, { flow: null });
    await sendToChat(ctx, text);
  });
}

function modelsOfFavorites(favorites: string[]): ChatModel[] {
  const all = modelsOf("text") as ChatModel[];
  const fav = all.filter((m) => favorites.includes(m.key));
  return fav.length ? fav : all;
}
