import type { Flow, Step } from "../types";
import type { MediaModel } from "./models";

/** Следующий шаг сценария: kind → model → prompt → aspect → duration (если у модели есть durations) → start. */
export function nextStep(flow: Flow, model: MediaModel | undefined): Step | "start" {
  if (!flow.kind) return "choose_kind";
  if (!flow.modelKey || !model) return "choose_model";
  if (flow.prompt === undefined) return "await_prompt";
  if (!flow.aspect) return "choose_aspect";
  if (model.durations?.length && flow.duration === undefined) return "choose_duration";
  return "start";
}
