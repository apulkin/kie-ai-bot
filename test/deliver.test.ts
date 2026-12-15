import { InputFile } from "grammy";
import { describe, expect, it, vi } from "vitest";
import { deleteUserData } from "../src/db/users";
import { deliverTask } from "../src/jobs/deliver";
import { handleKieCallback } from "../src/routes";
import { T } from "../src/texts";
import { failOn, makeHarness, muteErrors, seedPendingTask, type Harness } from "./helpers/harness";

const status = (h: Harness, id: number) =>
  h.env.DB.prepare("SELECT status FROM tasks WHERE id = ?").bind(id).first<string>("status");
const callback = (h: Harness, t: string) =>
  handleKieCallback(new Request(`https://bot.test/kie/callback?t=${t}`, { method: "POST", body: "{}" }), h.env, h.jobDeps);
const SEND = ["sendPhoto", "sendDocument", "sendVideo", "sendMessage", "editMessageText", "deleteMessage"];
const sendCalls = (h: Harness) => h.calls.filter((c) => SEND.includes(c.method));

describe("доставка результата", () => {
  it("успех: превью, файл-оригинал, расход и кнопки", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "k1" });
    h.kie.tasks.set("k1", { state: "success", resultUrls: ["https://r/1.png"], creditsConsumed: 24 }); h.kie.credits = 1380;
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
    expect(h.sent("sendPhoto").length).toBe(1);
    expect(h.sent("sendDocument").length).toBe(1);
    expect(h.sent("sendDocument")[0].payload.document.filename).toBe("result-1.png");
    expect(h.sent("deleteMessage")[0].payload.message_id).toBe(777);
    const last = h.sent().at(-1)!.payload;
    expect(last.text).toBe(T.spent(24, 1380));
    expect(last.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data)).toEqual([`res:again:${id}`, `res:edit:${id}`]);
    expect(await status(h, id)).toBe("delivered");
  });

  it("двойное уведомление → результат отправлен один раз", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "k2" });
    h.kie.tasks.set("k2", { state: "success", resultUrls: ["https://r/1.png"], creditsConsumed: 5 });
    const rs = await Promise.all([callback(h, "tok-k2"), callback(h, "tok-k2")]);
    await h.flush();
    expect(rs.map((r) => r.status)).toEqual([200, 200]);
    expect(h.sent("sendDocument").length).toBe(1);
    expect(await status(h, id)).toBe("delivered");
  });

  it("пользователь удалил данные во время генерации", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "k3" });
    h.kie.tasks.set("k3", { state: "success", resultUrls: ["https://r/1.png"] });
    await h.env.DB.prepare("DELETE FROM users WHERE telegram_id = 1").run();   // задача осталась, пользователя нет
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("skipped");
    expect(sendCalls(h)).toEqual([]);
    expect(h.kie.calls.filter((c) => c.method === "getTask")).toEqual([]);
    expect(await status(h, id)).toBe("failed");
  });

  it("ошибка генерации → причина, «не списываются», кнопка повтора", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "k4" });
    h.kie.tasks.set("k4", { state: "fail", resultUrls: [], failMsg: "NSFW" });
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("failed");
    const e = h.sent("editMessageText")[0].payload;
    expect(e.message_id).toBe(777);
    expect(e.text).toContain("NSFW");
    expect(e.text).toContain("не списываются");
    expect(e.reply_markup.inline_keyboard[0][0].callback_data).toBe(`res:again:${id}`);
    expect(await status(h, id)).toBe("failed");
  });

  it("ошибка генерации, сообщение удалено → новое сообщение", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "k4b" });
    h.kie.tasks.set("k4b", { state: "fail", resultUrls: [], failMsg: "bad" });
    h.bot.api.config.use(async (prev, method, payload, signal) =>
      method === "editMessageText" ? ({ ok: false, error_code: 400, description: "message to edit not found" } as any) : prev(method, payload, signal));
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("failed");
    expect(h.sent().at(-1)!.payload.text).toBe(T.failed("bad"));
  });

  it("видео больше 50 МБ → ссылка вместо файла", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "video", kieTaskId: "k5" });
    h.kie.tasks.set("k5", { state: "success", resultUrls: ["https://r/v.mp4"], creditsConsumed: 100 });
    h.headLength = 60 * 1024 * 1024;
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
    expect(h.sent("sendVideo").length).toBe(0);
    const t = h.sent().map((c) => c.payload.text).find((x) => x?.includes("https://r/v.mp4"));
    expect(t).toContain("14 дней");
  });

  it("видео до 20 МБ и без Content-Length → sendVideo ссылкой (Telegram скачивает сам)", async () => {
    for (const [i, len] of [10 * 1024 * 1024, undefined].entries()) {
      const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
      const id = await seedPendingTask(h, { kind: "video", kieTaskId: `k6-${i}` });
      h.kie.tasks.set(`k6-${i}`, { state: "success", resultUrls: ["https://r/v.mp4"] });
      h.headLength = len;
      expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
      expect(h.sent("sendVideo").map((c) => c.payload.video)).toEqual(["https://r/v.mp4"]);
    }
  });

  it("видео 20–50 МБ → sendVideo файлом", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "video", kieTaskId: "k6b" });
    h.kie.tasks.set("k6b", { state: "success", resultUrls: ["https://r/v.mp4"] });
    h.headLength = 30 * 1024 * 1024;
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
    expect(h.sent("sendVideo")).toHaveLength(1);
    expect(h.sent("sendVideo")[0].payload.video).toBeInstanceOf(InputFile);
  });

  it("перехват оборвавшейся доставки → одно сообщение со ссылками и расходом, файлы не пересылаются", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "rc1" });
    await h.env.DB.prepare("UPDATE tasks SET status = 'delivering', updated_at = ? WHERE id = ?").bind(Date.now() - 11 * 60_000, id).run();
    const urls = ["https://r/1.png", "https://r/2.png"];
    h.kie.tasks.set("rc1", { state: "success", resultUrls: urls, creditsConsumed: 24 });
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
    expect(await status(h, id)).toBe("delivered");
    const sends = sendCalls(h);
    expect(sends).toHaveLength(1);
    expect(sends[0].method).toBe("sendMessage");
    expect(sends[0].payload.text).toBe(`${T.resultLinks(urls)}\n\n${T.spentOnly(24)}`);
    expect(sends[0].payload.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data)).toEqual([`res:again:${id}`, `res:edit:${id}`]);
    expect(h.kie.calls.map((c) => c.method)).toEqual(["getTask"]);
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("skipped");
  });

  it("ещё не готово → not_ready, статус pending", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "k7" });
    h.kie.tasks.set("k7", { state: "generating", resultUrls: [] });
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("not_ready");
    expect(await status(h, id)).toBe("pending");
    expect(sendCalls(h)).toEqual([]);
  });

  it("ошибка Kie: 408 → таймаут, иное → снова pending", async () => {
    const { KieError } = await import("../src/kie/errors");
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    muteErrors();
    const a = await seedPendingTask(h, { kind: "image", kieTaskId: "k8" });
    h.kie.nextError = new KieError(500, "boom");
    expect(await deliverTask(h.jobDeps, h.env, a)).toBe("not_ready");
    expect(await status(h, a)).toBe("pending");
    const b = await seedPendingTask(h, { kind: "image", kieTaskId: "k9" });
    h.kie.nextError = new KieError(408, "t");
    expect(await deliverTask(h.jobDeps, h.env, b)).toBe("failed");
    expect(h.sent("editMessageText").at(-1)!.payload.text).toBe(T.errors.timeout);
    expect(await status(h, b)).toBe("failed");
  });

  it("2 картинки, второй документ не ушёл → delivered, повтор не дублирует, ссылка на недошедший", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "p1" });
    h.kie.tasks.set("p1", { state: "success", resultUrls: ["https://r/1.png", "https://r/2.png"], creditsConsumed: 24 });
    failOn(h, "sendPhoto", 2); failOn(h, "sendDocument", 2);
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
    expect(await status(h, id)).toBe("delivered");
    expect(h.sent("sendDocument").length).toBe(1);
    expect(h.sent().some((c) => c.payload.text?.includes("https://r/2.png") && c.payload.text.includes("14 дней"))).toBe(true);
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("skipped");
    expect(h.sent("sendDocument").length).toBe(1);
  });

  it("превью ушло, а оригинал (документ) нет → ссылка на оригинал, delivered", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "o1" });
    h.kie.tasks.set("o1", { state: "success", resultUrls: ["https://r/orig.png"], creditsConsumed: 24 });
    failOn(h, "sendDocument");
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
    expect(h.sent("sendPhoto")).toHaveLength(1);
    expect(h.sent().some((c) => c.payload.text?.includes("https://r/orig.png") && c.payload.text.includes("14 дней"))).toBe(true);
    expect(await status(h, id)).toBe("delivered");
  });

  it("Kie: успех без ссылок на файлы → сразу failed, понятный текст без кнопки повтора, в логе модель", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "e1" });
    h.kie.tasks.set("e1", { state: "success", resultUrls: [], creditsConsumed: 24 });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let result;
    let logged = "";
    try {
      result = await deliverTask(h.jobDeps, h.env, id);
    } finally {
      logged = JSON.stringify(log.mock.calls);
      log.mockRestore();
    }
    expect(result).toBe("failed");
    expect(await status(h, id)).toBe("failed");
    const e = h.sent("editMessageText").at(-1)!.payload;
    expect(e).toMatchObject({ message_id: 777, text: T.noResultFile });
    expect(e.reply_markup).toBeUndefined();
    expect(T.noResultFile).not.toContain("не списыва");
    expect(h.sent("sendPhoto").length + h.sent("sendDocument").length).toBe(0);
    expect(logged).toContain("nbpro");
    expect(logged).toContain("success");
    expect(logged).not.toContain("test-kie-key-0001");
  });

  it("getCredits упал после отправки → файлы один раз, delivered, spentOnly", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "p2" });
    h.kie.tasks.set("p2", { state: "success", resultUrls: ["https://r/1.png"], creditsConsumed: 24 });
    h.kie.credits = 1;
    const orig = h.kie.getCredits.bind(h.kie);
    h.kie.getCredits = async () => { await orig(); throw new Error("down"); };
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
    expect(h.sent("sendDocument").length).toBe(1);
    expect(h.sent().at(-1)!.payload.text).toBe(T.spentOnly(24));
    expect(await status(h, id)).toBe("delivered");
  });

  it("всё не отправляется: свежая задача → pending, старше 60 мин → failed и ссылка", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const a = await seedPendingTask(h, { kind: "image", kieTaskId: "p3" });
    h.kie.tasks.set("p3", { state: "success", resultUrls: ["https://r/1.png"] });
    failOn(h, "sendPhoto"); failOn(h, "sendDocument");
    expect(await deliverTask(h.jobDeps, h.env, a)).toBe("not_ready");
    expect(await status(h, a)).toBe("pending");
    await h.env.DB.prepare("UPDATE tasks SET created_at = ? WHERE id = ?").bind(Date.now() - 61 * 60_000, a).run();
    expect(await deliverTask(h.jobDeps, h.env, a)).toBe("failed");
    expect(await status(h, a)).toBe("failed");
    expect(h.sent().at(-1)!.payload.text).toContain("https://r/1.png");
  });

  it("sendVideo упал → ссылка, delivered", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "video", kieTaskId: "p4" });
    h.kie.tasks.set("p4", { state: "success", resultUrls: ["https://r/v.mp4"] });
    failOn(h, "sendVideo");
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
    expect(h.sent().some((c) => c.payload.text?.includes("https://r/v.mp4") && c.payload.text.includes("14 дней"))).toBe(true);
    expect(await status(h, id)).toBe("delivered");
  });

  it("поздний результат по задаче в expired всё равно доставляется по уведомлению", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "x1" });
    await h.env.DB.prepare("UPDATE tasks SET status = 'expired' WHERE id = ?").bind(id).run();
    h.kie.tasks.set("x1", { state: "success", resultUrls: ["https://r/late.png"], creditsConsumed: 24 });
    expect((await callback(h, "tok-x1")).status).toBe(200);
    await h.flush();
    expect(h.sent("sendDocument")).toHaveLength(1);
    expect(await status(h, id)).toBe("delivered");
  });

  it("expired: уведомление пришло, а Kie ещё не готов → задача остаётся expired", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "x2" });
    await h.env.DB.prepare("UPDATE tasks SET status = 'expired' WHERE id = ?").bind(id).run();
    h.kie.tasks.set("x2", { state: "generating", resultUrls: [] });
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("not_ready");
    expect(await status(h, id)).toBe("expired");
  });

  it("пока шёл опрос, задачу доставил другой обработчик → ошибка не перезаписывает статус и не пишет в чат", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "image", kieTaskId: "x3" });
    h.kie.getTask = async () => {
      await h.env.DB.prepare("UPDATE tasks SET status = 'delivered' WHERE id = ?").bind(id).run();
      return { state: "fail", resultUrls: [], failMsg: "late" };
    };
    expect(await deliverTask(h.jobDeps, h.env, id)).toBe("skipped");
    expect(await status(h, id)).toBe("delivered");
    expect(sendCalls(h)).toEqual([]);
  });

  it("ошибка Kie при проверке результата → в логе код и модель", async () => {
    const { KieError } = await import("../src/kie/errors");
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const id = await seedPendingTask(h, { kind: "video", kieTaskId: "lg1" });
    h.kie.nextError = new KieError(500, "boom");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let logged = "";
    try {
      expect(await deliverTask(h.jobDeps, h.env, id)).toBe("not_ready");
    } finally {
      logged = JSON.stringify(log.mock.calls);
      log.mockRestore();
    }
    expect(logged).toContain("500");
    expect(logged).toContain("veo31");
  });

  it("неизвестный токен → 200 без действий", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    const r = await callback(h, "nope");
    await h.flush();
    expect(r.status).toBe(200);
    expect(h.kie.calls).toEqual([]);
    expect(sendCalls(h)).toEqual([]);
  });
});
