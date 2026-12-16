import { describe, expect, it, vi } from "vitest";
import { byKey, type MediaModel } from "../src/catalog/models";
import { getKieKey, getUser } from "../src/db/users";
import { KieError } from "../src/kie/errors";
import { KIE_GUIDE_URL, MENU, T } from "../src/texts";
import { makeHarness, muteErrors, syncUserReads, type Harness } from "./helpers/harness";

const buttons = (p: any): string[] => p.reply_markup.inline_keyboard.flat().map((b: any) => b.callback_data);
const creates = (h: Harness) => h.kie.calls.filter((c) => c.method === "createTask");
const taskStatus = (h: Harness) => h.env.DB.prepare("SELECT status FROM tasks ORDER BY id DESC").first<string>("status");
const taskId = (h: Harness) => h.env.DB.prepare("SELECT id FROM tasks ORDER BY id DESC").first<number>("id");

async function textToImage(h: Harness): Promise<void> {
  await h.text(MENU.image);
  await h.press("gen:m:nbpro");
  await h.text("товар на белом фоне");
  await h.press("gen:a:3:4");
}

describe("генерация", () => {
  it("фото → картинка → модель → описание → формат → задача в Kie", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo({ fileId: "F1" });
    expect(h.sent().at(-1)!.payload.text).toBe(T.whatToDo);
    expect(buttons(h.sent().at(-1)!.payload)).toEqual(["gen:k:image", "gen:k:video", "gen:k:ask"]);
    await h.press("gen:k:image");
    await h.press("gen:m:nbpro");
    await h.text("товар на белом фоне");
    await h.press("gen:a:3:4");
    const create = creates(h)[0];
    expect(create.args[0]).toEqual({
      model: "nano-banana-pro",
      input: expect.objectContaining({ prompt: "товар на белом фоне", aspect_ratio: "3:4", image_input: [expect.stringMatching(/^https:/)] }),
    });
    expect(create.args[1]).toMatch(/^https:\/\/bot\.test\/kie\/callback\?t=[A-Za-z0-9_-]+$/);
    expect(h.kie.calls.find((c) => c.method === "uploadFile")).toBeTruthy();
    expect(JSON.stringify(h.kie.calls)).not.toContain("api.telegram.org");
    expect(JSON.stringify(h.kie.calls)).not.toContain(h.env.BOT_TOKEN);
    expect(h.sent().some((c) => c.payload.text === T.generating("Nano Banana Pro", (byKey("nbpro") as MediaModel).typicalSeconds))).toBe(true);
    expect((await getUser(h.env.DB, 1))!.flow).toBeNull();
    expect(await taskStatus(h)).toBe("pending");
  });

  it("выбор модели с фото: избранные с maxImages > 0 и кнопка «все модели»", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo();
    await h.press("gen:k:image");
    const m = h.sent().at(-1)!.payload;
    expect(m.text).toBe(T.chooseModel("image"));
    expect(buttons(m)).toEqual(expect.arrayContaining(["gen:m:nbpro", "gen:m:sd55", "gen:all"]));
    expect(buttons(m)).not.toContain("gen:m:gptimg2");
    await h.press("gen:all");
    expect(buttons(h.sent().at(-1)!.payload)).toContain("gen:m:gptimg2");
  });

  it("подпись к фото = описание, шаг описания пропускается", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo({ caption: "на мраморе" });
    await h.press("gen:k:image");
    await h.press("gen:m:nbpro");
    const last = h.sent().at(-1)!.payload;
    expect(last.text).toBe(T.chooseAspect);
    expect(buttons(last)).toContain("gen:a:3:4");
    await h.press("gen:a:3:4");
    expect(creates(h)[0].args[0].input.prompt).toBe("на мраморе");
  });

  it("видео: после формата — длительность", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo();
    await h.press("gen:k:video");
    await h.press("gen:m:kling");
    await h.text("плавный облёт");
    await h.press("gen:a:9:16");
    const last = h.sent().at(-1)!.payload;
    expect(last.text).toBe(T.chooseDuration);
    expect(buttons(last)).toEqual(["gen:d:5", "gen:d:10"]);
    expect(creates(h).length).toBe(0);
    await h.press("gen:d:5");
    expect(creates(h)[0].args[0].input).toEqual(expect.objectContaining({ duration: "5", aspect_ratio: "9:16", prompt: "плавный облёт" }));
  });

  it("альбом из 3 фото для модели на 1 фото → предупреждение и первое фото", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    for (const id of ["A", "B", "C"]) await h.photo({ fileId: id, mediaGroupId: "g" });
    expect(h.sent().filter((c) => c.payload.text === T.whatToDo).length).toBe(1);
    await h.press("gen:k:video");
    await h.press("gen:m:veo31");
    expect(h.sent().some((c) => c.payload.text === T.tooManyPhotos(1))).toBe(true);
    await h.text("оживи");
    await h.press("gen:a:9:16");
    await h.press("gen:d:4");
    expect(creates(h)[0].args[0].input.image_urls).toHaveLength(1);
    expect(h.kie.calls.filter((c) => c.method === "uploadFile").length).toBe(1);
  });

  it("фото файлом (png) принимается, pdf — нет, >20 МБ — нет", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.document({ mimeType: "image/png", fileName: "a.png" });
    expect(h.sent().at(-1)!.payload.text).toContain("Что сделать");
    await h.document({ mimeType: "application/pdf", fileName: "a.pdf" });
    expect(h.sent().at(-1)!.payload.text).toBe(T.unsupportedFile);
    await h.document({ mimeType: "image/jpeg", fileName: "b.jpg", fileSize: 21 * 1024 * 1024 });
    expect(h.sent().at(-1)!.payload.text).toBe(T.fileTooBig);
  });

  it("png-документ загружается в Kie как photo-0.png", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.document({ mimeType: "image/png", fileName: "a.png" });
    await h.press("gen:k:image");
    await h.press("gen:m:nbpro");
    await h.text("x");
    await h.press("gen:a:1:1");
    const up = h.kie.calls.find((c) => c.method === "uploadFile")!;
    expect(up.args[0]).toBeInstanceOf(Blob);
    expect(up.args[1]).toBe("photo-0.png");
  });

  it("текст вместо нажатия кнопки сбрасывает сценарий", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo();
    await h.press("gen:k:image");
    await h.text("как дела?");
    expect((await getUser(h.env.DB, 1))!.flow).toBeNull();
  });

  it("кнопка меню не сбрасывает чужой сценарий, а «Картинка» начинает новый без фото", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo();
    await h.press("gen:k:image");
    await h.text(MENU.balance);
    expect((await getUser(h.env.DB, 1))!.flow).not.toBeNull();
    await h.text(MENU.video);
    expect((await getUser(h.env.DB, 1))!.flow).toEqual({ step: "choose_model", kind: "video", withPhotos: false });
    expect(buttons(h.sent().at(-1)!.payload)).toEqual(expect.arrayContaining(["gen:m:veo31", "gen:m:kling"]));
  });

  it("«Спросить о фото» ждёт вопрос; текст-вопрос уходит в чат и закрывает сценарий", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo();
    await h.press("gen:k:ask");
    expect(h.sent().at(-1)!.payload.text).toBe(T.askQuestion);
    expect((await getUser(h.env.DB, 1))!.flow).toEqual({ step: "await_question", withPhotos: true });
    await h.text("что это?");
    expect(h.queued).toHaveLength(1);
    expect((await getUser(h.env.DB, 1))!.flow).toBeNull();
  });

  it("недостаточно кредитов при создании → понятный текст, задача failed, повторов нет", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    muteErrors();
    await h.onboard();
    h.kie.nextError = new KieError(402, "");
    await textToImage(h);
    expect(creates(h).length).toBe(1);
    expect(h.sent("editMessageText").at(-1)!.payload.text).toBe(T.errors.no_credits);
    expect(await taskStatus(h)).toBe("failed");
  });

  it("два почти одновременных нажатия последнего шага → одна генерация", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text(MENU.image);
    await h.press("gen:m:nbpro");
    await h.text("товар на белом фоне");
    syncUserReads(h);
    await Promise.all([h.press("gen:a:3:4"), h.press("gen:a:3:4")]);
    expect(creates(h).length).toBe(1);
    expect(h.sent().filter((c) => c.payload.text?.startsWith("⏳")).length).toBe(1);
    expect((await getUser(h.env.DB, 1))!.flow).toBeNull();
  });

  it("два почти одновременных текста на шаге описания → одна генерация", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await textToImage(h);
    await h.press(`res:edit:${await taskId(h)}`);
    syncUserReads(h);
    await Promise.all([h.text("новое описание"), h.text("новое описание")]);
    expect(creates(h).length).toBe(2);
  });

  it("прочая ошибка Kie при создании → текст с ответом Kie (экранирован), в логе код и модель, без запроса и ключа", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    h.kie.nextError = new KieError(422, "input.aspect_ratio <3:4> is invalid");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let logged = "";
    try {
      await textToImage(h);
    } finally {
      logged = JSON.stringify(log.mock.calls);
      log.mockRestore();
    }
    const text = h.sent("editMessageText").at(-1)!.payload.text;
    expect(text).toContain(T.errors.other);
    expect(text).toContain("input.aspect_ratio &lt;3:4&gt; is invalid");
    expect(logged).toContain("422");
    expect(logged).toContain("nbpro");
    expect(logged).not.toContain("товар на белом фоне");
    expect(logged).not.toContain("test-kie-key-0001");
  });

  it("фото устарели (очищены) к моменту запуска → генерации нет, просьба прислать фото снова", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo();
    await h.press("gen:k:image");
    await h.press("gen:m:nbpro");
    await h.text("товар");
    await h.env.DB.prepare("DELETE FROM pending_photos").run();
    await h.press("gen:a:3:4");
    expect(creates(h)).toHaveLength(0);
    expect(h.sent().at(-1)!.payload.text).toBe(T.photoAgain);
  });

  it("ключ не работает при создании задачи → режим ключа; новый ключ удаляется и не уходит в чат", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    muteErrors();
    await h.onboard();
    h.kie.nextError = new KieError(401, "");
    await textToImage(h);
    expect(h.sent("editMessageText").at(-1)!.payload.text).toBe(T.errors.bad_key);
    const prompt = h.sent().at(-1)!.payload;
    expect(prompt.text).toBe(T.keyInstructions);
    expect(buttons(prompt)).toEqual(["key:cancel"]);
    expect((await getUser(h.env.DB, 1))!.awaitingKey).toBe(true);
    await h.text("kie-fresh-key-0000001");
    expect(h.sent("deleteMessage")).toHaveLength(1);
    expect(h.queued).toHaveLength(0);
    expect(await getKieKey(h.env.DB, 1, h.env.ENCRYPTION_KEY)).toBe("kie-fresh-key-0000001");
  });

  it("«Ещё вариант» повторяет параметры, «Изменить запрос» спрашивает новый текст", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await textToImage(h);
    const id = await taskId(h);
    await h.press(`res:again:${id}`);
    expect(creates(h).length).toBe(2);
    expect(creates(h)[1].args[0]).toEqual(creates(h)[0].args[0]);

    const before = h.sent().length;
    await h.press(`res:edit:${id}`);
    expect(h.sent().at(-1)!.payload.text).toBe(T.askEdit);
    await h.text("новое описание");
    expect(creates(h).length).toBe(3);
    expect(creates(h)[2].args[0].input).toEqual(expect.objectContaining({ prompt: "новое описание", aspect_ratio: "3:4" }));
    expect(h.sent().slice(before).some((c) => c.payload.text === T.chooseAspect)).toBe(false);
  });

  it("res:again чужой задачи игнорируется", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.onboard(2);
    await textToImage(h);
    const id = await taskId(h);
    await h.press(`res:again:${id}`, { userId: 2 });
    await h.press(`res:edit:${id}`, { userId: 2 });
    expect(creates(h).length).toBe(1);
    expect((await getUser(h.env.DB, 2))!.flow).toBeNull();
  });

  it("модель снята в Kie → текст и выбор другой модели", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    muteErrors();
    await h.onboard();
    h.kie.nextError = new KieError(410, "");
    await textToImage(h);
    const m = h.sent("editMessageText").at(-1)!.payload;
    expect(m.text).toBe(T.errors.model_gone);
    expect(buttons(m)).not.toContain("gen:m:nbpro");
    expect(buttons(m)).toContain("gen:m:sd55");
    // кнопки рабочие: можно выбрать другую модель
    await h.press("gen:m:sd55");
    expect(h.sent().at(-1)!.payload.text).toBe(T.chooseAspect);
  });

  it("сбой записи в БД после успешного createTask → задача не failed, пользователю об ошибке не говорим", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await h.env.DB.prepare(
      "CREATE TRIGGER block_pending BEFORE UPDATE ON tasks WHEN NEW.status = 'pending' BEGIN SELECT RAISE(ABORT, 'boom'); END",
    ).run();
    try {
      await textToImage(h);
    } finally {
      await h.env.DB.prepare("DROP TRIGGER block_pending").run();
      log.mockRestore();
    }
    expect(creates(h).length).toBe(1);
    expect(await taskStatus(h)).not.toBe("failed");
    expect(h.sent("editMessageText").length).toBe(0);
    expect(h.sent().some((c) => c.payload.text === T.errors.other)).toBe(false);
  });

  it("не-Kie сбой до createTask (скачивание файла) → failed, T.errors.other, createTask не вызван", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    h.deps.fetchFn = (async () => new Response("", { status: 500 })) as typeof fetch;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await h.photo();
    await h.press("gen:k:image");
    await h.press("gen:m:nbpro");
    await h.text("x");
    await h.press("gen:a:1:1");
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls)).not.toContain(h.env.BOT_TOKEN);
    log.mockRestore();
    expect(creates(h).length).toBe(0);
    expect(await taskStatus(h)).toBe("failed");
    expect(h.sent("editMessageText").at(-1)!.payload.text).toBe(T.errors.other);
  });
});

