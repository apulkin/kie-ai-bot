import { InputFile } from "grammy";
import { retryKeyboard, resultKeyboard } from "../bot/keyboards";
import type { JobDeps } from "../bot/context";
import { byKey, type MediaModel } from "../catalog/models";
import { claimTask, getTaskRow, setTaskStatus } from "../db/tasks";
import { getKieKey } from "../db/users";
import type { Env } from "../env";
import { classifyKieError, KieError } from "../kie/errors";
import { T } from "../texts";
import type { TaskRow } from "../types";

const HTML = { parse_mode: "HTML" as const };
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

export type DeliverResult = "delivered" | "failed" | "not_ready" | "skipped";

/** Забирает результат из Kie (по ключу пользователя) и отправляет его в чат. Безопасно вызывать повторно. */
export async function deliverTask(deps: JobDeps, env: Env, taskId: number): Promise<DeliverResult> {
  if (!(await claimTask(env.DB, taskId, deps.now()))) return "skipped";
  const task = await getTaskRow(env.DB, taskId);
  if (!task || !task.kieTaskId) {
    await setTaskStatus(env.DB, taskId, "failed", deps.now());
    return "skipped";
  }
  const apiKey = await getKieKey(env.DB, task.telegramId, env.ENCRYPTION_KEY);
  if (!apiKey) {
    await setTaskStatus(env.DB, taskId, "failed", deps.now());
    return "skipped";
  }

  const kie = deps.kie(apiKey);
  const model = byKey(task.modelKey) as MediaModel | undefined;
  let result;
  try {
    result = await kie.getTask(task.kieTaskId, model?.statusPath);
  } catch (e) {
    if (e instanceof KieError && classifyKieError(e) === "timeout") {
      return fail(deps, env, task, T.errors.timeout);
    }
    // проверка бесплатна: вернём в очередь, догонит расписание
    if (!(e instanceof KieError)) console.error("getTask failed:", e instanceof Error ? e.message : "unknown");
    await setTaskStatus(env.DB, taskId, "pending", deps.now());
    return "not_ready";
  }

  if (result.state === "fail") return fail(deps, env, task, T.failed(result.failMsg ?? ""));
  if (result.state !== "success") {
    await setTaskStatus(env.DB, taskId, "pending", deps.now());
    return "not_ready";
  }

  try {
    for (const [i, url] of result.resultUrls.entries()) {
      if (task.kind === "image") await sendImage(deps, task, url, i + 1);
      else await sendVideo(deps, task, url);
    }
    const left = await kie.getCredits();
    await deps.api.sendMessage(task.chatId, T.spent(result.creditsConsumed ?? 0, left), {
      ...HTML, reply_markup: resultKeyboard(taskId),
    });
  } catch (e) {
    // файл не дошёл до чата: вернём в очередь, чтобы расписание попробовало снова
    console.error("delivery failed:", e instanceof Error ? e.message : "unknown");
    await setTaskStatus(env.DB, taskId, "pending", deps.now());
    return "not_ready";
  }
  if (task.statusMessageId !== null) {
    await deps.api.deleteMessage(task.chatId, task.statusMessageId).catch(() => {});
  }
  await setTaskStatus(env.DB, taskId, "delivered", deps.now());
  return "delivered";
}

function extOf(url: string, fallback: string): string {
  try {
    const m = /\.([A-Za-z0-9]{2,5})$/.exec(new URL(url).pathname);
    return m ? m[1].toLowerCase() : fallback;
  } catch {
    return fallback;
  }
}

async function sendImage(deps: JobDeps, task: TaskRow, url: string, n: number): Promise<void> {
  // превью: Telegram отвергает фото > 10 МБ — тогда остаётся только оригинал
  await deps.api.sendPhoto(task.chatId, new InputFile(new URL(url))).catch(() => {});
  await deps.api.sendDocument(task.chatId, new InputFile(new URL(url), `result-${n}.${extOf(url, "png")}`));
}

async function sendVideo(deps: JobDeps, task: TaskRow, url: string): Promise<void> {
  let size: number | null = null;
  try {
    const head = await deps.fetchFn(url, { method: "HEAD" });
    const len = head.headers.get("content-length");
    if (len !== null && Number.isFinite(Number(len))) size = Number(len);
  } catch { /* размер неизвестен — пробуем отправить */ }
  if (size !== null && size > MAX_VIDEO_BYTES) {
    await deps.api.sendMessage(task.chatId, T.videoTooBig(url), HTML);
    return;
  }
  await deps.api.sendVideo(task.chatId, new InputFile(new URL(url)));
}

async function fail(deps: JobDeps, env: Env, task: TaskRow, text: string): Promise<"failed"> {
  await setTaskStatus(env.DB, task.id, "failed", deps.now());
  const opts = { ...HTML, reply_markup: retryKeyboard(task.id) };
  try {
    if (task.statusMessageId === null) throw new Error("no status message");
    await deps.api.editMessageText(task.chatId, task.statusMessageId, text, opts);
  } catch {
    await deps.api.sendMessage(task.chatId, text, opts).catch(() => {});
  }
  return "failed";
}
