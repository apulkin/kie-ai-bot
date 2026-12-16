// Каталог моделей. Чтобы добавить модель — допишите одну запись в MODELS.
// Идентификаторы и поля input сверены с https://docs.kie.ai (страницы market/...).
import type { GenParams, Kind } from "../types";
import { HIDDEN_KEYS } from "./hidden";

export interface MediaInput { prompt: string; aspect: string; duration?: number; imageUrls: string[] }

export interface MediaModel {
  key: string; title: string; description: string; category: Kind; recommended: boolean;
  kieModel: string;              // id без входного фото
  kieModelWithImage?: string;    // id с входными фото, если другой
  maxImages: number;             // 0 — фото не принимает
  aspects: string[];             // первый — по умолчанию
  durations?: number[];          // только видео; первый — по умолчанию (самый короткий)
  typicalSeconds: number;
  createPath?: string; statusPath?: string;   // если не стандартные /api/v1/jobs/*
  buildInput(p: MediaInput): Record<string, unknown>;
}

export interface ChatModel {
  key: string; title: string; description: string; category: "text"; recommended: boolean;
  api: "chat-openai" | "chat-anthropic"; kieModel: string; path: string; vision: boolean;
}

export type AnyModel = MediaModel | ChatModel;

const IMG_ASPECTS = ["3:4", "1:1", "9:16", "4:3", "16:9"];
const withImages = (field: string, urls: string[]) => (urls.length ? { [field]: urls } : {});

export const MODELS: AnyModel[] = [
  {
    key: "nbpro", title: "Nano Banana Pro", category: "image", recommended: true,
    description: "Точная работа с фото товара и текстом на картинке, до 8 референсов",
    kieModel: "nano-banana-pro", maxImages: 8, aspects: IMG_ASPECTS, typicalSeconds: 45,
    buildInput: ({ prompt, aspect, imageUrls }) => ({
      prompt, image_input: imageUrls, aspect_ratio: aspect, resolution: "2K", output_format: "png",
    }),
  },
  {
    key: "nb3", title: "Nano Banana 3", category: "image", recommended: true,
    description: "Новое поколение Nano Banana, до 14 референсов",
    kieModel: "nano-banana-3", maxImages: 14, aspects: IMG_ASPECTS, typicalSeconds: 45,
    buildInput: ({ prompt, aspect, imageUrls }) => ({
      prompt, image_input: imageUrls, aspect_ratio: aspect, resolution: "2K", output_format: "png",
    }),
  },
  {
    key: "gptimg2", title: "GPT Image 2", category: "image", recommended: false,
    description: "Хорошо понимает длинные описания и надписи",
    kieModel: "gpt-image-2-text-to-image", kieModelWithImage: "gpt-image-2-image-to-image",
    maxImages: 16, aspects: IMG_ASPECTS, typicalSeconds: 60,
    buildInput: ({ prompt, aspect, imageUrls }) => ({
      prompt, ...withImages("input_urls", imageUrls), aspect_ratio: aspect, resolution: "2K",
    }),
  },
  {
    key: "sd55", title: "Seedream 5.5", category: "image", recommended: true,
    description: "Реалистичные фото и изображения, быстрая генерация",
    kieModel: "seedream/5-5-text-to-image", kieModelWithImage: "seedream/5-5-image-to-image",
    maxImages: 10, aspects: IMG_ASPECTS, typicalSeconds: 40,
    buildInput: ({ prompt, aspect, imageUrls }) => ({
      prompt, ...withImages("image_urls", imageUrls), aspect_ratio: aspect, size: "2K", output_format: "png",
    }),
  },
  {
    key: "flux2p", title: "Flux 2 Pro", category: "image", recommended: false,
    description: "Фотореализм и аккуратная работа с референсами",
    kieModel: "flux-2/pro-text-to-image", kieModelWithImage: "flux-2/pro-image-to-image",
    maxImages: 8, aspects: IMG_ASPECTS, typicalSeconds: 40,
    buildInput: ({ prompt, aspect, imageUrls }) => ({
      prompt, ...withImages("input_urls", imageUrls), aspect_ratio: aspect, resolution: "2K",
    }),
  },
  {
    key: "veo31", title: "Veo 3.1", category: "video", recommended: true,
    description: "Реалистичное видео от Google, умеет оживлять фото",
    kieModel: "veo-3-1", maxImages: 1, aspects: ["9:16", "16:9"], durations: [4, 6, 8], typicalSeconds: 150,
    buildInput: ({ prompt, aspect, duration, imageUrls }) => ({
      prompt, model: "veo3_lite",
      generation_type: imageUrls.length ? "FIRST_AND_LAST_FRAMES_2_VIDEO" : "TEXT_2_VIDEO",
      ...withImages("image_urls", imageUrls), aspect_ratio: aspect, resolution: "1080p", duration,
    }),
  },
  {
    key: "kling", title: "Kling 3.0", category: "video", recommended: true,
    description: "Плавное движение и стабильные герои в кадре",
    kieModel: "kling-3.0/video", maxImages: 1, aspects: ["9:16", "1:1", "16:9"], durations: [5, 10], typicalSeconds: 150,
    buildInput: ({ prompt, aspect, duration, imageUrls }) => ({
      prompt, ...withImages("image_urls", imageUrls), aspect_ratio: aspect,
      mode: "std", sound: false, multi_shots: false, duration: String(duration),
    }),
  },
  {
    key: "sd25", title: "Seedance 2.5", category: "video", recommended: false,
    description: "Кинематографичное видео по тексту или первому кадру",
    kieModel: "bytedance/seedance-2-5", maxImages: 1, aspects: ["3:4", "9:16", "1:1", "16:9"], durations: [5, 10], typicalSeconds: 180,
    buildInput: ({ prompt, aspect, duration, imageUrls }) => ({
      prompt, ...(imageUrls.length ? { first_frame_url: imageUrls[0] } : {}),
      aspect_ratio: aspect, resolution: "1080p", generate_audio: false, duration,
    }),
  },
  {
    key: "sonnet", title: "Claude Sonnet 5.5", category: "text", recommended: true,
    description: "Умный помощник для текстов, идей и анализа фото",
    api: "chat-anthropic", kieModel: "claude-sonnet-5-5", path: "/claude/v1/messages", vision: true,
  },
  {
    key: "opus", title: "Claude Opus 5.5", category: "text", recommended: false,
    description: "Самый мощный Claude для сложных задач",
    api: "chat-anthropic", kieModel: "claude-opus-5-5", path: "/claude/v1/messages", vision: true,
  },
  {
    // key прежний: у кого был выбран Gemini, переключатся сами. Argon у Kie отвечает «Invalid model name» (2026-12-16)
    key: "gemini4", title: "Gemini 4 Neon", category: "text", recommended: true,
    description: "Сильная модель Google для анализа и сложных задач, понимает фото",
    api: "chat-openai", kieModel: "gemini-4-neon", path: "/gemini-4-neon-openai/v1/chat/completions", vision: true,
  },
];

