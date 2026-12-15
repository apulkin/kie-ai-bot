import { SELF, env } from "cloudflare:test";
import { expect, it } from "vitest";

it("GET / отвечает ok", async () => {
  const res = await SELF.fetch("https://bot.test/");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("ok");
});
it("миграции применены", async () => {
  const r = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  expect(r.results.map((x: any) => x.name)).toEqual(expect.arrayContaining(
    ["chat_messages", "media_groups", "pending_photos", "processed_updates", "tasks", "users"]));
});
