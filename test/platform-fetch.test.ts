import { describe, it, expect } from "vitest";
import { platformFetch } from "../src/platform-fetch";

// Регрессия с запуска 2026-12-16: в Workers встроенный fetch, вызванный как метод
// чужого объекта (deps.fetchFn(...)), падает с «Illegal invocation».
async function errorOf(p: () => Promise<unknown>): Promise<string> {
  try {
    await p();
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

describe("fetch в deps", () => {
  it("контроль: сырой fetch как метод объекта падает с Illegal invocation", async () => {
    const deps = { fetchFn: fetch };
    expect(await errorOf(() => deps.fetchFn("http://127.0.0.1:9/"))).toMatch(/Illegal invocation/);
  });

  it("platformFetch работает как метод объекта deps", async () => {
    const deps = { fetchFn: platformFetch };
    expect(await errorOf(() => deps.fetchFn("http://127.0.0.1:9/"))).not.toMatch(/Illegal invocation/);
  });
});
