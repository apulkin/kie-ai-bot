import { describe, expect, it, vi } from "vitest";
import { runChatJob } from "../src/bot/chat-mode";
import { getHistory } from "../src/db/chat";
import { getKieKey, getUser, updateUser } from "../src/db/users";
import { KieError } from "../src/kie/errors";
import { MENU, T } from "../src/texts";
import { failOn, makeHarness, muteErrors, type Harness } from "./helpers/harness";

const chatCalls = (h: Harness) => h.kie.calls.filter((c) => c.method === "chat");
const run = (h: Harness, i = 0) => runChatJob(h.jobDeps, h.env, h.queued[i]);

describe("чат с текстовыми моделями", () => {
  it("текст уходит в очередь, ответ модели приходит с расходом", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("Придумай заголовок для карточки");
    expect(h.queued).toHaveLength(1);
    expect(h.sent().at(-1)!.payload.text).toBe(T.thinking);
    h.kie.chatReply = { text: "Вот заголовок", credits: 3 };
    await run(h);
    expect(h.sent().at(-1)!.payload.text).toBe("Вот заголовок\n\n— списано 3 кр.");
    expect(h.sent().at(-1)!.payload.parse_mode).toBeUndefined();
    expect(h.sent("deleteMessage")).toHaveLength(1);
  });

  it("без расхода строки «списано» нет", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("привет");
    await run(h);
    expect(h.sent().at(-1)!.payload.text).toBe("ответ");
  });

  it("история: модель получает предыдущие сообщения, /new очищает", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    for (const [i, q] of ["один", "два", "три"].entries()) {
      h.kie.chatReply = { text: `ответ ${q}` };
      await h.text(q);
      await run(h, i);
    }
    const third = chatCalls(h)[2].args[1];
    expect(third).toEqual([
      { role: "user", content: "один" }, { role: "assistant", content: "ответ один" },
      { role: "user", content: "два" }, { role: "assistant", content: "ответ два" },
      { role: "user", content: "три" },
    ]);
    expect(chatCalls(h)[2].args[2]).toContain("Отвечай на языке пользователя");
    await h.text("/new");
    expect(h.sent().at(-1)!.payload.text).toBe(T.newDialog);
    expect(await getHistory(h.env.DB, 1)).toEqual([]);
    await h.text("четыре");
    await run(h, 3);
    expect(chatCalls(h)[3].args[1]).toEqual([{ role: "user", content: "четыре" }]);
  });

  it("chat:new очищает историю; chat:m:<key> выбирает модель", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("привет");
    await run(h);
    await h.press("chat:new");
    expect(await getHistory(h.env.DB, 1)).toEqual([]);
    await h.press("chat:m:opus");
    expect((await getUser(h.env.DB, 1))!.chatModel).toBe("opus");
    await h.text("ещё");
    await run(h, 1);
    expect(chatCalls(h)[1].args[0].key).toBe("opus");
  });

  it("кнопка «Чат» показывает модель и избранные", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text(MENU.chat);
    const p = h.sent().at(-1)!.payload;
    expect(p.text).toBe(T.chatMode("Claude Sonnet 5.5"));
    const data = p.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
    expect(data).toContain("chat:m:sonnet");
    expect(data.at(-1)).toBe("chat:new");
    expect(h.queued).toHaveLength(0);
  });

  it("длинный ответ делится на части ≤ 4096", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("напиши много");
    h.kie.chatReply = { text: "а".repeat(9000) };
    const before = h.sent().length;
    await run(h);
    const parts = h.sent().slice(before);
    expect(parts).toHaveLength(3);
    for (const c of parts) expect(c.payload.text.length).toBeLessThanOrEqual(4096);
  });

  it("текст во время выбора модели уходит в чат", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo({ fileId: "F1" });
    await h.press("gen:k:image");
    await h.text("как дела?");
    expect(h.queued).toHaveLength(1);
    expect(h.queued[0].text).toBe("как дела?");
    expect((await getUser(h.env.DB, 1))!.flow).toBeNull();
  });

  it("в ожидании ключа текст в чат не уходит, а команда проходит", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await updateUser(h.env.DB, 1, { awaitingKey: true });
    await h.text("просто вопрос");
    expect(h.queued).toHaveLength(0);
    expect(h.sent("deleteMessage")).toHaveLength(1);
    expect(h.sent().at(-1)!.payload.text).toBe(T.keyBadFormat);
    await h.text("/help");
    expect(h.queued).toHaveLength(0);
    expect(h.sent().at(-1)!.payload.text).toBe(T.help);
  });

  it("ключ не работает в чате → режим ключа; новый ключ удаляется и не уходит в очередь", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    muteErrors();
    await h.onboard();
    await h.text("привет");
    h.kie.nextError = new KieError(401, "revoked");
    await run(h);
    expect(h.sent("editMessageText").at(-1)!.payload.text).toBe(T.errors.bad_key);
    const prompt = h.sent().at(-1)!.payload;
    expect(prompt.text).toBe(T.keyInstructions);
    expect(prompt.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data)).toEqual(["key:cancel"]);
    expect((await getUser(h.env.DB, 1))!.awaitingKey).toBe(true);
    await h.text("kie-fresh-key-0000001");
    expect(h.queued).toHaveLength(1);
    expect(h.sent("deleteMessage")).toHaveLength(1);
    expect(await getKieKey(h.env.DB, 1, h.env.ENCRYPTION_KEY)).toBe("kie-fresh-key-0000001");
  });

  it("лимит ключа (433) в чате → тоже режим ключа", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    muteErrors();
    await h.onboard();
    await h.text("привет");
    h.kie.nextError = new KieError(433, "limit");
    await run(h);
    expect(h.sent("editMessageText").at(-1)!.payload.text).toBe(T.errors.key_limit);
    expect(h.sent().at(-1)!.payload.text).toBe(T.keyInstructions);
    expect((await getUser(h.env.DB, 1))!.awaitingKey).toBe(true);
  });

  it("«Спросить о фото» с подписью → в чат уходит фото, модель с vision", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo({ fileId: "F9", caption: "что за ткань?" });
    await h.press("gen:k:ask");
    expect(h.queued).toHaveLength(1);
    expect(h.queued[0]).toMatchObject({ text: "что за ткань?", photo: { fileId: "F9", ext: "jpg" } });
    expect((await getUser(h.env.DB, 1))!.flow).toBeNull();
    await run(h);
    expect(h.kie.calls.some((c) => c.method === "uploadFile")).toBe(true);
    const [model, messages] = chatCalls(h)[0].args;
    expect(model.vision).toBe(true);
    expect(messages.at(-1).content).toEqual([
      { type: "text", text: "что за ткань?" },
      { type: "image", url: expect.stringMatching(/^https:\/\/kie\.test\/upload\//) },
    ]);
    expect(JSON.stringify(h.kie.calls)).not.toContain("api.telegram.org");
    expect((await getHistory(h.env.DB, 1))[0]).toEqual({ role: "user", content: "[фото] что за ткань?" });
  });

  it("«Спросить о фото» без подписи → вопрос текстом → в чат с фото", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo({ fileId: "F7" });
    await h.press("gen:k:ask");
    expect(h.sent().at(-1)!.payload.text).toBe(T.askQuestion);
    expect(h.queued).toHaveLength(0);
    await h.text("что на фото?");
    expect(h.queued[0]).toMatchObject({ text: "что на фото?", photo: { fileId: "F7" } });
    expect((await getUser(h.env.DB, 1))!.flow).toBeNull();
  });

  it("ошибка модели → понятный текст, без повтора", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    muteErrors();
    await h.onboard();
    await h.text("привет");
    h.kie.nextError = new KieError(402, "no credits");
    await run(h);
    expect(chatCalls(h)).toHaveLength(1);
    const edit = h.sent("editMessageText").at(-1)!.payload;
    expect(edit.text).toBe(T.errors.no_credits);
    expect(edit.message_id).toBe(h.queued[0].thinkingMessageId);
    expect(await getHistory(h.env.DB, 1)).toEqual([]);
  });

  it("оплаченный ответ: сначала ответ, потом удаление «Думаю…»", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("привет");
    h.kie.chatReply = { text: "Вот ответ", credits: 2 };
    await run(h);
    const iReply = h.calls.findIndex((c) => c.method === "sendMessage" && c.payload.text?.startsWith("Вот ответ"));
    const iDelete = h.calls.findIndex((c) => c.method === "deleteMessage");
    expect(iReply).toBeGreaterThan(-1);
    expect(iDelete).toBeGreaterThan(iReply);
    expect(h.calls[iDelete].payload.message_id).toBe(h.queued[0].thinkingMessageId);
  });

  it("сбой записи истории после оплаченного ответа → ответ всё равно доставлен", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("привет");
    h.kie.chatReply = { text: "Вот ответ" };
    await h.env.DB.prepare(
      "CREATE TRIGGER block_chat BEFORE INSERT ON chat_messages BEGIN SELECT RAISE(ABORT, 'boom'); END",
    ).run();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await run(h);
    } finally {
      await h.env.DB.prepare("DROP TRIGGER block_chat").run();
      log.mockRestore();
    }
    expect(h.sent().some((c) => c.payload.text === "Вот ответ")).toBe(true);
    expect(h.sent("deleteMessage")).toHaveLength(1);
  });

  it("первая отправка ответа не удалась → ответ правкой «Думаю…», её не удаляем", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("привет");
    h.kie.chatReply = { text: "Вот ответ" };
    failOn(h, "sendMessage");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await run(h);
    } finally {
      log.mockRestore();
    }
    const edit = h.sent("editMessageText").at(-1)!.payload;
    expect(edit).toMatchObject({ message_id: h.queued[0].thinkingMessageId, text: "Вот ответ" });
    expect(edit.parse_mode).toBeUndefined();
    expect(h.sent("deleteMessage")).toHaveLength(0);
    expect((await getHistory(h.env.DB, 1)).at(-1)).toEqual({ role: "assistant", content: "Вот ответ" });
  });

  it("одна часть длинного ответа не ушла → остальные части всё равно отправлены", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("напиши много");
    h.kie.chatReply = { text: "а".repeat(9000) };
    const before = h.sent().length;
    failOn(h, "sendMessage", 2, 1);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await run(h);
    } finally {
      log.mockRestore();
    }
    expect(h.sent().slice(before)).toHaveLength(2);
    expect(h.sent("deleteMessage")).toHaveLength(1);
  });

  it("прочая ошибка Kie в чате → текст с ответом Kie, в логе код и модель, без вопроса", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text("секретный вопрос");
    h.kie.nextError = new KieError(500, "model is overloaded");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let logged = "";
    try {
      await run(h);
    } finally {
      logged = JSON.stringify(log.mock.calls);
      log.mockRestore();
    }
    expect(h.sent("editMessageText").at(-1)!.payload.text).toBe(T.kieError("other", "model is overloaded"));
    expect(logged).toContain("500");
    expect(logged).toContain("sonnet");
    expect(logged).not.toContain("секретный вопрос");
  });

  it("очередь переполнена → обработка через waitUntil", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" }, { enqueueFails: true });
    muteErrors();
    await h.onboard();
    await h.text("привет");
    expect(h.queued).toHaveLength(0);
    await h.flush();
    expect(h.sent().at(-1)!.payload.text).toBe("ответ");
  });
});
