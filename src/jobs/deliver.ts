import { InputFile } from "grammy";
import { retryKeyboard, resultKeyboard } from "../bot/keyboards";
import type { JobDeps } from "../bot/context";
import { byKey, type MediaModel } from "../catalog/models";
import { claimTask, getTaskRow, moveTask } from "../db/tasks";
import { getKieKey } from "../db/users";
import type { Env } from "../env";
import { classifyKieError, KieError } from "../kie/errors";
import { T } from "../texts";
import type { TaskRow, TaskStatus } from "../types";

const HTML = { parse_mode: "HTML" as const };
const RETRY_WINDOW_MS = 60 * 60 * 1000;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;       // больше — Telegram не примет, только ссылка
const MAX_URL_VIDEO_BYTES = 20 * 1024 * 1024;   // до стольких Telegram сам скачивает видео по ссылке

export type DeliverResult = "delivered" | "failed" | "not_ready" | "skipped";

/**
 * Забирает результат из Kie (по ключу пользователя) и отправляет его в чат. Безопасно вызывать повторно.
 * Все переходы после захвата — только из delivering: если задачу тем временем забрал другой
 * обработчик, этот ничего не перезаписывает и в чат не пишет ("skipped").
 */
export async function deliverTask(deps: JobDeps, env: Env, taskId: number): Promise<DeliverResult> {
  const from = await claimTask(env.DB, taskId, deps.now());
  if (!from) return "skipped";
  const to = (status: TaskStatus) => moveTask(env.DB, taskId, "delivering", status, deps.now());
  // ещё не готово — возвращаем туда, откуда взяли: expired остаётся expired (расписание его не опрашивает)
  const requeue = async (): Promise<DeliverResult> => ((await to(from === "expired" ? "expired" : "pending")) ? "not_ready" : "skipped");

  const task = await getTaskRow(env.DB, taskId);
  if (!task || !task.kieTaskId) {
    await to("failed");
    return "skipped";
  }
  const apiKey = await getKieKey(env.DB, task.telegramId, env.ENCRYPTION_KEY);
  if (!apiKey) {
    await to("failed");
    return "skipped";
  }

  const kie = deps.kie(apiKey);
  const model = byKey(task.modelKey) as MediaModel | undefined;
  let result;
  try {
    result = await kie.getTask(task.kieTaskId, model?.statusPath);
  } catch (e) {
    // в лог — только код Kie и модель
    if (e instanceof KieError) console.error(`getTask failed: kie code ${e.code}, model ${task.modelKey}`);
    else console.error("getTask failed:", e instanceof Error ? e.message : "unknown");
    if (classifyKieError(e) === "timeout") return fail(deps, env, task, T.errors.timeout);
    // проверка бесплатна: вернём в очередь, догонит расписание
    return requeue();
  }

  if (result.state === "fail") return fail(deps, env, task, T.failed(result.failMsg ?? ""));
  if (result.state !== "success") return requeue();
  if (result.resultUrls.length === 0) {
    // Kie списал и сказал «готово», но файлов нет (скорее всего, другой формат ответа) — не молчим
    console.error(`kie result without files: model ${task.modelKey}, state ${result.state}`);
    return fail(deps, env, task, T.noResultFile, false);
  }
  // прошлая доставка оборвалась (лимит CPU/времени): файлы могли уже уйти, и повтор снова может оборваться —
  // закрываем задачу одной ссылкой-сводкой, без повторной пересылки
  if (from === "delivering") {
    const spent = typeof result.creditsConsumed === "number" ? `\n\n${T.spentOnly(result.creditsConsumed)}` : "";
    const ok = await deps.api
      .sendMessage(task.chatId, T.resultLinks(result.resultUrls) + spent, { ...HTML, reply_markup: resultKeyboard(taskId) })
      .then(() => true, () => false);
    await to(ok ? "delivered" : "failed");
    return ok ? "delivered" : "failed";
  }

  let sent = 0;
  const unsent: string[] = [];
  for (const [i, url] of result.resultUrls.entries()) {
    if (task.kind === "image") {
      const r = await sendImage(deps, task, url, i + 1);
      if (r.preview || r.original) sent++;
      if (!r.original) unsent.push(url);   // без оригинала — ссылка на него, даже если превью ушло
    } else if (await sendVideo(deps, task, url)) sent++;
    else unsent.push(url);
  }
  if (sent === 0) {
    // ничего не ушло в чат: вернём в очередь, расписание попробует снова
    if (deps.now() - task.createdAt < RETRY_WINDOW_MS) return requeue();
    if (!(await to("failed"))) return "skipped";
    if (unsent.length) await deps.api.sendMessage(task.chatId, T.resultLinks(unsent), HTML).catch(() => {});
    return "failed";
  }
  // что-то уже отправлено: дальше только «доставлено», остальное — ссылками
  if (unsent.length) await deps.api.sendMessage(task.chatId, T.resultLinks(unsent), HTML).catch(() => {});
  const spent = result.creditsConsumed ?? 0;
  const left = await kie.getCredits().catch(() => null);
  await deps.api.sendMessage(task.chatId, left === null ? T.spentOnly(spent) : T.spent(spent, left), {
    ...HTML, reply_markup: resultKeyboard(taskId),
  }).catch((e) => console.error("spent message failed:", e instanceof Error ? e.message : "unknown"));
  if (task.statusMessageId !== null) {
    await deps.api.deleteMessage(task.chatId, task.statusMessageId).catch(() => {});
  }
  await to("delivered");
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

/** Что ушло в чат: превью (сжатое фото) и оригинал (файл). */
async function sendImage(deps: JobDeps, task: TaskRow, url: string, n: number): Promise<{ preview: boolean; original: boolean }> {
  // превью: Telegram отвергает фото > 10 МБ — тогда остаётся только оригинал
  const preview = await deps.api.sendPhoto(task.chatId, new InputFile(new URL(url))).then(() => true, () => false);
  const original = await deps.api
    .sendDocument(task.chatId, new InputFile(new URL(url), `result-${n}.${extOf(url, "png")}`))
    .then(() => true, () => false);
  return { preview, original };
}

/** true — видео или сообщение со ссылкой доставлено. */
async function sendVideo(deps: JobDeps, task: TaskRow, url: string): Promise<boolean> {
  let size: number | null = null;
  try {
    const head = await deps.fetchFn(url, { method: "HEAD" });
    const len = head.headers.get("content-length");
    if (len !== null && Number.isFinite(Number(len))) size = Number(len);
  } catch { /* размер неизвестен — пробуем отправить */ }
  const link = () => deps.api.sendMessage(task.chatId, T.videoTooBig(url), HTML).then(() => true, () => false);
  if (size !== null && size > MAX_VIDEO_BYTES) return link();
  // до 20 МБ (или размер неизвестен) Telegram скачивает видео сам — байты не идут через Worker (лимит CPU);
  // 20–50 МБ — только загрузкой файла
  const video = size === null || size <= MAX_URL_VIDEO_BYTES ? url : new InputFile(new URL(url));
  const ok = await deps.api.sendVideo(task.chatId, video).then(() => true, () => false);
  return ok || link();
}

/** retry — кнопка «Попробовать снова» (новое списание); не нужна, если Kie уже списал за результат. */
async function fail(deps: JobDeps, env: Env, task: TaskRow, text: string, retry = true): Promise<"failed" | "skipped"> {
  if (!(await moveTask(env.DB, task.id, "delivering", "failed", deps.now()))) return "skipped";
  const opts = retry ? { ...HTML, reply_markup: retryKeyboard(task.id) } : HTML;
  try {
    if (task.statusMessageId === null) throw new Error("no status message");
    await deps.api.editMessageText(task.chatId, task.statusMessageId, text, opts);
  } catch {
    await deps.api.sendMessage(task.chatId, text, opts).catch(() => {});
  }
  return "failed";
}
