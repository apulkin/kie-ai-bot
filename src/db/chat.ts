export async function addChatMessage(
  db: D1Database, id: number, role: "user" | "assistant", content: string, now: number,
): Promise<void> {
  await db
    .prepare("INSERT INTO chat_messages (telegram_id, role, content, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, role, content, now)
    .run();
}

export async function getHistory(
  db: D1Database, id: number, limit = 20,
): Promise<{ role: "user" | "assistant"; content: string }[]> {
  const r = await db
    .prepare("SELECT role, content FROM chat_messages WHERE telegram_id = ? ORDER BY id DESC LIMIT ?")
    .bind(id, limit)
    .all<{ role: "user" | "assistant"; content: string }>();
  return r.results.reverse();
}

export async function pruneHistory(db: D1Database, id: number, keep = 20): Promise<void> {
  await db
    .prepare(
      "DELETE FROM chat_messages WHERE telegram_id = ?1 AND id NOT IN (SELECT id FROM chat_messages WHERE telegram_id = ?1 ORDER BY id DESC LIMIT ?2)",
    )
    .bind(id, keep)
    .run();
}

export async function clearHistory(db: D1Database, id: number): Promise<void> {
  await db.prepare("DELETE FROM chat_messages WHERE telegram_id = ?").bind(id).run();
}
