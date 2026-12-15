import type { InlineKeyboard } from "grammy";
import { retryKeyboard } from "../bot/keyboards";
import type { JobDeps } from "../bot/context";
import { deleteInactiveUsers, pruneOld, wipeAll } from "../db/maintenance";
import { listStaleTasks, listStuckCreating, moveTask } from "../db/tasks";
import type { Env } from "../env";
import { T } from "../texts";
import type { TaskRow } from "../types";
import { deliverTask } from "./deliver";

const NIGHTLY_CRON = "0 3 * * *";
const DAY_MS = 86_400_000;
const GIVE_UP_MS = 60 * 60 * 1000;
const STALE_DELIVERY_LIMIT = 4;     // Workers Free: ≤ 50 subrequests на запуск, одна доставка ≈ 6–8 fetch
const STUCK_CREATING_LIMIT = 5;     // каждая — одна правка/отправка сообщения
const STALE_AGE_MS = 180_000;
const STUCK_CREATING_AGE_MS = 600_000;

/** Расписание: досылка зависших задач, закрытие безнадёжных, ночная очистка; в режиме «закрыт» — только wipeAll. */
export async function sweep(deps: JobDeps, env: Env, cron: string, now: number): Promise<void> {
  if (env.CLOSED === "true") {
    await wipeAll(env.DB);
    return;
  }

  for (const task of await listStuckCreating(env.DB, now, STUCK_CREATING_AGE_MS, STUCK_CREATING_LIMIT)) {
    await guarded("stuck task", async () => {
      if (await moveTask(env.DB, task.id, "creating", "failed", now)) {
        await tellUser(deps, task, T.errors.other, retryKeyboard(task.id));
      }
    });
  }
  for (const task of await listStaleTasks(env.DB, now, STALE_AGE_MS, STALE_DELIVERY_LIMIT)) {
    await guarded("stale task", async () => {
      const result = await deliverTask(deps, env, task.id);
      // час без результата: перестаём опрашивать, но поздний результат по уведомлению ещё доставим.
      // Кнопки повтора нет: Kie может закончить и списать за эту задачу.
      if (result === "not_ready" && now - task.createdAt > GIVE_UP_MS
        && await moveTask(env.DB, task.id, "pending", "expired", now)) {
        await tellUser(deps, task, T.resultLate);
      }
    });
  }

  if (cron === NIGHTLY_CRON) {
    await guarded("nightly cleanup", async () => {
      await deleteInactiveUsers(env.DB, now - Number(env.INACTIVE_DAYS) * DAY_MS);
      await pruneOld(env.DB, now);
    });
  }
}

/** Сбой одной задачи не останавливает обход; в лог — только тип сбоя, без ключей и текста запросов. */
async function guarded(what: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    console.error(`sweep ${what} failed:`, e instanceof Error ? e.message : "unknown");
  }
}

/** Правит «Генерирую…» (или шлёт новое сообщение, если правка не удалась). */
async function tellUser(deps: JobDeps, task: TaskRow, text: string, keyboard?: InlineKeyboard): Promise<void> {
  const opts = { parse_mode: "HTML" as const, ...(keyboard ? { reply_markup: keyboard } : {}) };
  try {
    if (task.statusMessageId === null) throw new Error("no status message");
    await deps.api.editMessageText(task.chatId, task.statusMessageId, text, opts);
  } catch {
    await deps.api.sendMessage(task.chatId, text, opts).catch(() => {});
  }
}
