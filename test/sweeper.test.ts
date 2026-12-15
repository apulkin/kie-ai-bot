import { describe, expect, it } from "vitest";
import { listStuckCreating } from "../src/db/tasks";
import { sweep } from "../src/jobs/sweeper";
import { T } from "../src/texts";
import { insertTask } from "../src/db/tasks";
import { touchUser } from "../src/db/users";
import { makeHarness, muteErrors, seedPendingTask, type Harness } from "./helpers/harness";

const MIN = 60_000;
const DAY = 86_400_000;
const EVERY_5 = "*/5 * * * *";
const NIGHTLY = "0 3 * * *";
const status = (h: Harness, id: number) =>
  h.env.DB.prepare("SELECT status FROM tasks WHERE id = ?").bind(id).first<string>("status");
const age = (h: Harness, id: number, now: number, updatedMin: number, createdMin = updatedMin) =>
  h.env.DB.prepare("UPDATE tasks SET updated_at = ?, created_at = ? WHERE id = ?")
    .bind(now - updatedMin * MIN, now - createdMin * MIN, id).run();
const count = async (h: Harness, t: string) =>
  (await h.env.DB.prepare(`SELECT COUNT(*) AS c FROM ${t}`).first<number>("c"))!;
const getTaskCalls = (h: Harness) => h.kie.calls.filter((c) => c.method === "getTask");