export function byKey(key: string): AnyModel | undefined {
  return MODELS.find(m => m.key === key);
}

/** Скрыта ли модель из меню (см. hidden.ts). byKey скрытые находит — для уже запущенных задач. */
export function isHidden(m: { key: string }): boolean {
  return HIDDEN_KEYS.has(m.key);
}

/** Стартовое избранное нового пользователя: рекомендованные и не скрытые. */
export function defaultFavorites(): string[] {
  return MODELS.filter(m => m.recommended && !isHidden(m)).map(m => m.key);
}

/** Модели для меню: без скрытых. */
export function modelsOf(category: Kind | "text"): AnyModel[] {
  return MODELS.filter(m => m.category === category && !isHidden(m));
}

export function buildTaskBody(m: MediaModel, p: GenParams, imageUrls: string[]): { model: string; input: Record<string, unknown> } {
  const urls = imageUrls.slice(0, m.maxImages);
  const model = urls.length ? (m.kieModelWithImage ?? m.kieModel) : m.kieModel;
  return { model, input: m.buildInput({ prompt: p.prompt, aspect: p.aspect, duration: p.duration, imageUrls: urls }) };
}

/** Форматы модели; preferred — первым, если модель его поддерживает. */
export function orderedAspects(m: MediaModel, preferred?: string): string[] {
  if (!preferred || !m.aspects.includes(preferred)) return [...m.aspects];
  return [preferred, ...m.aspects.filter(a => a !== preferred)];
}