describe("фото в активном сценарии", () => {
  it("await_prompt + фото с подписью + модель с фото → генерация с фото и подписью", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text(MENU.image);
    await h.press("gen:m:nbpro");
    await h.photo({ fileId: "F9", caption: "убери девушку" });
    expect(h.sent().some((c) => c.payload.text === T.whatToDo)).toBe(false);
    await h.press("gen:a:3:4");
    const create = creates(h)[0];
    expect(create.args[0].input.prompt).toBe("убери девушку");
    expect(create.args[0].input.image_input).toHaveLength(1);
    expect(h.sent().some((c) => c.payload.text === T.whatToDo)).toBe(false);
  });

  it("подпись фото важнее прежнего описания", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text(MENU.image);
    await h.press("gen:m:nbpro");
    await h.text("старое");
    await h.photo({ caption: "новое" });
    await h.press("gen:a:3:4");
    expect(creates(h)[0].args[0].input.prompt).toBe("новое");
  });

  it("фото без подписи при старом описании (choose_aspect) → просьба описать, старое описание не используется", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text(MENU.image);
    await h.press("gen:m:nbpro");
    await h.text("старое");
    await h.photo({ fileId: "F5" });
    expect(h.sent().at(-1)!.payload.text).toBe(T.askPromptPhoto);
    await h.press("gen:a:3:4");
    expect(creates(h)).toHaveLength(0);
    await h.text("свежее");
    await h.press("gen:a:3:4");
    expect(creates(h)[0].args[0].input.prompt).toBe("свежее");
  });

  it("альбом из 2 фото с подписью на первом при полном сценарии → без автозапуска, модели, потом оба фото", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text(MENU.image);
    await h.press("gen:m:nbpro");
    await h.text("старое");
    await h.press("gen:a:3:4");
    await h.press("res:edit:" + (await taskId(h)));
    await h.photo({ fileId: "A1", caption: "альбом", mediaGroupId: "g1" });
    expect(creates(h)).toHaveLength(1);
    expect(h.sent().at(-1)!.payload.text).toBe(T.chooseModel("image"));
    await h.photo({ fileId: "A2", mediaGroupId: "g1" });
    await h.press("gen:m:nbpro");
    expect(creates(h)).toHaveLength(2);
    expect(creates(h)[1].args[0].input.prompt).toBe("альбом");
    expect(creates(h)[1].args[0].input.image_input).toHaveLength(2);
  });

  it("альбом с подписью на втором фото → после выбора модели описание = эта подпись", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text(MENU.image);
    await h.press("gen:m:nbpro");
    await h.photo({ fileId: "B1", mediaGroupId: "g2" });
    await h.photo({ fileId: "B2", caption: "вторая", mediaGroupId: "g2" });
    await h.press("gen:m:nbpro");
    await h.press("gen:a:3:4");
    expect(creates(h)[0].args[0].input.prompt).toBe("вторая");
  });

  it("await_prompt + фото с подписью + модель без фото → показаны модели с фото, описание сохранено", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    const flux = byKey("flux2p") as MediaModel;
    const saved = flux.maxImages;
    flux.maxImages = 0;
    try {
      await h.text(MENU.image);
      await h.press("gen:all");
      await h.press("gen:m:flux2p");
      await h.photo({ caption: "убери девушку" });
      const m = h.sent().at(-1)!.payload;
      expect(m.text).toBe(T.chooseModel("image"));
      expect(buttons(m)).toContain("gen:m:nbpro");
      expect(buttons(m)).not.toContain("gen:m:flux2p");
      const flow = (await getUser(h.env.DB, 1))!.flow!;
      expect(flow).toMatchObject({ step: "choose_model", kind: "image", withPhotos: true, prompt: "убери девушку" });
      expect(flow.modelKey).toBeUndefined();
    } finally {
      flux.maxImages = saved;
    }
  });

  it("await_prompt + фото без подписи → просьба описать, withPhotos: true", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.text(MENU.image);
    await h.press("gen:m:nbpro");
    await h.photo({ fileId: "F2" });
    expect(h.sent().at(-1)!.payload.text).toBe(T.askPromptPhoto);
    expect((await getUser(h.env.DB, 1))!.flow).toMatchObject({ step: "await_prompt", withPhotos: true, modelKey: "nbpro" });
    await h.text("сделай ярче");
    await h.press("gen:a:3:4");
    expect(creates(h)[0].args[0].input.image_input).toHaveLength(1);
  });

  it("без активного сценария фото → «Что сделать с фото?»", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo({ caption: "x" });
    expect(h.sent().at(-1)!.payload.text).toBe(T.whatToDo);
  });
});

describe("тексты", () => {
  it("инструкция по ключу: любой IP и ссылка на гайд; bad_key подсказывает про IP", () => {
    expect(T.keyInstructions).toContain("Разрешить любой IP");
    expect(T.keyInstructions).toContain(KIE_GUIDE_URL);
    expect(T.errors.bad_key).toContain("Разрешить любой IP");
    expect(T.finish).not.toContain("фото товара");
    expect(T.finish).toContain(MENU.image);
  });
});
