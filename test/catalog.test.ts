import { describe, it, expect } from "vitest";
import { MODELS, byKey, modelsOf, buildTaskBody, orderedAspects, type MediaModel, type ChatModel } from "../src/catalog/models";
import { nextStep } from "../src/catalog/flow";
import type { GenParams } from "../src/types";
import { P } from "./fixtures";

const gen = (o: Partial<GenParams> = {}): GenParams => ({ ...P, ...o });
const media = MODELS.filter((m): m is MediaModel => m.category !== "text");

describe("catalog", () => {
  it("ключи уникальны и короткие", () => {
    const keys = MODELS.map(m => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    keys.forEach(k => expect(k).toMatch(/^[a-z0-9]{1,12}$/));
  });
  it("рекомендованные — как в спецификации", () => {
    expect(MODELS.filter(m => m.recommended).map(m => m.key).sort()).toEqual(["gemini4", "kling", "nb3", "nbpro", "sd55", "sonnet", "veo31"]);
  });
  it("3:4 первым там, где поддерживается", () => {
    for (const m of media) if (m.aspects.includes("3:4")) expect(m.aspects[0]).toBe("3:4");
  });
  it("у всех чат-моделей есть path, начинающийся с /", () => {
    for (const m of MODELS.filter((x): x is ChatModel => x.category === "text"))
      expect(m.path).toMatch(/^\/.+/);
  });
  it("у видео есть durations, у картинок нет", () => {
    for (const m of media) expect(Boolean(m.durations?.length)).toBe(m.category === "video");
  });
  it("byKey и modelsOf", () => {
    expect(byKey("nope")).toBeUndefined();
    expect(modelsOf("text").map(m => m.key)).toEqual(expect.arrayContaining(["sonnet", "opus", "gemini4"]));
    expect(modelsOf("video").every(m => m.category === "video")).toBe(true);
  });
  it("Nano Banana Pro с фото", () => {
    expect(buildTaskBody(byKey("nbpro") as MediaModel, gen({ prompt: "товар на мраморе", aspect: "3:4" }), ["https://u/1.jpg"]))
      .toEqual({ model: "nano-banana-pro", input: { prompt: "товар на мраморе", image_input: ["https://u/1.jpg"], aspect_ratio: "3:4", resolution: "2K", output_format: "png" } });
  });
  it("без фото используется текстовый id", () => {
    const m = byKey("sd55") as MediaModel;
    expect(buildTaskBody(m, gen({ photos: [] }), []).model).toBe(m.kieModel);
    expect(buildTaskBody(m, gen(), ["https://u/1.jpg"]).model).toBe(m.kieModelWithImage);
  });
  it("лишние фото обрезаются до maxImages", () => {
    const m = byKey("veo31") as MediaModel;
    expect(JSON.stringify(buildTaskBody(m, gen({ kind: "video", duration: 4, aspect: "9:16" }), ["a", "b", "c"]).input)).not.toContain('"b"');
  });
  it("Veo: generation_type по наличию фото", () => {
    const m = byKey("veo31") as MediaModel;
    const p = gen({ kind: "video", duration: 6, aspect: "9:16" });
    expect(buildTaskBody(m, p, []).input).toMatchObject({ generation_type: "TEXT_2_VIDEO", model: "veo3_lite", duration: 6 });
    expect(buildTaskBody(m, p, ["a"]).input).toMatchObject({ generation_type: "FIRST_AND_LAST_FRAMES_2_VIDEO", image_urls: ["a"] });
  });
  it("Kling: длительность строкой, фото только при наличии", () => {
    const m = byKey("kling") as MediaModel;
    const t = buildTaskBody(m, gen({ kind: "video", duration: 5, aspect: "9:16" }), []);
    expect(t.input.duration).toBe("5");
    expect(t.input).not.toHaveProperty("image_urls");
    expect(buildTaskBody(m, gen({ kind: "video", duration: 5, aspect: "9:16" }), ["a"]).input.image_urls).toEqual(["a"]);
  });
  it("Seedance: first_frame_url строкой", () => {
    const m = byKey("sd25") as MediaModel;
    const p = gen({ kind: "video", duration: 5, aspect: "9:16" });
    expect(buildTaskBody(m, p, ["a", "b"]).input.first_frame_url).toBe("a");
    expect(buildTaskBody(m, p, []).input).not.toHaveProperty("first_frame_url");
  });
  it("orderedAspects ставит предпочтение первым", () => {
    expect(orderedAspects(byKey("nbpro") as MediaModel, "1:1")[0]).toBe("1:1");
    expect(orderedAspects(byKey("veo31") as MediaModel, "3:4")[0]).toBe("9:16");
  });
});

describe("nextStep", () => {
  it("последовательность шагов", () => {
    const img = byKey("nbpro") as MediaModel, vid = byKey("kling") as MediaModel;
    expect(nextStep({ step: "choose_kind", withPhotos: true }, undefined)).toBe("choose_kind");
    expect(nextStep({ step: "choose_model", kind: "image", withPhotos: true }, undefined)).toBe("choose_model");
    expect(nextStep({ step: "choose_model", kind: "image", modelKey: "nbpro", withPhotos: true }, img)).toBe("await_prompt");
    expect(nextStep({ step: "await_prompt", kind: "image", modelKey: "nbpro", prompt: "x", withPhotos: true }, img)).toBe("choose_aspect");
    expect(nextStep({ step: "choose_aspect", kind: "image", modelKey: "nbpro", prompt: "x", aspect: "3:4", withPhotos: true }, img)).toBe("start");
    expect(nextStep({ step: "choose_aspect", kind: "video", modelKey: "kling", prompt: "x", aspect: "9:16", withPhotos: true }, vid)).toBe("choose_duration");
    expect(nextStep({ step: "choose_duration", kind: "video", modelKey: "kling", prompt: "x", aspect: "9:16", duration: 5, withPhotos: true }, vid)).toBe("start");
  });
});

describe("gemini4 на запуске", () => {
  it("указывает на Gemini 4 Neon: Argon у Kie отвечает «Invalid model name» (проверено 2026-12-16)", () => {
    expect(byKey("gemini4")).toMatchObject({
      title: "Gemini 4 Neon", kieModel: "gemini-4-neon", path: "/gemini-4-neon-openai/v1/chat/completions",
    });
  });
});
