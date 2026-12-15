import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { addChatMessage, clearHistory, getHistory, pruneHistory } from "../src/db/chat";
import { deleteInactiveUsers, pruneOld, wipeAll } from "../src/db/maintenance";
import { addPendingPhoto, clearPendingPhotos, getPendingPhotos, setPendingPhotos } from "../src/db/photos";
import {
  claimTask, getTaskByToken, getTaskRow, insertTask, listStaleTasks, moveTask, setStatusMessage, setTaskCreated, setTaskStatus,
} from "../src/db/tasks";
import { markUpdateProcessed } from "../src/db/updates";
import { deleteUserData, getKieKey, getUser, setKieKey, takeFlow, touchUser, updateUser } from "../src/db/users";
import { P, TEST_KEY } from "./fixtures";

const TABLES = ["users", "tasks", "chat_messages", "pending_photos", "media_groups", "processed_updates"];
const count = async (t: string) => (await env.DB.prepare(`SELECT COUNT(*) AS c FROM ${t}`).first<number>("c"))!;
const newTask = (token = "t1", telegramId = 1, now = 0) =>
  insertTask(env.DB, { telegramId, chatId: telegramId, kind: "image", modelKey: "nbpro", params: P, callbackToken: token, now });

beforeEach(async () => {
  for (const t of TABLES) await env.DB.prepare(`DELETE FROM ${t}`).run();
});

describe("users", () => {
  it("touchUser создаёт нового пользователя", async () => {
    const u = await touchUser(env.DB, 1, 1, 1000);
    expect(u).toMatchObject({ telegramId: 1, onboarding: "new", favorites: [], flow: null, awaitingKey: false });
  });
  it("touchUser обновляет last_seen_at только если старше 24 ч", async () => {
    await touchUser(env.DB, 1, 1, 1000);
    expect((await touchUser(env.DB, 1, 1, 1000 + 3_600_000)).lastSeenAt).toBe(1000);
    expect((await touchUser(env.DB, 1, 1, 1000 + 86_400_001)).lastSeenAt).toBe(1000 + 86_400_001);
  });
  it("ключ хранится зашифрованным", async () => {
    await touchUser(env.DB, 1, 1, 0);
    expect(await getKieKey(env.DB, 1, TEST_KEY)).toBeNull();
    await setKieKey(env.DB, 1, "kie-plain-key-0001", TEST_KEY);
    const raw = await env.DB.prepare("SELECT kie_key_enc FROM users").first<string>("kie_key_enc");
    expect(raw).not.toContain("kie-plain");
    expect(await getKieKey(env.DB, 1, TEST_KEY)).toBe("kie-plain-key-0001");
  });
  it("updateUser сохраняет flow и favorites как JSON", async () => {
    await touchUser(env.DB, 1, 1, 0);
    await updateUser(env.DB, 1, { flow: { step: "await_prompt", withPhotos: true }, favorites: ["nbpro"] });
    expect(await getUser(env.DB, 1)).toMatchObject({ flow: { step: "await_prompt", withPhotos: true }, favorites: ["nbpro"] });
    await updateUser(env.DB, 1, { flow: null, awaitingKey: true, onboarding: "key", chatModel: "gpt", settings: { defaultAspect: "16:9" } });
    expect(await getUser(env.DB, 1)).toMatchObject({
      flow: null, awaitingKey: true, onboarding: "key", chatModel: "gpt", settings: { defaultAspect: "16:9" }, favorites: ["nbpro"],
    });
  });
  it("takeFlow снимает сценарий, только если он не изменился с момента чтения", async () => {
    await touchUser(env.DB, 1, 1, 0);
    await updateUser(env.DB, 1, { flow: { step: "choose_aspect", kind: "image", withPhotos: false } });
    const raw = (await getUser(env.DB, 1))!.flowRaw;
    expect(raw).toBe(JSON.stringify({ step: "choose_aspect", kind: "image", withPhotos: false }));
    expect(await takeFlow(env.DB, 1, raw)).toBe(true);
    expect(await takeFlow(env.DB, 1, raw)).toBe(false);
    expect((await getUser(env.DB, 1))!.flow).toBeNull();
    expect(await takeFlow(env.DB, 1, null)).toBe(false);
  });
  it("deleteUserData удаляет данные только этого пользователя", async () => {
    await touchUser(env.DB, 1, 1, 0);
    await touchUser(env.DB, 2, 2, 0);
    await newTask("a", 1);
    await newTask("b", 2);
    await addChatMessage(env.DB, 1, "user", "hi", 0);
    await addPendingPhoto(env.DB, { telegramId: 1, fileId: "a", ext: "jpg", mediaGroupId: null, caption: null, now: 0 });
    await deleteUserData(env.DB, 1);
    expect(await getUser(env.DB, 1)).toBeNull();
    expect(await getUser(env.DB, 2)).not.toBeNull();
    expect([await count("tasks"), await count("chat_messages"), await count("pending_photos")]).toEqual([1, 0, 0]);
  });
});

