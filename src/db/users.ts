import { decryptSecret, encryptSecret } from "../crypto";
import type { UserRow } from "../types";

const DAY_MS = 86_400_000;

function toUser(r: Record<string, unknown>): UserRow {
  return {
    telegramId: r.telegram_id as number,
    chatId: r.chat_id as number,
    kieKeyEnc: (r.kie_key_enc as string | null) ?? null,
    onboarding: r.onboarding as UserRow["onboarding"],
    awaitingKey: r.awaiting_key === 1,
    favorites: JSON.parse(r.favorites as string),
    settings: JSON.parse(r.settings as string),
    chatModel: (r.chat_model as string | null) ?? null,
    flow: r.flow ? JSON.parse(r.flow as string) : null,
    flowRaw: (r.flow as string | null) ?? null,
    createdAt: r.created_at as number,
    lastSeenAt: r.last_seen_at as number,
  };
}

export async function getUser(db: D1Database, id: number): Promise<UserRow | null> {
  const r = await db.prepare("SELECT * FROM users WHERE telegram_id = ?").bind(id).first<Record<string, unknown>>();
  return r ? toUser(r) : null;
}

export async function touchUser(db: D1Database, id: number, chatId: number, now: number): Promise<UserRow> {
  await db.batch([
    db.prepare(
      "INSERT OR IGNORE INTO users (telegram_id, chat_id, onboarding, created_at, last_seen_at) VALUES (?, ?, 'new', ?, ?)",
    ).bind(id, chatId, now, now),
    db.prepare("UPDATE users SET last_seen_at = ? WHERE telegram_id = ? AND last_seen_at < ?").bind(now, id, now - DAY_MS),
  ]);
  return (await getUser(db, id))!;
}

export async function updateUser(
  db: D1Database,
  id: number,
  patch: Partial<Omit<UserRow, "telegramId" | "createdAt" | "flowRaw">>,
): Promise<void> {
  const cols: Record<string, string> = {
    chatId: "chat_id", kieKeyEnc: "kie_key_enc", onboarding: "onboarding", awaitingKey: "awaiting_key",
    favorites: "favorites", settings: "settings", chatModel: "chat_model", flow: "flow", lastSeenAt: "last_seen_at",
  };
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    const col = cols[k];
    if (!col) throw new Error(`updateUser: unknown field ${k}`);
    sets.push(`${col} = ?`);
    if (k === "awaitingKey") vals.push(v ? 1 : 0);
    else if (k === "favorites" || k === "settings") vals.push(JSON.stringify(v));
    else if (k === "flow") vals.push(v === null ? null : JSON.stringify(v));
    else vals.push(v);
  }
  if (!sets.length) return;
  await db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE telegram_id = ?`).bind(...vals, id).run();
}

/**
 * Снимает сценарий, только если в БД всё ещё та же строка, что была прочитана (raw).
 * true — снял именно этот вызов; два одновременных update не запустят одну генерацию дважды.
 */
export async function takeFlow(db: D1Database, id: number, raw: string | null): Promise<boolean> {
  if (raw === null) return false;
  const r = await db.prepare("UPDATE users SET flow = NULL WHERE telegram_id = ? AND flow = ?").bind(id, raw).run();
  return r.meta.changes === 1;
}

export async function setKieKey(db: D1Database, id: number, plainKey: string, encKeyB64: string): Promise<void> {
  const enc = await encryptSecret(plainKey, encKeyB64);
  await db.prepare("UPDATE users SET kie_key_enc = ? WHERE telegram_id = ?").bind(enc, id).run();
}

export async function getKieKey(db: D1Database, id: number, encKeyB64: string): Promise<string | null> {
  const enc = await db.prepare("SELECT kie_key_enc FROM users WHERE telegram_id = ?").bind(id).first<string>("kie_key_enc");
  return enc ? decryptSecret(enc, encKeyB64) : null;
}

export async function deleteUserData(db: D1Database, id: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM users WHERE telegram_id = ?").bind(id),
    db.prepare("DELETE FROM tasks WHERE telegram_id = ?").bind(id),
    db.prepare("DELETE FROM chat_messages WHERE telegram_id = ?").bind(id),
    db.prepare("DELETE FROM pending_photos WHERE telegram_id = ?").bind(id),
  ]);
}
