import type { Bot } from "grammy";
import { byKey, isHidden, modelsOf, orderedAspects, type AnyModel, type MediaModel } from "../catalog/models";
import { nextStep } from "../catalog/flow";
import { clearPendingPhotos, addPendingPhoto, getPendingPhotos, setPendingPhotos } from "../db/photos";
import { getTaskRow } from "../db/tasks";
import { takeFlow, updateUser } from "../db/users";
import { startGeneration } from "../jobs/start-generation";
import { MENU, T } from "../texts";
import type { Flow, GenParams, Kind, PhotoRef } from "../types";
import { askAboutPhoto } from "./chat-mode";
import type { MyContext } from "./context";
import { aspectsKeyboard, durationsKeyboard, modelsKeyboard, whatToDoKeyboard } from "./keyboards";
import { requireReady } from "./onboarding";

const HTML = { parse_mode: "HTML" as const };
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const DOC_EXT: Record<string, PhotoRef["ext"]> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MENU_TEXTS = new Set<string>(Object.values(MENU));
const isMedia = (m: AnyModel | undefined): m is MediaModel => !!m && m.category !== "text";

export function isFlowAwaitingText(flow: Flow | null): boolean {
  return flow?.step === "await_prompt" || flow?.step === "await_question";
}

const saveFlow = (ctx: MyContext, flow: Flow | null) => updateUser(ctx.env.DB, ctx.user.telegramId, { flow });

async function showModels(ctx: MyContext, kind: Kind, withPhotos: boolean, all: boolean): Promise<void> {
  const usable = modelsOf(kind).filter((m) => isMedia(m) && (!withPhotos || m.maxImages > 0));
  const favorites = usable.filter((m) => ctx.user.favorites.includes(m.key));
  const list = all || !favorites.length ? usable : favorites;
  await ctx.reply(T.chooseModel(kind), {
    ...HTML, reply_markup: modelsKeyboard(list, list.length < usable.length),
  });
}

/** Определяет следующий шаг по flow и показывает его; на "start" запускает генерацию. */
async function advance(ctx: MyContext, flow: Flow): Promise<void> {
  const model = flow.modelKey ? byKey(flow.modelKey) : undefined;
  const media = isMedia(model) ? model : undefined;
  const step = nextStep(flow, media);
  if (step === "start") {
    await startFromFlow(ctx, flow, media!);
    return;
  }
  await saveFlow(ctx, { ...flow, step });
  switch (step) {
    case "await_prompt":
      await ctx.reply(T.askPrompt, HTML);
      break;
    case "choose_aspect":
      await ctx.reply(T.chooseAspect, {
        ...HTML, reply_markup: aspectsKeyboard(orderedAspects(media!, ctx.user.settings.defaultAspect)),
      });
      break;
    case "choose_duration":
      await ctx.reply(T.chooseDuration, { ...HTML, reply_markup: durationsKeyboard(media!.durations!) });
      break;
    default:
      break;
  }
}

async function startFromFlow(ctx: MyContext, flow: Flow, model: MediaModel): Promise<void> {
  const id = ctx.user.telegramId;
  const photos: PhotoRef[] = flow.withPhotos
    ? (await getPendingPhotos(ctx.env.DB, id)).slice(0, model.maxImages).map(({ fileId, ext }) => ({ fileId, ext }))
    : [];
  const params: GenParams = {
    kind: flow.kind!, modelKey: model.key, prompt: flow.prompt ?? "", aspect: flow.aspect!,
    ...(flow.duration !== undefined ? { duration: flow.duration } : {}), photos,
  };
  // снятие сценария — замок: запускает только тот update, который снял именно прочитанный flow
  if (!(await takeFlow(ctx.env.DB, id, ctx.user.flowRaw))) return;
  if (flow.withPhotos && photos.length === 0) {
    // фото успели удалить (ночная очистка): без них модель сделала бы картинку не с этим товаром
    await ctx.reply(T.photoAgain, HTML);
    return;
  }
  await clearPendingPhotos(ctx.env.DB, id);
  await startGeneration({ ...ctx.deps, api: ctx.api }, ctx.env, { telegramId: id, chatId: ctx.chat!.id }, params);
}

