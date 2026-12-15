import type { GenParams, Kind, TaskRow, TaskStatus } from "../types";

function toTask(r: Record<string, unknown>): TaskRow {
  return {
    id: r.id as number,
    telegramId: r.telegram_id as number,
    chatId: r.chat_id as number,
    kind: r.kind as Kind,
    modelKey: r.model_key as string,
    params: JSON.parse(r.params as string),
    callbackToken: r.callback_token as string,
    kieTaskId: (r.kie_task_id as string | null) ?? null,
    status: r.status as TaskStatus,
    statusMessageId: (r.status_message_id as number | null) ?? null,
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number,
  };
}

export async function insertTask(
  db: D1Database,
  t: { telegramId: number; chatId: number; kind: Kind; modelKey: string; params: GenParams; callbackToken: string; now: number },
): Promise<number> {
  const r = await db
    .prepare(
      "INSERT INTO tasks (telegram_id, chat_id, kind, model_key, params, callback_token, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'creating', ?, ?)",
    )
    .bind(t.telegramId, t.chatId, t.kind, t.modelKey, JSON.stringify(t.params), t.callbackToken, t.now, t.now)
    .run();
  return r.meta.last_row_id;
}

export async function setTaskCreated(
  db: D1Database, id: number, kieTaskId: string, statusMessageId: number | null, now: number,
): Promise<void> {
  await db
    .prepare("UPDATE tasks SET kie_task_id = ?, status_message_id = ?, status = 'pending', updated_at = ? WHERE id = ?")
    .bind(kieTaskId, statusMessageId, now, id)
    .run();
}

export async function setTaskStatus(db: D1Database, id: number, status: TaskStatus, now: number): Promise<void> {
  await db.prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?").bind(status, now, id).run();
}

export async function setStatusMessage(db: D1Database, id: number, messageId: number): Promise<void> {
  await db.prepare("UPDATE tasks SET status_message_id = ? WHERE id = ?").bind(messageId, id).run();
}

export async function getTaskRow(db: D1Database, id: number): Promise<TaskRow | null> {
  const r = await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<Record<string, unknown>>();
  return r ? toTask(r) : null;
}

export async function getTaskByToken(db: D1Database, token: string): Promise<TaskRow | null> {
  const r = await db.prepare("SELECT * FROM tasks WHERE callback_token = ?").bind(token).first<Record<string, unknown>>();
  return r ? toTask(r) : null;
}

/** Доставка, которая не обновлялась дольше этого, считается оборвавшейся. */
export const STALE_DELIVERING_MS = 600_000;

/** Откуда взята задача на доставку: из ожидания, после отказа ждать, или перехвачена зависшая доставка. */
export type ClaimedFrom = "pending" | "expired" | "delivering";

/**
 * Атомарно забирает задачу на доставку (→ delivering). Возвращает прежний статус;
 * "delivering" — перехват зависшей доставки. null — задачу уже взял кто-то другой.
 */
export async function claimTask(
  db: D1Database, id: number, now: number, staleMs = STALE_DELIVERING_MS,
): Promise<ClaimedFrom | null> {
  // batch в D1 — одна транзакция: прочитанный статус — именно тот, что заменило обновление
  const [before, upd] = await db.batch([
    db.prepare("SELECT status FROM tasks WHERE id = ?").bind(id),
    db.prepare(
      "UPDATE tasks SET status = 'delivering', updated_at = ? WHERE id = ? AND (status IN ('pending', 'expired') OR (status = 'delivering' AND updated_at < ?))",
    ).bind(now, id, now - staleMs),
  ]);
  if (upd!.meta.changes !== 1) return null;
  return (before!.results[0] as { status: ClaimedFrom }).status;
}

/** Меняет статус, только если задача всё ещё в from. true — сменил именно этот вызов. */
export async function moveTask(db: D1Database, id: number, from: TaskStatus, to: TaskStatus, now: number): Promise<boolean> {
  const r = await db
    .prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND status = ?")
    .bind(to, now, id, from)
    .run();
  return r.meta.changes === 1;
}

export async function listStaleTasks(db: D1Database, now: number, olderThanMs = 180_000, limit = 20): Promise<TaskRow[]> {
  const r = await db
    .prepare(
      "SELECT * FROM tasks WHERE (status = 'pending' AND updated_at < ?) OR (status = 'delivering' AND updated_at < ?) ORDER BY updated_at LIMIT ?",
    )
    .bind(now - olderThanMs, now - STALE_DELIVERING_MS, limit)
    .all<Record<string, unknown>>();
  return r.results.map(toTask);
}

/** Задачи, застрявшие в `creating` (сбой между insertTask и createTask или потерянная запись setTaskCreated). */
export async function listStuckCreating(db: D1Database, now: number, olderThanMs = 600_000, limit = 20): Promise<TaskRow[]> {
  const r = await db
    .prepare("SELECT * FROM tasks WHERE status = 'creating' AND updated_at < ? ORDER BY updated_at LIMIT ?")
    .bind(now - olderThanMs, limit)
    .all<Record<string, unknown>>();
  return r.results.map(toTask);
}
