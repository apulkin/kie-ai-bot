import { SELF } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { getUser } from "../src/db/users";
import { T } from "../src/texts";
import { handleTelegram } from "../src/routes";
import { makeHarness, photoUpdate } from "./helpers/harness";

it("webhook без секрета → 401", async () => {
  expect((await SELF.fetch("https://bot.test/tg", { method: "POST", body: "{}" })).status).toBe(401);
});
it("повтор того же update_id обрабатывается один раз", async () => {
  const h = await makeHarness();
  await h.onboard();
  const upd = photoUpdate({ updateId: 777 });
  await h.post(upd);
  await h.post(upd);
  expect(h.handledCount).toBe(1);
  expect(h.sent().filter((c) => c.payload.text === T.whatToDo).length).toBe(1);
});
it("allowlist: чужой получает свой ID и ссылку, в БД не попадает", async () => {
  const h = await makeHarness({ ACCESS_MODE: "allowlist", ALLOWED_USER_IDS: "1", GITHUB_URL: "https://github.com/x/y" });
  await h.text("привет", { userId: 2 });
  expect(h.sent()[0].payload.text).toContain("2");
  expect(h.sent()[0].payload.text).toContain("https://github.com/x/y");
  expect(await getUser(h.env.DB, 2)).toBeNull();
});
it("allowlist: свой проходит и попадает в БД", async () => {
  const h = await makeHarness({ ACCESS_MODE: "allowlist", ALLOWED_USER_IDS: "1" });
  await h.text("привет", { userId: 1 });
  expect(await getUser(h.env.DB, 1)).not.toBeNull();
});
it("CLOSED: любое сообщение → текст о закрытии", async () => {
  const h = await makeHarness({ CLOSED: "true", ACCESS_MODE: "public" });
  await h.text("/start");
  expect(h.sent()[0].payload.text).toBe(T.closed(h.env.GITHUB_URL));
});
it("/admin/setup требует секрет", async () => {
  expect((await SELF.fetch("https://bot.test/admin/setup", { method: "POST" })).status).toBe(401);
});
it("getMe не удался → update не помечен обработанным и не 200, повтор Telegram обрабатывается", async () => {
  const h = await makeHarness();
  await h.onboard();
  const upd = photoUpdate({ updateId: 4242 });
  const req = () => new Request("https://bot.test/tg", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": h.env.WEBHOOK_SECRET, "content-type": "application/json" },
    body: JSON.stringify(upd),
  });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  let first: Response;
  try {
    first = await handleTelegram(req(), h.env, async () => { throw new Error("getMe failed"); }, Date.now());
  } finally {
    log.mockRestore();
  }
  expect(first.status).not.toBe(200);
  const second = await handleTelegram(req(), h.env, async () => h.bot, Date.now());
  expect(second.status).toBe(200);
  expect(h.handledCount).toBe(1);
  expect(h.sent().filter((c) => c.payload.text === T.whatToDo)).toHaveLength(1);
});
