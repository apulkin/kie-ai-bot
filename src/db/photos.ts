import type { PhotoRef } from "../types";

export async function addPendingPhoto(
  db: D1Database,
  p: { telegramId: number; fileId: string; ext: PhotoRef["ext"]; mediaGroupId: string | null; caption: string | null; now: number },
): Promise<{ firstInGroup: boolean }> {
  const insert = db
    .prepare("INSERT INTO pending_photos (telegram_id, file_id, ext, media_group_id, caption, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(p.telegramId, p.fileId, p.ext, p.mediaGroupId, p.caption, p.now);
  if (p.mediaGroupId) {
    const res = await db.batch([
      db
        .prepare("DELETE FROM pending_photos WHERE telegram_id = ? AND (media_group_id IS NULL OR media_group_id != ?)")
        .bind(p.telegramId, p.mediaGroupId),
      insert,
      db.prepare("INSERT OR IGNORE INTO media_groups (media_group_id, created_at) VALUES (?, ?)").bind(p.mediaGroupId, p.now),
    ]);
    return { firstInGroup: res[2]!.meta.changes === 1 };
  }
  await db.batch([db.prepare("DELETE FROM pending_photos WHERE telegram_id = ?").bind(p.telegramId), insert]);
  return { firstInGroup: true };
}

export async function getPendingPhotos(db: D1Database, id: number): Promise<(PhotoRef & { caption: string | null })[]> {
  const r = await db
    .prepare("SELECT file_id, ext, caption FROM pending_photos WHERE telegram_id = ? ORDER BY id")
    .bind(id)
    .all<{ file_id: string; ext: PhotoRef["ext"]; caption: string | null }>();
  return r.results.map((x) => ({ fileId: x.file_id, ext: x.ext, caption: x.caption }));
}

export async function clearPendingPhotos(db: D1Database, id: number): Promise<void> {
  await db.prepare("DELETE FROM pending_photos WHERE telegram_id = ?").bind(id).run();
}

export async function setPendingPhotos(db: D1Database, id: number, photos: PhotoRef[], now: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM pending_photos WHERE telegram_id = ?").bind(id),
    ...photos.map((ph) =>
      db
        .prepare("INSERT INTO pending_photos (telegram_id, file_id, ext, media_group_id, caption, created_at) VALUES (?, ?, ?, NULL, NULL, ?)")
        .bind(id, ph.fileId, ph.ext, now),
    ),
  ]);
}
