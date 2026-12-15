import { buildTaskBody, byKey, modelsOf, type AnyModel, type MediaModel } from "../catalog/models";
import { modelsKeyboard } from "../bot/keyboards";
import type { JobDeps } from "../bot/context";
import { askNewKey, needsNewKey } from "../bot/onboarding";
import { randomToken } from "../crypto";
import { setPendingPhotos } from "../db/photos";
import { insertTask, setTaskCreated, setTaskStatus } from "../db/tasks";
import { getKieKey, getUser, updateUser } from "../db/users";
import type { Env } from "../env";
import { classifyKieError, KieError } from "../kie/errors";
import { T } from "../texts";
import type { GenParams } from "../types";

const HTML = { parse_mode: "HTML" as const };
const isMedia = (m: AnyModel | undefined): m is MediaModel => !!m && m.category !== "text";

/** Создаёт задачу в Kie. Возвращает id строки задачи; ошибки Kie показывает пользователю, без повторов. */
export async function startGeneration(
  deps: JobDeps,
  env: Env,
  who: { telegramId: number; chatId: number },
  params: GenParams,
): Promise<number> {
  const model = byKey(params.modelKey);
  if (!isMedia(model)) throw new Error("unknown media model");
  const apiKey = await getKieKey(env.DB, who.telegramId, env.ENCRYPTION_KEY);
  if (!apiKey) throw new Error("no kie key");

  // сообщение «Генерирую…» шлём до записи в БД: если Telegram отказал, строки в `creating` не остаётся
  const status = await deps.api.sendMessage(who.chatId, T.generating(model.title, model.typicalSeconds), HTML);
  const token = randomToken();
  const id = await insertTask(env.DB, {
    telegramId: who.telegramId, chatId: who.chatId, kind: params.kind, modelKey: model.key, params,
    callbackToken: token, now: deps.now(),
  });

  let kieTaskId: string;
  try {
    const kie = deps.kie(apiKey);
    const urls: string[] = [];
    for (const [i, photo] of params.photos.slice(0, model.maxImages).entries()) {
      const file = await deps.api.getFile(photo.fileId);
      const res = await deps.fetchFn(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${file.file_path}`);
      if (!res.ok) throw new Error(`telegram file download failed: ${res.status}`);
      urls.push(await kie.uploadFile(await res.blob(), `photo-${i}.${photo.ext}`));
    }
    kieTaskId = await kie.createTask(
      buildTaskBody(model, params, urls), `${deps.workerUrl}/kie/callback?t=${token}`, model.createPath,
    );
  } catch (e) {
    const kind = classifyKieError(e);
    // в лог — только код Kie и модель: без ключа, описания и ссылок на файлы
    if (e instanceof KieError) console.error(`generation failed: kie code ${e.code}, model ${model.key}`);
    else console.error("generation failed:", e instanceof Error ? e.message : "unknown");
    await setTaskStatus(env.DB, id, "failed", deps.now());
    let replyMarkup;
    if (kind === "model_gone") {
      replyMarkup = await offerOtherModels(env, who.telegramId, model, params);
    }
    const text = T.kieError(kind, e instanceof KieError ? e.message : undefined);
    await deps.api.editMessageText(who.chatId, status.message_id, text, {
      ...HTML, ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    if (needsNewKey(kind)) await askNewKey(env.DB, deps.api, who.telegramId, who.chatId);
    return id;
  }

  // Kie уже принял (и оплатил) задачу: сбой записи в БД не должен помечать её failed
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await setTaskCreated(env.DB, id, kieTaskId, status.message_id, deps.now());
      break;
    } catch (e) {
      console.error("setTaskCreated failed:", e instanceof Error ? e.message : "unknown");
    }
  }
  return id;
}

/** Модель снята: готовим выбор другой той же категории и возвращаем пользователя на этот шаг. */
async function offerOtherModels(env: Env, telegramId: number, gone: MediaModel, params: GenParams) {
  const user = await getUser(env.DB, telegramId);
  const withPhotos = params.photos.length > 0;
  const usable = (m: AnyModel): m is MediaModel =>
    isMedia(m) && m.key !== gone.key && (!withPhotos || m.maxImages > 0);
  const all = modelsOf(gone.category).filter(usable);
  const favorites = all.filter((m) => user?.favorites.includes(m.key));
  await setPendingPhotos(env.DB, telegramId, params.photos, Date.now());
  await updateUser(env.DB, telegramId, {
    flow: { step: "choose_model", kind: params.kind, prompt: params.prompt, withPhotos },
  });
  return modelsKeyboard(favorites.length ? favorites : all, false);
}
