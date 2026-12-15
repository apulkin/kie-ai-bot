export type Kind = "image" | "video";
export type Onboarding = "new" | "key" | "topup" | "favorites" | "done";
export type Step = "choose_kind" | "choose_model" | "await_prompt" | "await_question" | "choose_aspect" | "choose_duration";
export interface Flow { step: Step; kind?: Kind; modelKey?: string; prompt?: string; aspect?: string; duration?: number; withPhotos: boolean; }
export interface PhotoRef { fileId: string; ext: "jpg" | "png" | "webp"; }
export interface GenParams { kind: Kind; modelKey: string; prompt: string; aspect: string; duration?: number; photos: PhotoRef[]; }
export interface UserRow {
  telegramId: number; chatId: number; kieKeyEnc: string | null; onboarding: Onboarding; awaitingKey: boolean;
  favorites: string[]; settings: { defaultAspect?: string }; chatModel: string | null; flow: Flow | null;
  flowRaw: string | null;   // flow как строка из БД — для условного снятия (takeFlow)
  createdAt: number; lastSeenAt: number;
}
// expired — бот перестал ждать (60 мин), но поздний результат от Kie ещё доставит по уведомлению
export type TaskStatus = "creating" | "pending" | "delivering" | "delivered" | "failed" | "expired";
export interface TaskRow {
  id: number; telegramId: number; chatId: number; kind: Kind; modelKey: string; params: GenParams;
  callbackToken: string; kieTaskId: string | null; status: TaskStatus; statusMessageId: number | null;
  createdAt: number; updatedAt: number;
}
