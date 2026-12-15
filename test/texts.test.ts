import { describe, expect, it } from "vitest";
import { T, MENU, LOW_BALANCE } from "../src/texts";
import {
  favoritesKeyboard, modelsKeyboard, aspectsKeyboard, durationsKeyboard, resultKeyboard,
  chatModelsKeyboard, settingsKeyboard, defaultAspectKeyboard, deleteConfirmKeyboard,
  whatToDoKeyboard, topupKeyboard, resumeKeyboard, startKeyboard, mainMenu, keyCancelKeyboard,
} from "../src/bot/keyboards";
import { MODELS, modelsOf } from "../src/catalog/models";

const WELCOME_FROM_SPEC = `👋 <b>Привет! Это бесплатный бот для работы с нейросетями</b>

GPT, Claude, Gemini, Nano Banana, Veo, Kling и другие топовые модели — в одном чате.

<b>Как это работает</b>
Бот подключается к вашему личному счёту на платформе Kie AI. Вы платите только Kie и только за то, что сгенерировали. Бот бесплатный и комиссию не берёт.

<b>Почему это выгодно</b>
• Никаких подписок — платите за каждую генерацию
• Купленные кредиты не сгорают
• Пополнение российской картой или через СБП
• Одна оплата вместо отдельной подписки на каждый сервис

<b>Для старта нужно 3 шага (около 5 минут)</b>
1. Зарегистрироваться на Kie AI и получить API-ключ
2. Пополнить баланс
3. Выбрать модели, которыми будете пользоваться

Пользуясь Kie AI, вы принимаете <a href="https://kie.ai/terms-of-use">условия использования платформы</a>.`;

describe("тексты", () => {
  it("стартовое сообщение дословно по спецификации", () => {
    expect(T.welcome).toBe(WELCOME_FROM_SPEC);
  });
  it("шаблоны", () => {
    expect(T.spent(24, 1380)).toBe("Списано 24 кр., осталось 1 380");
    expect(T.generating("Kling", 180)).toBe("⏳ Генерирую… Kling, обычно ~180 сек");
    expect(T.keyAccepted("…ab12", 1380)).toBe("Ключ принят (…ab12). На балансе 1 380 кредитов");
  });
  it("баланс в кредитах и долларах", () => {
    const s = T.balance(1380);
    expect(s).toContain("1 380");
    expect(s).toContain("$6.90");
  });
  it("у каждого KieErrorKind есть текст", () => {
    for (const k of ["bad_key", "no_credits", "key_limit", "rate_limit", "model_gone", "timeout", "other"] as const)
      expect(T.errors[k]).toBeTruthy();
  });
  it("внешний текст экранируется", () => {
    expect(T.failed("<b>x</b> & y")).toContain("&lt;b&gt;x&lt;/b&gt; &amp; y");
    expect(T.failed("x")).toContain("Кредиты за неудачную генерацию не списываются");
  });
  it("без githubUrl тексты читаются, без пустых ссылок", () => {
    for (const s of [T.about(""), T.privateBot(42, ""), T.closed("")]) {
      expect(s.length).toBeGreaterThan(10);
      expect(s).not.toContain("href=\"\"");
      expect(s).not.toContain("undefined");
    }
    expect(T.privateBot(42, "")).toContain("42");
    expect(T.privateBot(42, "https://github.com/x/y")).toContain("https://github.com/x/y");
  });
  it("ответ Kie в тексте «other»: экранирован и обрезан; другие ошибки — без изменений", () => {
    expect(T.kieError("other", "bad <x>")).toBe(`${T.errors.other}\nОтвет Kie: bad &lt;x&gt;`);
    const long = T.kieError("other", "a".repeat(500));
    expect(long.length).toBeLessThanOrEqual(T.errors.other.length + "\nОтвет Kie: ".length + 200);
    expect(long.endsWith("…")).toBe(true);
    expect(T.kieError("other")).toBe(T.errors.other);
    expect(T.kieError("no_credits", "whatever")).toBe(T.errors.no_credits);
  });
  it("закрытый бот закрыт для всех; описание бота не обещает GPT-чат", () => {
    expect(T.closed("")).not.toContain("новых");
    expect(T.botDescription).not.toContain("GPT");
  });
  it("прочее", () => {
    expect(LOW_BALANCE).toBe(100);
    expect(MENU.image).toBe("🖼 Картинка");
    expect(T.commands.map(c => c.command)).toEqual(["start", "balance", "new", "models", "key", "delete", "privacy", "help", "about"]);
    expect(T.privacy(90)).toContain("90");
  });
});

describe("клавиатуры", () => {
  it("callback_data всех кнопок ≤ 64 байт", () => {
    const kbs = [
      favoritesKeyboard("image", ["nbpro"]), modelsKeyboard(MODELS, true), aspectsKeyboard(["3:4"]),
      durationsKeyboard([5, 10]), resultKeyboard(2_147_483_647), chatModelsKeyboard(modelsOf("text")),
      settingsKeyboard(), defaultAspectKeyboard(), deleteConfirmKeyboard(), whatToDoKeyboard(),
      topupKeyboard(), resumeKeyboard(), startKeyboard(), keyCancelKeyboard(),
    ];
    for (const kb of kbs) for (const row of kb.inline_keyboard) for (const b of row)
      if ("callback_data" in b) expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64);
  });
  it("избранные отмечены ✅", () => {
    const labels = favoritesKeyboard("image", ["nbpro"]).inline_keyboard.flat().map(b => b.text);
    expect(labels).toContain("✅ Nano Banana Pro");
  });
  it("модели и «Все модели»", () => {
    const data = modelsKeyboard(modelsOf("image"), true).inline_keyboard.flat().map(b => "callback_data" in b ? b.callback_data : "");
    expect(data).toContain("gen:m:nbpro");
    expect(data).toContain("gen:all");
    const without = modelsKeyboard(modelsOf("image"), false).inline_keyboard.flat().map(b => "callback_data" in b ? b.callback_data : "");
    expect(without).not.toContain("gen:all");
  });
  it("главное меню", () => {
    expect(mainMenu().keyboard.flat().map(b => typeof b === "string" ? b : b.text)).toEqual(Object.values(MENU));
  });
});