describe("tasks", () => {
  it("insertTask → creating, setTaskCreated → pending, чтение по id и токену", async () => {
    const id = await newTask("tok", 7, 5);
    expect(await getTaskRow(env.DB, id)).toMatchObject({
      id, telegramId: 7, status: "creating", kieTaskId: null, statusMessageId: null, params: P, callbackToken: "tok", createdAt: 5,
    });
    await setTaskCreated(env.DB, id, "kie-1", 9, 10);
    expect(await getTaskByToken(env.DB, "tok")).toMatchObject({ id, status: "pending", kieTaskId: "kie-1", statusMessageId: 9, updatedAt: 10 });
    await setStatusMessage(env.DB, id, 11);
    await setTaskStatus(env.DB, id, "failed", 20);
    expect(await getTaskRow(env.DB, id)).toMatchObject({ status: "failed", statusMessageId: 11, updatedAt: 20 });
    expect(await getTaskRow(env.DB, 999)).toBeNull();
  });
  it("claimTask выдаёт задачу только одному и говорит, откуда взял", async () => {
    const id = await newTask();
    await setTaskCreated(env.DB, id, "kie-1", 5, 0);
    expect(await claimTask(env.DB, id, 1000)).toBe("pending");
    expect(await claimTask(env.DB, id, 1000)).toBeNull();
    expect(await claimTask(env.DB, id, 1000 + 600_001)).toBe("delivering"); // зависшая доставка
    const late = await newTask("t-late");
    await setTaskStatus(env.DB, late, "expired", 0);
    expect(await claimTask(env.DB, late, 1000)).toBe("expired");
    expect(await getTaskRow(env.DB, late)).toMatchObject({ status: "delivering", updatedAt: 1000 });
    const done = await newTask("t-done");
    await setTaskStatus(env.DB, done, "delivered", 0);
    expect(await claimTask(env.DB, done, 1000 + 600_001)).toBeNull();
  });
  it("moveTask меняет статус, только если он ещё прежний", async () => {
    const id = await newTask();
    expect(await moveTask(env.DB, id, "pending", "failed", 10)).toBe(false);
    expect(await getTaskRow(env.DB, id)).toMatchObject({ status: "creating", updatedAt: 0 });
    expect(await moveTask(env.DB, id, "creating", "failed", 10)).toBe(true);
    expect(await getTaskRow(env.DB, id)).toMatchObject({ status: "failed", updatedAt: 10 });
  });
  it("listStaleTasks: pending старше 3 минут", async () => {
    const id = await newTask();
    await setTaskCreated(env.DB, id, "kie-1", 5, 0);
    const other = await newTask("t2");
    await setTaskCreated(env.DB, other, "kie-2", 6, 0);
    await setTaskStatus(env.DB, other, "delivered", 0);
    expect((await listStaleTasks(env.DB, 180_001)).map((t) => t.id)).toEqual([id]);
    expect(await listStaleTasks(env.DB, 100_000)).toEqual([]);
  });
  it("listStaleTasks: delivering старше 10 минут попадает в список, свежий — нет", async () => {
    const stuck = await newTask("d1");
    await setTaskCreated(env.DB, stuck, "kie-d1", 5, 0);
    await setTaskStatus(env.DB, stuck, "delivering", 1000);
    const fresh = await newTask("d2");
    await setTaskCreated(env.DB, fresh, "kie-d2", 6, 0);
    await setTaskStatus(env.DB, fresh, "delivering", 500_000);
    expect((await listStaleTasks(env.DB, 1000 + 600_001)).map((t) => t.id)).toEqual([stuck]);
    expect(await listStaleTasks(env.DB, 1000 + 600_000)).toEqual([]);
  });
});

describe("photos", () => {
  const add = (fileId: string, g: string | null) =>
    addPendingPhoto(env.DB, { telegramId: 1, fileId, ext: "jpg", mediaGroupId: g, caption: null, now: 0 });
  it("альбом: первое фото — firstInGroup, остальные — нет, новое фото сбрасывает альбом", async () => {
    expect(await add("a", "g1")).toEqual({ firstInGroup: true });
    expect(await add("b", "g1")).toEqual({ firstInGroup: false });
    expect((await getPendingPhotos(env.DB, 1)).map((p) => p.fileId)).toEqual(["a", "b"]);
    expect(await add("c", null)).toEqual({ firstInGroup: true });
    expect((await getPendingPhotos(env.DB, 1)).map((p) => p.fileId)).toEqual(["c"]);
  });
  it("setPendingPhotos заменяет, clearPendingPhotos очищает", async () => {
    await add("a", null);
    await setPendingPhotos(env.DB, 1, [{ fileId: "x", ext: "png" }, { fileId: "y", ext: "webp" }], 5);
    expect(await getPendingPhotos(env.DB, 1)).toEqual([
      { fileId: "x", ext: "png", caption: null },
      { fileId: "y", ext: "webp", caption: null },
    ]);
    await clearPendingPhotos(env.DB, 1);
    expect(await getPendingPhotos(env.DB, 1)).toEqual([]);
  });
});

