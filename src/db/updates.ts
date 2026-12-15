export async function markUpdateProcessed(db: D1Database, updateId: number, now: number): Promise<boolean> {
  const r = await db
    .prepare("INSERT OR IGNORE INTO processed_updates (update_id, created_at) VALUES (?, ?)")
    .bind(updateId, now)
    .run();
  return r.meta.changes === 1;
}
