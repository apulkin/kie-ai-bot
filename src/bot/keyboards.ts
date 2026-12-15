import { InlineKeyboard, Keyboard } from "grammy";
import { KIE_TOPUP_URL, MENU, T } from "../texts";
import { modelsOf, type AnyModel } from "../catalog/models";

const ASPECTS = ["3:4", "1:1", "9:16", "4:3", "16:9"];

export function mainMenu(): Keyboard {
  return new Keyboard()
    .text(MENU.image).text(MENU.video).text(MENU.chat).row()
    .text(MENU.balance).text(MENU.settings)
    .resized().persistent();
}

/** Экран выбора избранных: ✅ у отмеченных; «Далее →» на картинках и видео, «Готово» на последнем экране (текст). */
export function favoritesKeyboard(category: "image" | "video" | "text", favorites: string[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const m of modelsOf(category)) {
    kb.text(`${favorites.includes(m.key) ? "✅ " : ""}${m.title}`, `fav:t:${m.key}`).row();
  }
  return kb.text(category === "text" ? T.btn.done : T.btn.next, `fav:n:${category}`);
}

export function modelsKeyboard(models: AnyModel[], withAll: boolean): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const m of models) kb.text(m.title, `gen:m:${m.key}`).row();
  if (withAll) kb.text(T.btn.allModels, "gen:all");
  return kb;
}

export function aspectsKeyboard(aspects: string[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const a of aspects) kb.text(a, `gen:a:${a}`);
  return kb;
}

export function durationsKeyboard(durations: number[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const d of durations) kb.text(`${d} сек`, `gen:d:${d}`);
  return kb;
}

export function resultKeyboard(taskId: number): InlineKeyboard {
  return new InlineKeyboard().text(T.btn.again, `res:again:${taskId}`).text(T.btn.edit, `res:edit:${taskId}`);
}

export function retryKeyboard(taskId: number): InlineKeyboard {
  return new InlineKeyboard().text(T.btn.retry, `res:again:${taskId}`);
}

export function chatModelsKeyboard(models: AnyModel[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const m of models) kb.text(m.title, `chat:m:${m.key}`).row();
  return kb.text(T.btn.newDialog, "chat:new");
}

export function settingsKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("🔑 Сменить ключ", "set:key").row()
    .text("⭐ Избранные модели", "set:fav").row()
    .text("📐 Формат по умолчанию", "set:ar").row()
    .text("🗑 Удалить мои данные", "set:del");
}

export function defaultAspectKeyboard(): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const a of ASPECTS) kb.text(a, `set:ar:${a}`);
  return kb;
}

export function deleteConfirmKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text(T.btn.yes, "del:yes").text(T.btn.no, "del:no");
}

export function whatToDoKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text(MENU.image, "gen:k:image").text(MENU.video, "gen:k:video").row()
    .text("💬 Спросить о фото", "gen:k:ask");
}

export function topupKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .url(T.btn.topupLink, KIE_TOPUP_URL).row()
    .text(T.btn.topped, "ob:topped").row()
    .text(T.btn.skip, "ob:skip");
}

export function resumeKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text(T.btn.resume, "ob:resume");
}

/** Под просьбой прислать ключ: выйти из режима ввода ключа. */
export function keyCancelKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text(T.btn.cancel, "key:cancel");
}

export function startKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text(T.btn.start, "ob:start");
}
