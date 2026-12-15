import type { JobDeps } from "../bot/context";
import { askNewKey, needsNewKey } from "../bot/onboarding";
import { byKey, modelsOf, type ChatModel } from "../catalog/models";
import { addChatMessage, getHistory, pruneHistory } from "../db/chat";
import { getKieKey, getUser } from "../db/users";
import type { Env } from "../env";
import { formatCredits, splitMessage } from "../format";
import type { ChatMsg } from "../kie/client";
import { classifyKieError, KieError } from "../kie/errors";
import { T } from "../texts";
import type { PhotoRef, UserRow } from "../types";

const HTML = { parse_mode: "HTML" as const };

export interface ChatJob {
  type: "chat"; telegramId: number; chatId: number; text: string; photo?: PhotoRef; thinkingMessageId: number;
}

export const CHAT_SYSTEM_PROMPT = "Отвечай на языке пользователя. Пиши простым текстом без Markdown-таблиц.";

const textModels = (): ChatModel[] => modelsOf("text") as ChatModel[];
const asChat = (key: string | null | undefined): ChatModel | undefined => {
  const m = key ? byKey(key) : undefined;
  return m?.category === "text" ? m : undefined;
};

/** Текущая текстовая модель: выбранная → первая избранная → sonnet. */
export function currentChatModel(user: Pick<UserRow, "chatModel" | "favorites">): ChatModel {
  return asChat(user.chatModel)
    ?? textModels().find((m) => user.favorites.includes(m.key))
    ?? asChat("sonnet")!;
}

/** Для вопроса по фото: текущая модель с vision → первая vision из избранных → gemini4. */
export function modelForPhoto(user: Pick<UserRow, "chatModel" | "favorites">): ChatModel {
  const current = currentChatModel(user);
  if (current.vision) return current;
  return textModels().find((m) => m.vision && user.favorites.includes(m.key)) ?? asChat("gemini4")!;
}

async function failWith(deps: JobDeps, job: ChatJob, text: string): Promise<void> {
  try {
    await deps.api.editMessageText(job.chatId, job.thinkingMessageId, text, HTML);
  } catch {
    await deps.api.sendMessage(job.chatId, text, HTML).catch(() => {});
  }
}

/** Один платный вызов текстовой модели без повторов; ответ уходит простым текстом. */
export async function runChatJob(deps: JobDeps, env: Env, job: ChatJob): Promise<void> {
  const user = await getUser(env.DB, job.telegramId);
  const apiKey = user ? await getKieKey(env.DB, job.telegramId, env.ENCRYPTION_KEY) : null;
  if (!user || !apiKey) {
    await failWith(deps, job, T.errors.bad_key);
    if (user) await askNewKey(env.DB, deps.api, job.telegramId, job.chatId);
    return;
  }

  let reply: { text: string; credits?: number };
  const model = job.photo ? modelForPhoto(user) : currentChatModel(user);
  try {
    const kie = deps.kie(apiKey);
    const history: ChatMsg[] = await getHistory(env.DB, job.telegramId, 20);
    let content: ChatMsg["content"] = job.text;
    if (job.photo) {
      const file = await deps.api.getFile(job.photo.fileId);
      const res = await deps.fetchFn(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${file.file_path}`);
      if (!res.ok) throw new Error(`telegram file download failed: ${res.status}`);
      const url = await kie.uploadFile(await res.blob(), `photo.${job.photo.ext}`);
      content = [{ type: "text", text: job.text }, { type: "image", url }];
    }
    reply = await kie.chat(model, [...history, { role: "user", content }], CHAT_SYSTEM_PROMPT);
  } catch (e) {
    // в лог — только код Kie и модель: без ключа, вопроса и ссылок на файлы
    if (e instanceof KieError) console.error(`chat failed: kie code ${e.code}, model ${model.key}`);
    else console.error("chat failed:", e instanceof Error ? e.message : "unknown");
    const kind = classifyKieError(e);
    await failWith(deps, job, T.kieError(kind, e instanceof KieError ? e.message : undefined));
    // иначе присланный новый ключ ушёл бы в чат как вопрос
    if (needsNewKey(kind)) await askNewKey(env.DB, deps.api, job.telegramId, job.chatId);
    return;
  }

  if (!reply.text.trim()) return failWith(deps, job, T.errors.other);

  // ответ оплачен: сначала доставляем его, потом убираем «Думаю…», историю пишем последней
  const suffix = typeof reply.credits === "number" ? `\n\n— списано ${formatCredits(reply.credits)} кр.` : "";
  let thinkingReplaced = false;
  for (const [i, chunk] of splitMessage(reply.text + suffix).entries()) {
    try {
      await deps.api.sendMessage(job.chatId, chunk);
    } catch (e) {
      // первая часть не ушла — кладём её на место «Думаю…»
      if (i === 0) {
        thinkingReplaced = await deps.api.editMessageText(job.chatId, job.thinkingMessageId, chunk).then(() => true, () => false);
      }
      if (!thinkingReplaced || i > 0) console.error("chat reply send failed:", e instanceof Error ? e.message : "unknown");
    }
  }
  if (!thinkingReplaced) await deps.api.deleteMessage(job.chatId, job.thinkingMessageId).catch(() => {});

  try {
    const now = deps.now();
    await addChatMessage(env.DB, job.telegramId, "user", job.photo ? `[фото] ${job.text}` : job.text, now);
    await addChatMessage(env.DB, job.telegramId, "assistant", reply.text, now);
    await pruneHistory(env.DB, job.telegramId, 20);
  } catch (e) {
    console.error("chat history write failed:", e instanceof Error ? e.message : "unknown");
  }
}
