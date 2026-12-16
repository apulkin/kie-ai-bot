import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { HIDDEN_KEYS } from "../src/catalog/hidden";
import { byKey, defaultFavorites, modelsOf } from "../src/catalog/models";
import { getUser } from "../src/db/users";
import { makeHarness } from "./helpers/harness";

// 2026-12-16: модели без живой проверки скрыты из меню до проверки настоящей генерацией.
const buttons = (p: any): string[] =>
  (p.reply_markup?.inline_keyboard ?? []).flat().map((b: any) => b.callback_data).filter(Boolean);

describe("скрытые модели", () => {
  beforeEach(() => { HIDDEN_KEYS.clear(); ["nbpro", "kling"].forEach((k) => HIDDEN_KEYS.add(k)); });
  afterEach(() => HIDDEN_KEYS.clear());

  it("не попадают в списки, но находятся по ключу", () => {
    expect(modelsOf("image").map((m) => m.key)).not.toContain("nbpro");
    expect(modelsOf("video").map((m) => m.key)).not.toContain("kling");
    expect(byKey("nbpro")?.title).toBe("Nano Banana Pro");
  });

  it("не предлагаются в «Все модели» и старая кнопка скрытой модели ничего не запускает", async () => {
    const h = await makeHarness({ ACCESS_MODE: "public" });
    await h.onboard();
    await h.photo({ fileId: "F1" });
    await h.press("gen:k:image");
    await h.press("gen:all");
    expect(buttons(h.sent().at(-1)!.payload)).not.toContain("gen:m:nbpro");
    await h.press("gen:m:nbpro");
    expect((await getUser(h.env.DB, 1))!.flow?.modelKey).toBeUndefined();
    expect(h.kie.calls.some((c) => c.method === "createTask")).toBe(false);
  });

  it("не попадают в стартовое избранное", () => {
    const favs = defaultFavorites();
    expect(favs).not.toContain("nbpro");
    expect(favs).not.toContain("kling");
    expect(favs).toContain("nb3");
  });
});