describe("updates", () => {
  it("markUpdateProcessed: второй раз false", async () => {
    expect(await markUpdateProcessed(env.DB, 42, 0)).toBe(true);
    expect(await markUpdateProcessed(env.DB, 42, 0)).toBe(false);
  });
});

describe("chat", () => {
  it("история: хранит последние 20", async () => {
    for (let i = 1; i <= 25; i++) await addChatMessage(env.DB, 1, i % 2 ? "user" : "assistant", `m${i}`, i);
    await addChatMessage(env.DB, 2, "user", "other", 1);
    await pruneHistory(env.DB, 1);
    const h = await getHistory(env.DB, 1);
    expect(h).toHaveLength(20);
    expect(h[0]).toEqual({ role: "assistant", content: "m6" });
    expect(h[19]!.content).toBe("m25");
    expect(await getHistory(env.DB, 2)).toHaveLength(1);
    await clearHistory(env.DB, 1);
    expect(await getHistory(env.DB, 1)).toEqual([]);
  });
});

describe("maintenance", () => {
  const seed = async (id: number, lastSeen: number) => {
    await touchUser(env.DB, id, id, lastSeen);
    await newTask(`t${id}`, id);
    await addChatMessage(env.DB, id, "user", "hi", 0);
    await addPendingPhoto(env.DB, { telegramId: id, fileId: "a", ext: "jpg", mediaGroupId: null, caption: null, now: 0 });
  };
  it("deleteInactiveUsers удаляет неактивных со всеми данными", async () => {
    await seed(1, 0);
    await seed(2, 100);
    expect(await deleteInactiveUsers(env.DB, 1)).toBe(1);
    expect(await getUser(env.DB, 1)).toBeNull();
    expect([await count("users"), await count("tasks"), await count("chat_messages"), await count("pending_photos")]).toEqual([1, 1, 1, 1]);
    expect(await deleteInactiveUsers(env.DB, 1000)).toBe(1);
    expect([await count("users"), await count("tasks"), await count("chat_messages"), await count("pending_photos")]).toEqual([0, 0, 0, 0]);
  });
  it("wipeAll очищает все таблицы", async () => {
    await seed(1, 0);
    await markUpdateProcessed(env.DB, 1, 0);
    await addPendingPhoto(env.DB, { telegramId: 1, fileId: "g", ext: "jpg", mediaGroupId: "g1", caption: null, now: 0 });
    await wipeAll(env.DB);
    for (const t of TABLES) expect(await count(t)).toBe(0);
  });
  it("pruneOld чистит устаревшее и оставляет свежее", async () => {
    const D = 86_400_000;
    const now = 100 * D;
    await markUpdateProcessed(env.DB, 1, now - 3 * D);
    await markUpdateProcessed(env.DB, 2, now - D);
    await addPendingPhoto(env.DB, { telegramId: 1, fileId: "old", ext: "jpg", mediaGroupId: "g1", caption: null, now: now - 3 * D });
    await addPendingPhoto(env.DB, { telegramId: 2, fileId: "new", ext: "jpg", mediaGroupId: null, caption: null, now: now - 1000 });
    const oldDone = await newTask("a", 1, 0);
    await setTaskStatus(env.DB, oldDone, "delivered", now - 31 * D);
    const oldPending = await newTask("b", 1, 0);
    await setTaskStatus(env.DB, oldPending, "pending", now - 31 * D);
    const freshDone = await newTask("c", 1, 0);
    await setTaskStatus(env.DB, freshDone, "failed", now - D);
    const oldExpired = await newTask("d", 1, 0);
    await setTaskStatus(env.DB, oldExpired, "expired", now - 31 * D);
    await pruneOld(env.DB, now);
    expect([await count("processed_updates"), await count("media_groups"), await count("pending_photos"), await count("tasks")]).toEqual([1, 0, 1, 2]);
    expect(await getTaskRow(env.DB, oldDone)).toBeNull();
    expect(await getTaskRow(env.DB, oldExpired)).toBeNull();
  });
});
