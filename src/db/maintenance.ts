const DAY_MS = 86_400_000;

export async function deleteInactiveUsers(db: D1Database, cutoff: number): Promise<number> {
  const ids = "SELECT telegram_id FROM users WHERE last_seen_at < ?";
  const res = await db.batch([
    db.prepare(`DELETE FROM tasks WHERE telegram_id IN (${ids})`).bind(cutoff),
    db.prepare(`DELETE FROM chat_messages WHERE telegram_id IN (${ids})`).bind(cutoff),
    db.prepare(`DELETE FROM pending_photos WHERE telegram_id IN (${ids})`).bind(cutoff),
    db.prepare("DELETE FROM users WHERE last_seen_at < ?").bind(cutoff),
  ]);
  return res[3]!.meta.changes;
}

export async function wipeAll(db: D1Database): Promise<void> {
  await db.batch(
    ["users", "tasks", "chat_messages", "pending_photos", "media_groups", "processed_updates"].map((t) =>
      db.prepare(`DELETE FROM ${t}`),
    ),
  );
}

export async function pruneOld(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM processed_updates WHERE created_at < ?").bind(now - 2 * DAY_MS),
    db.prepare("DELETE FROM media_groups WHERE created_at < ?").bind(now - 2 * DAY_MS),
    db.prepare("DELETE FROM pending_photos WHERE created_at < ?").bind(now - DAY_MS),
    db.prepare("DELETE FROM tasks WHERE status IN ('delivered', 'failed', 'expired') AND updated_at < ?").bind(now - 30 * DAY_MS),
  ]);
}