async function intake(ctx: MyContext, fileId: string, ext: PhotoRef["ext"]): Promise<void> {
  const { firstInGroup } = await addPendingPhoto(ctx.env.DB, {
    telegramId: ctx.user.telegramId, fileId, ext, mediaGroupId: ctx.msg?.media_group_id ?? null,
    caption: ctx.msg?.caption ?? null, now: ctx.deps.now(),
  });
  if (!firstInGroup) return;
  const flow = ctx.user.flow;
  if (flow?.kind) {
    await joinFlow(ctx, flow);
    return;
  }
  await saveFlow(ctx, { step: "choose_kind", withPhotos: true });
  await ctx.reply(T.whatToDo, { ...HTML, reply_markup: whatToDoKeyboard() });
}

/** Фото в активном сценарии картинки/видео: дополняет его, а не начинает заново. */
async function joinFlow(ctx: MyContext, flow: Flow): Promise<void> {
  const caption = ctx.msg?.caption?.trim();
  // описание берём только из подписи этого фото: прежнее пользователь мог не видеть
  const { prompt: _old, ...rest } = flow;
  const next: Flow = { ...rest, withPhotos: true, ...(caption ? { prompt: caption } : {}) };
  const model = flow.modelKey ? byKey(flow.modelKey) : undefined;
  // альбом: остальные фото ещё не сохранены, поэтому сами не запускаем — запуск только по кнопке модели
  const album = !!ctx.msg?.media_group_id;
  if (album || !isMedia(model) || model.maxImages <= 0) {
    delete next.modelKey;
    await saveFlow(ctx, { ...next, step: "choose_model" });
    await showModels(ctx, flow.kind!, true, false);
    return;
  }
  if (next.prompt === undefined) {
    await saveFlow(ctx, { ...next, step: "await_prompt" });
    await ctx.reply(T.askPromptPhoto, HTML);
    return;
  }
  await advance(ctx, next);
}

async function startMenuFlow(ctx: MyContext, kind: Kind): Promise<void> {
  if (!(await requireReady(ctx))) return;
  await clearPendingPhotos(ctx.env.DB, ctx.user.telegramId);
  await saveFlow(ctx, { step: "choose_model", kind, withPhotos: false });
  await showModels(ctx, kind, false, false);
}

