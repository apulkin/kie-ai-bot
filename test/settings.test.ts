import { describe, expect, it } from "vitest";
import { getKieKey, getUser } from "../src/db/users";
import { formatCredits } from "../src/format";
import { KieError } from "../src/kie/errors";
import { KIE_TOPUP_URL, MENU, T } from "../src/texts";
import { makeHarness } from "./helpers/harness";

const buttons = (p: any): string[] => p.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);

describe("баланс, настройки, удаление, справка", () => {
  it("баланс", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard(); h.kie.credits = 1380;
    await h.text("💰 Баланс");
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toContain(formatCredits(1380));
    expect(m.text).toContain("$6.90");
    expect(m.reply_markup.inline_keyboard.flat()[0].url).toBe(KIE_TOPUP_URL);
  });

  it("баланс: ошибка Kie → текст ошибки; без настройки — просьба завершить", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    h.kie.nextError = new KieError(429, "slow down");
    await h.text("/balance");
    expect(h.sent().at(-1)!.payload.text).toBe(T.errors.rate_limit);
    expect((await getUser(h.env.DB, 1))!.awaitingKey).toBe(false);
    const h2 = await makeHarness({ ACCESS_MODE: "public" });
    await h2.text("/balance");
    expect(h2.sent().at(-1)!.payload.text).toBe(T.needSetup);
    expect(h2.kie.calls).toHaveLength(0);
  });

  it("баланс: ключ не работает → режим ключа; присланный ключ удаляется и не уходит в чат", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    h.kie.nextError = new KieError(401, "bad");
    await h.text(MENU.balance);
    const [err, prompt] = h.sent().slice(-2).map((c) => c.payload);
    expect(err.text).toBe(T.errors.bad_key);
    expect(prompt.text).toBe(T.keyInstructions);
    expect(buttons(prompt)).toEqual(["key:cancel"]);
    expect((await getUser(h.env.DB, 1))!.awaitingKey).toBe(true);
    await h.text("kie-fresh-key-0000001");
    expect(h.sent("deleteMessage")).toHaveLength(1);
    expect(h.queued).toHaveLength(0);
    expect(await getKieKey(h.env.DB, 1, h.env.ENCRYPTION_KEY)).toBe("kie-fresh-key-0000001");
  });

  it("баланс: лимит ключа (433) → тоже режим ключа", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    h.kie.nextError = new KieError(433, "limit");
    await h.text("/balance");
    expect(h.sent().at(-2)!.payload.text).toBe(T.errors.key_limit);
    expect(h.sent().at(-1)!.payload.text).toBe(T.keyInstructions);
    expect((await getUser(h.env.DB, 1))!.awaitingKey).toBe(true);
  });

  it("настройки: четыре кнопки", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    await h.text(MENU.settings);
    expect(buttons(h.sent().at(-1)!.payload)).toEqual(["set:key", "set:fav", "set:ar", "set:del"]);
  });

  it("/key и set:key ждут ключ", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    await h.text("/key");
    expect(h.sent().at(-1)!.payload.text).toBe(T.keyInstructions);
    expect((await getUser(h.env.DB, 1))!.awaitingKey).toBe(true);
    await h.text("/start");
    await h.press("set:key");
    expect(h.sent().at(-1)!.payload.text).toBe(T.keyInstructions);
    await h.text("new-kie-key-0000000");
    expect(await getKieKey(h.env.DB, 1, h.env.ENCRYPTION_KEY)).toBe("new-kie-key-0000000");
  });

  it("/models и set:fav показывают избранное", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    await h.text("/models");
    expect(h.sent().at(-1)!.payload.text).toBe(T.favoritesTitle("image"));
    await h.press("set:fav");
    expect(h.sent().at(-1)!.payload.text).toBe(T.favoritesTitle("image"));
    expect(h.sent()).toHaveLength(2);
  });

  it("формат по умолчанию влияет на порядок кнопок", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    await h.press("set:ar");
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.chooseDefaultAspect);
    expect(buttons(m)).toEqual(["set:ar:3:4", "set:ar:1:1", "set:ar:9:16", "set:ar:4:3", "set:ar:16:9"]);
    await h.press("set:ar:1:1");
    expect(h.sent().at(-1)!.payload.text).toBe(T.defaultAspectSet("1:1"));
    expect((await getUser(h.env.DB, 1))!.settings.defaultAspect).toBe("1:1");
    await h.photo();
    await h.press("gen:k:image");
    await h.press("gen:m:nbpro");
    await h.text("товар");
    expect(buttons(h.sent().at(-1)!.payload)[0]).toBe("gen:a:1:1");
  });

  it("удаление данных — только после подтверждения", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
    await h.text("/delete");
    expect(h.sent().at(-1)!.payload.text).toBe(T.deleteConfirm);
    expect(buttons(h.sent().at(-1)!.payload)).toEqual(["del:yes", "del:no"]);
    expect(await getUser(h.env.DB, 1)).not.toBeNull();
    await h.press("del:no");
    expect(await getUser(h.env.DB, 1)).not.toBeNull();
    await h.press("set:del");
    await h.press("del:yes");
    expect(await getUser(h.env.DB, 1)).toBeNull();
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.deleted);
    expect(m.reply_markup).toEqual({ remove_keyboard: true });
  });

  it("/about содержит ссылку на GitHub", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.text("/about");
    expect(h.sent().at(-1)!.payload.text).toContain("https://github.com/test/bot");
  });

  it("/privacy называет срок автоудаления, /help — памятка (без настройки тоже)", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public", INACTIVE_DAYS: "90" });
    await h.text("/privacy");
    expect(h.sent().at(-1)!.payload.text).toContain("90");
    await h.text("/help");
    expect(h.sent().at(-1)!.payload.text).toBe(T.help);
  });
});