describe("sweeper", () => {
  it("досылает зависшую задачу", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "s1" });
    await age(h, id, now, 4);
    h.kie.tasks.set("s1", { state: "success", resultUrls: ["https://r/1.png"], creditsConsumed: 3 });
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(h.sent("sendDocument").length).toBe(1);
    expect(await status(h, id)).toBe("delivered");
  });

  it("не трогает свежие задачи", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "s2" });
    await age(h, id, now, 1);
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(getTaskCalls(h)).toEqual([]);
    expect(await status(h, id)).toBe("pending");
  });

  it("задача старше часа и Kie ещё генерирует → expired, «пришлю, если придёт», без кнопки повтора", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "s3" });
    await age(h, id, now, 10, 61);
    h.kie.tasks.set("s3", { state: "generating", resultUrls: [] });
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(await status(h, id)).toBe("expired");
    const edit = h.sent("editMessageText");
    expect(edit.length).toBe(1);
    expect(edit[0].payload.message_id).toBe(777);
    expect(edit[0].payload.text).toBe(T.resultLate);
    expect(edit[0].payload.reply_markup).toBeUndefined();
  });

  it("expired больше не опрашивается расписанием", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "s3b" });
    await h.env.DB.prepare("UPDATE tasks SET status = 'expired', updated_at = ?, created_at = ? WHERE id = ?")
      .bind(now - 30 * MIN, now - 90 * MIN, id).run();
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(getTaskCalls(h)).toEqual([]);
    expect(await status(h, id)).toBe("expired");
    expect(h.calls).toEqual([]);
  });

  it("пока шёл опрос, задачу доставил другой обработчик → отказ от ожидания её не трогает", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "s3c" });
    await age(h, id, now, 10, 61);
    h.kie.getTask = async () => {
      await h.env.DB.prepare("UPDATE tasks SET status = 'delivered' WHERE id = ?").bind(id).run();
      return { state: "generating", resultUrls: [] };
    };
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(await status(h, id)).toBe("delivered");
    expect(h.sent("editMessageText")).toEqual([]);
  });

  it("не старше часа и Kie ещё генерирует → остаётся pending", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "s4" });
    await age(h, id, now, 10, 59);
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(await status(h, id)).toBe("pending");
    expect(h.sent("editMessageText")).toEqual([]);
  });

  it("creating старше 10 минут → failed и T.errors.other (новое сообщение без statusMessageId)", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    const id = await insertTask(h.env.DB, {
      telegramId: 1, chatId: 1, kind: "image", modelKey: "nbpro",
      params: { kind: "image", modelKey: "nbpro", prompt: "p", aspect: "1:1", photos: [] },
      callbackToken: "tok-c1", now: now - 11 * MIN,
    });
    const fresh = await insertTask(h.env.DB, {
      telegramId: 1, chatId: 1, kind: "image", modelKey: "nbpro",
      params: { kind: "image", modelKey: "nbpro", prompt: "p", aspect: "1:1", photos: [] },
      callbackToken: "tok-c2", now: now - 2 * MIN,
    });
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(await status(h, id)).toBe("failed");
    expect(await status(h, fresh)).toBe("creating");
    expect(h.sent().map((c) => c.payload.text)).toEqual([T.errors.other]);
  });

  it("creating со statusMessageId → правит сообщение", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "s5" });
    await h.env.DB.prepare("UPDATE tasks SET status = 'creating', updated_at = ? WHERE id = ?").bind(now - 11 * MIN, id).run();
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(await status(h, id)).toBe("failed");
    expect(h.sent("editMessageText")[0].payload).toMatchObject({ message_id: 777, text: T.errors.other });
  });

  it("сбой одной задачи не останавливает обход", async () => {
    const h = await makeHarness(); await h.onboard();
    muteErrors();
    const now = Date.now();
    const a = await seedPendingTask(h, { kind: "image", kieTaskId: "s6a" });
    const b = await seedPendingTask(h, { kind: "image", kieTaskId: "s6b" });
    await age(h, a, now, 6); await age(h, b, now, 4);
    h.kie.tasks.set("s6b", { state: "success", resultUrls: ["https://r/1.png"] });
    const real = h.jobDeps.kie;
    let first = true;
    const deps = { ...h.jobDeps, kie: (k: string) => { if (first) { first = false; throw new Error("boom"); } return real(k); } };
    await sweep(deps, h.env, EVERY_5, now);
    expect(await status(h, b)).toBe("delivered");
  });

  it("за запуск не больше 4 зависших и 5 застрявших creating", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    for (let i = 0; i < 6; i++) {
      const id = await seedPendingTask(h, { kind: "image", kieTaskId: `L${i}` });
      await age(h, id, now, 10 + i);
    }
    for (let i = 0; i < 7; i++) {
      await insertTask(h.env.DB, {
        telegramId: 1, chatId: 1, kind: "image", modelKey: "nbpro",
        params: { kind: "image", modelKey: "nbpro", prompt: "p", aspect: "1:1", photos: [] },
        callbackToken: `creating-${i}`, now: now - 20 * MIN,
      });
    }
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(getTaskCalls(h).length).toBe(4);
    const failed = await h.env.DB.prepare("SELECT COUNT(*) AS c FROM tasks WHERE status = 'failed'").first<number>("c");
    expect(failed).toBe(5);
  });

  it("зависшая в delivering задача закрывается одной ссылкой, файлы заново не шлются", async () => {
    const h = await makeHarness(); await h.onboard();
    const now = Date.now();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "s8" });
    await h.env.DB.prepare("UPDATE tasks SET status = 'delivering', updated_at = ? WHERE id = ?").bind(now - 11 * MIN, id).run();
    h.kie.tasks.set("s8", { state: "success", resultUrls: ["https://r/1.png"] });
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(await status(h, id)).toBe("delivered");
    expect(h.sent("sendDocument").length).toBe(0);
    expect(h.sent().map((c) => c.payload.text)).toEqual([T.resultLinks(["https://r/1.png"])]);
  });

  const twoUsers = async (h: Harness, now: number) => {
    await touchUser(h.env.DB, 10, 10, now - 91 * DAY);
    await touchUser(h.env.DB, 11, 11, now - 1 * DAY);
  };
  const users = async (h: Harness) =>
    (await h.env.DB.prepare("SELECT telegram_id FROM users ORDER BY telegram_id").all<{ telegram_id: number }>()).results.map((r) => r.telegram_id);

  it("ночной запуск удаляет неактивных 90+ дней", async () => {
    const h = await makeHarness();
    const now = Date.now();
    await twoUsers(h, now);
    await sweep(h.jobDeps, h.env, NIGHTLY, now);
    expect(await users(h)).toEqual([11]);
  });

  it("5-минутный запуск неактивных не удаляет", async () => {
    const h = await makeHarness();
    const now = Date.now();
    await twoUsers(h, now);
    await sweep(h.jobDeps, h.env, EVERY_5, now);
    expect(await users(h)).toEqual([10, 11]);
  });

  it("CLOSED стирает всё и ничего не досылает", async () => {
    const h = await makeHarness({ CLOSED: "true" }); await h.onboard();
    const now = Date.now();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "s7" });
    await age(h, id, now, 4);
    h.kie.tasks.set("s7", { state: "success", resultUrls: ["https://r/1.png"] });
    await sweep(h.jobDeps, h.env, NIGHTLY, now);
    for (const t of ["users", "tasks", "chat_messages", "pending_photos", "media_groups", "processed_updates"]) {
      expect(await count(h, t)).toBe(0);
    }
    expect(h.calls).toEqual([]);
    expect(getTaskCalls(h)).toEqual([]);
  });
});

describe("listStuckCreating", () => {
  it("creating старше 10 минут, по возрастанию updated_at, с лимитом", async () => {
    const h = await makeHarness();
    const mk = (tok: string, at: number) => insertTask(h.env.DB, {
      telegramId: 1, chatId: 1, kind: "image", modelKey: "nbpro",
      params: { kind: "image", modelKey: "nbpro", prompt: "p", aspect: "1:1", photos: [] }, callbackToken: tok, now: at,
    });
    const old2 = await mk("a", 2000); const old1 = await mk("b", 1000); await mk("c", 900_000);
    const now = 1000 + 600_001 + 2000;
    expect((await listStuckCreating(h.env.DB, now)).map((t) => t.id)).toEqual([old1, old2]);
    expect((await listStuckCreating(h.env.DB, now, 600_000, 1)).map((t) => t.id)).toEqual([old1]);
    expect(await listStuckCreating(h.env.DB, 1000 + 600_000)).toEqual([]);
  });
});