export function registerGeneration(bot: Bot<MyContext>): void {
  bot.on("message:photo", async (ctx) => {
    if (!(await requireReady(ctx))) return;
    const biggest = ctx.msg.photo.at(-1)!;
    await intake(ctx, biggest.file_id, "jpg");
  });

  bot.on("message:document", async (ctx) => {
    if (!(await requireReady(ctx))) return;
    const doc = ctx.msg.document;
    const ext = DOC_EXT[doc.mime_type ?? ""];
    if (!ext) return void (await ctx.reply(T.unsupportedFile, HTML));
    if ((doc.file_size ?? 0) > MAX_FILE_BYTES) return void (await ctx.reply(T.fileTooBig, HTML));
    await intake(ctx, doc.file_id, ext);
  });

  bot.hears(MENU.image, (ctx) => startMenuFlow(ctx, "image"));
  bot.hears(MENU.video, (ctx) => startMenuFlow(ctx, "video"));

  bot.callbackQuery(/^gen:k:(image|video)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!(await requireReady(ctx))) return;
    const kind = ctx.match[1] as Kind;
    const withPhotos = (await getPendingPhotos(ctx.env.DB, ctx.user.telegramId)).length > 0;
    await saveFlow(ctx, { step: "choose_model", kind, withPhotos });
    await showModels(ctx, kind, withPhotos, false);
  });

  bot.callbackQuery("gen:k:ask", async (ctx) => {
    await ctx.answerCallbackQuery();
    if (!(await requireReady(ctx))) return;
    const photos = await getPendingPhotos(ctx.env.DB, ctx.user.telegramId);
    const captioned = photos.find((p) => p.caption);
    if (photos.length && captioned) {
      await askAboutPhoto(ctx, captioned.caption!, { fileId: photos[0].fileId, ext: photos[0].ext });
      return;
    }
    await saveFlow(ctx, { step: "await_question", withPhotos: true });
    await ctx.reply(T.askQuestion, HTML);
  });

  bot.callbackQuery("gen:all", async (ctx) => {
    await ctx.answerCallbackQuery();
    const flow = ctx.user.flow;
    if (flow?.step !== "choose_model" || !flow.kind) return;
    await showModels(ctx, flow.kind, flow.withPhotos, true);
  });

  bot.callbackQuery(/^gen:m:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const flow = ctx.user.flow;
    const model = byKey(ctx.match[1]);
    if (flow?.step !== "choose_model" || !isMedia(model) || isHidden(model) || model.category !== flow.kind) return;
    const next: Flow = { ...flow, modelKey: model.key };
    // формат и длительность прежней модели могут не подойти новой
    if (next.aspect && !model.aspects.includes(next.aspect)) delete next.aspect;
    if (next.duration !== undefined && !model.durations?.includes(next.duration)) delete next.duration;
    if (flow.withPhotos) {
      const photos = await getPendingPhotos(ctx.env.DB, ctx.user.telegramId);
      if (model.maxImages > 0 && photos.length > model.maxImages) {
        await ctx.reply(T.tooManyPhotos(model.maxImages), HTML);
      }
      const caption = photos.find((p) => p.caption)?.caption;
      if (!next.prompt && caption) next.prompt = caption;
    }
    await advance(ctx, next);
  });

  bot.callbackQuery(/^gen:a:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const flow = ctx.user.flow;
    const model = flow?.modelKey ? byKey(flow.modelKey) : undefined;
    if (flow?.step !== "choose_aspect" || !isMedia(model) || !model.aspects.includes(ctx.match[1])) return;
    await advance(ctx, { ...flow, aspect: ctx.match[1] });
  });

  bot.callbackQuery(/^gen:d:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const flow = ctx.user.flow;
    const model = flow?.modelKey ? byKey(flow.modelKey) : undefined;
    const sec = Number(ctx.match[1]);
    if (flow?.step !== "choose_duration" || !isMedia(model) || !model.durations?.includes(sec)) return;
    await advance(ctx, { ...flow, duration: sec });
  });

  bot.callbackQuery(/^res:(again|edit):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const task = await getTaskRow(ctx.env.DB, Number(ctx.match[2]));
    if (!task || task.telegramId !== ctx.user.telegramId) return;
    if (!(await requireReady(ctx))) return;
    const p = task.params;
    if (ctx.match[1] === "again") {
      await startGeneration({ ...ctx.deps, api: ctx.api }, ctx.env, { telegramId: task.telegramId, chatId: ctx.chat?.id ?? task.chatId }, p);
      return;
    }
    await setPendingPhotos(ctx.env.DB, task.telegramId, p.photos, ctx.deps.now());
    await saveFlow(ctx, {
      step: "await_prompt", kind: p.kind, modelKey: p.modelKey, aspect: p.aspect,
      ...(p.duration !== undefined ? { duration: p.duration } : {}), withPhotos: p.photos.length > 0,
    });
    await ctx.reply(T.askEdit, HTML);
  });

  bot.on("message:text", async (ctx, next) => {
    const text = ctx.msg.text;
    const flow = ctx.user.flow;
    if (!flow || text.startsWith("/") || MENU_TEXTS.has(text)) return next();
    if (flow.step === "await_prompt") {
      await advance(ctx, { ...flow, prompt: text });
      return;
    }
    if (flow.step === "await_question") return next();   // вопрос о фото обрабатывает чат
    await saveFlow(ctx, null);
    ctx.user.flow = null;
    return next();
  });
}
