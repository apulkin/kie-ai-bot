import { describe, expect, it } from "vitest";
import { getUser } from "../src/db/users";
import { KieError } from "../src/kie/errors";
import { T } from "../src/texts";
import { mainMenu } from "../src/bot/keyboards";
import { makeHarness } from "./helpers/harness";

describe("onboarding", () => {
  it("/start новому пользователю — приветствие и кнопка настройки", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.text("/start");
    const m = h.sent()[0].payload;
    expect(m.text).toBe(T.welcome);
    expect(m.parse_mode).toBe("HTML");
    expect(m.reply_markup.inline_keyboard[0][0]).toMatchObject({ text: "🚀 Начать настройку", callback_data: "ob:start" });
  });

  it("/start завершившему настройку — welcomeBack и главное меню", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("/start");
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.welcomeBack);
    expect(m.reply_markup).toEqual(mainMenu());
  });

  it("ключ: сообщение удаляется, ключ сохраняется зашифрованным, баланс показан", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    h.kie.credits = 500;
    await h.text("/start");
    await h.press("ob:start");
    await h.text("kie-real-key-abcdef");
    expect(h.sent("deleteMessage").length).toBe(1);
    expect(h.sent().at(-2)!.payload.text).toBe(T.keyAccepted("••••cdef", 500));
    const raw = await h.env.DB.prepare("SELECT kie_key_enc FROM users").first<string>("kie_key_enc");
    expect(raw).not.toContain("kie-real-key");
    expect(JSON.stringify(h.calls)).not.toContain("kie-real-key-abcdef");
  });

  it("неверный формат ключа — keyBadFormat, сообщение удалено", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.text("/start");
    await h.press("ob:start");
    await h.text("short");
    expect(h.sent("deleteMessage").length).toBe(1);
    expect(h.sent().at(-1)!.payload.text).toBe(T.keyBadFormat);
    expect(h.kie.calls.length).toBe(0);
  });

  it("неверный ключ → просьба прислать новый, ожидание ключа сохраняется", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    h.kie.nextError = new KieError(401, "no");
    await h.text("/start");
    await h.press("ob:start");
    await h.text("kie-wrong-key-000000");
    expect(h.sent().at(-1)!.payload.text).toBe(T.errors.bad_key);
    expect((await getUser(h.env.DB, 1))!.awaitingKey).toBe(true);
  });

  it("баланс ниже 100 → шаг пополнения; «проверить» при малом балансе и при достаточном", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    h.kie.credits = 0;
    await h.text("/start");
    await h.press("ob:start");
    await h.text("kie-real-key-abcdef");
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.topup);
    const cbs = m.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data ?? b.url);
    expect(cbs).toEqual(expect.arrayContaining(["ob:topped", "ob:skip"]));
    expect((await getUser(h.env.DB, 1))!.onboarding).toBe("topup");

    await h.press("ob:topped");
    expect(h.sent().at(-1)!.payload.text).toBe(T.topupStill(0));

    h.kie.credits = 300;
    await h.press("ob:topped");
    expect(h.sent().at(-1)!.payload.text).toBe(T.favoritesTitle("image"));
    expect((await getUser(h.env.DB, 1))!.onboarding).toBe("favorites");
  });

  it("ob:skip → экран избранного", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    h.kie.credits = 0;
    await h.text("/start");
    await h.press("ob:start");
    await h.text("kie-real-key-abcdef");
    await h.press("ob:skip");
    expect(h.sent().at(-1)!.payload.text).toBe(T.favoritesTitle("image"));
  });

  it("избранное: рекомендованные предотмечены, переключение и завершение", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    h.kie.credits = 500;
    await h.text("/start");
    await h.press("ob:start");
    await h.text("kie-real-key-abcdef");
    const img = h.sent().at(-1)!.payload;
    expect(img.text).toBe(T.favoritesTitle("image"));
    const labels = (p: any) => p.reply_markup.inline_keyboard.flat().map((b: any) => b.text);
    expect(labels(img)).toContain("✅ Nano Banana Pro");

    await h.press("fav:t:nbpro");
    const edited = h.sent("editMessageReplyMarkup").at(-1)!.payload;
    expect(labels(edited)).toContain("Nano Banana Pro");
    expect((await getUser(h.env.DB, 1))!.favorites).not.toContain("nbpro");

    await h.press("fav:n:image");
    expect(h.sent().at(-1)!.payload.text).toBe(T.favoritesTitle("video"));
    await h.press("fav:n:video");
    expect(h.sent().at(-1)!.payload.text).toBe(T.favoritesTitle("text"));
    await h.press("fav:n:text");
    const last = h.sent().at(-1)!.payload;
    expect(last.text).toBe(T.finish);
    expect(last.reply_markup).toEqual(mainMenu());
    expect((await getUser(h.env.DB, 1))!.onboarding).toBe("done");
  });

  it("ob:resume продолжает с текущего шага", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.text("/start");
    await h.press("ob:resume");
    expect(h.sent().at(-1)!.payload.text).toBe(T.welcome);
    await h.press("ob:start");
    await h.press("ob:resume");
    expect(h.sent().at(-1)!.payload.text).toBe(T.keyInstructions);
  });

  it("генерация до завершения настройки → просьба завершить (ob:resume)", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.photo();
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.needSetup);
    expect(m.reply_markup.inline_keyboard[0][0].callback_data).toBe("ob:resume");
  });
});
