import { describe, expect, it } from "vitest";
import { getKieKey, getUser } from "../src/db/users";
import { KieError } from "../src/kie/errors";
import { MENU, T } from "../src/texts";
import { mainMenu } from "../src/bot/keyboards";
import { makeHarness, type Harness } from "./helpers/harness";

const awaiting = async (h: Harness) => (await getUser(h.env.DB, 1))!.awaitingKey;
const buttons = (p: any): string[] => (p.reply_markup?.inline_keyboard ?? []).flat().map((b: any) => b.callback_data);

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

describe("ожидание ключа: выход есть всегда", () => {
  it("/key: инструкция с «Отмена»; «Отмена» снимает ожидание и возвращает меню", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("/key");
    const prompt = h.sent().at(-1)!.payload;
    expect(prompt.text).toBe(T.keyInstructions);
    expect(buttons(prompt)).toEqual(["key:cancel"]);
    expect(await awaiting(h)).toBe(true);
    await h.press("key:cancel");
    expect(await awaiting(h)).toBe(false);
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.cancelled);
    expect(m.reply_markup).toEqual(mainMenu());
  });

  it("настроенный пользователь: кнопка меню и команда проходят и снимают ожидание, сообщения не удаляются", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("/key");
    await h.text(MENU.chat);
    expect(h.sent().at(-1)!.payload.text).toBe(T.chatMode("Claude Sonnet 5.5"));
    expect(await awaiting(h)).toBe(false);
    await h.text("просто вопрос");
    expect(h.queued).toHaveLength(1);

    await h.text("/key");
    await h.text("/help");
    expect(h.sent().at(-1)!.payload.text).toBe(T.help);
    expect(await awaiting(h)).toBe(false);
    expect(h.sent("deleteMessage")).toHaveLength(0);
    expect(h.kie.calls).toEqual([]);
  });

  it("настроенный пользователь: «не похоже на ключ» тоже с «Отмена»", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("/key");
    await h.text("это не ключ");
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.keyBadFormat);
    expect(buttons(m)).toEqual(["key:cancel"]);
  });

  it("в онбординге кнопка меню не принимается за ключ, но ожидание ключа остаётся", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.text("/start");
    await h.press("ob:start");
    await h.text(MENU.image);
    expect(h.sent("deleteMessage")).toHaveLength(0);
    expect(h.sent().at(-1)!.payload.text).toBe(T.needSetup);
    expect(await awaiting(h)).toBe(true);
  });

  it("/start у настроенного пользователя снимает ожидание ключа", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("/key");
    await h.text("/start");
    expect(h.sent().at(-1)!.payload.text).toBe(T.welcomeBack);
    expect(await awaiting(h)).toBe(false);
  });

  it("старая кнопка «Начать настройку» после настройки работает как /key, онбординг не сбрасывается", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.press("ob:start");
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.keyInstructions);
    expect(buttons(m)).toEqual(["key:cancel"]);
    const u = (await getUser(h.env.DB, 1))!;
    expect(u.onboarding).toBe("done");
    expect(u.awaitingKey).toBe(true);
  });

  it("ob:topped: ключ не работает → инструкция с «Отмена», ключ ждём; «Отмена» до конца настройки → продолжить настройку", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    h.kie.credits = 0;
    await h.text("/start");
    await h.press("ob:start");
    await h.text("kie-real-key-abcdef");
    h.kie.nextError = new KieError(401, "revoked");
    await h.press("ob:topped");
    const [err, prompt] = h.sent().slice(-2).map((c) => c.payload);
    expect(err.text).toBe(T.errors.bad_key);
    expect(prompt.text).toBe(T.keyInstructions);
    expect(buttons(prompt)).toEqual(["key:cancel"]);
    expect(await awaiting(h)).toBe(true);
    await h.text("kie-other-key-123456");
    expect(h.sent("deleteMessage")).toHaveLength(2);
    expect(await getKieKey(h.env.DB, 1, h.env.ENCRYPTION_KEY)).toBe("kie-other-key-123456");
    expect(await awaiting(h)).toBe(false);

    h.kie.nextError = new KieError(401, "revoked");
    await h.press("ob:topped");
    await h.press("key:cancel");
    expect(await awaiting(h)).toBe(false);
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.needSetup);
    expect(buttons(m)).toEqual(["ob:resume"]);
  });
});
