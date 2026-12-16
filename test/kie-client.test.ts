import { describe, expect, it } from "vitest";
import { createKieClient } from "../src/kie/client";
import { KieError, classifyKieError } from "../src/kie/errors";
import type { ChatModel } from "../src/catalog/models";
import { fakeFetch } from "./helpers/fake-fetch";

const openai: ChatModel = { key: "gem", title: "G", description: "", category: "text", recommended: false, api: "chat-openai", kieModel: "gemini-4-argon", path: "/gemini-4-argon-openai/v1/chat/completions", vision: true };
const anthropic: ChatModel = { key: "cl", title: "C", description: "", category: "text", recommended: false, api: "chat-anthropic", kieModel: "claude-x", path: "/claude/v1/messages", vision: true };

describe("kie client", () => {
  it("getCredits", async () => {
    const { fetchFn, calls } = fakeFetch([{ code: 200, msg: "success", data: 100.5 }]);
    expect(await createKieClient("k-123", { fetchFn }).getCredits()).toBe(100.5);
    expect(calls[0].url).toBe("https://api.kie.ai/api/v1/chat/credit");
    expect(calls[0].headers.get("authorization")).toBe("Bearer k-123");
  });
  it("ошибка в теле при HTTP 200 → KieError", async () => {
    const { fetchFn } = fakeFetch([{ code: 401, msg: "You do not have access permissions" }]);
    const e = await createKieClient("k", { fetchFn }).getCredits().catch((x) => x);
    expect(e).toBeInstanceOf(KieError);
    expect(e.code).toBe(401);
    expect(classifyKieError(e)).toBe("bad_key");
  });
  it("HTTP не 2xx → KieError без ключа в тексте", async () => {
    const { fetchFn } = fakeFetch([{ msg: "boom" }], 500);
    const e = await createKieClient("secret-key-999", { fetchFn }).getCredits().catch((x) => x);
    expect(e).toBeInstanceOf(KieError);
    expect(e.code).toBe(500);
    expect(e.message).toBe("boom");
    expect(e.message).not.toContain("secret-key-999");
  });
  it("createTask шлёт model, input, callBackUrl", async () => {
    const { fetchFn, calls } = fakeFetch([{ code: 200, data: { taskId: "t-1" } }]);
    const id = await createKieClient("k", { fetchFn }).createTask({ model: "nano-banana-pro", input: { prompt: "x" } }, "https://w/kie/callback?t=abc");
    expect(id).toBe("t-1");
    expect(calls[0].url).toBe("https://api.kie.ai/api/v1/jobs/createTask");
    expect(calls[0].method).toBe("POST");
    expect(await calls[0].json()).toEqual({ model: "nano-banana-pro", input: { prompt: "x" }, callBackUrl: "https://w/kie/callback?t=abc" });
  });
  it("createTask с custom path", async () => {
    const { fetchFn, calls } = fakeFetch([{ code: 200, data: { taskId: "t-2" } }]);
    await createKieClient("k", { fetchFn }).createTask({ model: "m", input: {} }, "https://cb", "/api/v1/veo/generate");
    expect(calls[0].url).toBe("https://api.kie.ai/api/v1/veo/generate");
  });
  it("getTask разбирает resultJson", async () => {
    const { fetchFn, calls } = fakeFetch([{ code: 200, data: { state: "success", resultJson: JSON.stringify({ resultUrls: ["https://r/1.png"] }), creditsConsumed: 24 } }]);
    expect(await createKieClient("k", { fetchFn }).getTask("t-1")).toEqual({ state: "success", resultUrls: ["https://r/1.png"], creditsConsumed: 24, failMsg: undefined });
    expect(calls[0].url).toBe("https://api.kie.ai/api/v1/jobs/recordInfo?taskId=t-1");
    expect(calls[0].method).toBe("GET");
  });
  it("getTask: resultJson уже объектом", async () => {
    const { fetchFn } = fakeFetch([{ code: 200, data: { state: "success", resultJson: { resultUrls: ["https://r/o.png"] } } }]);
    expect((await createKieClient("k", { fetchFn }).getTask("t-1")).resultUrls).toEqual(["https://r/o.png"]);
  });
  it("getTask: Veo 1080p кладёт видео в resultJson.data.result_urls (запуск 2026-12-16)", async () => {
    const veo = JSON.stringify({ data: { result_urls: ["https://v/1080.mp4"], origin_urls: ["https://v/720.mp4"] } });
    const { fetchFn } = fakeFetch([
      { code: 200, data: { state: "success", resultJson: veo } },
      { code: 200, data: { state: "success", resultJson: { data: { result_urls: [], origin_urls: ["https://v/720.mp4"] } } } },
      { code: 200, data: { state: "success", info: { originUrls: ["https://v/o.mp4"] } } },
    ]);
    const c = createKieClient("k", { fetchFn });
    expect((await c.getTask("1")).resultUrls).toEqual(["https://v/1080.mp4"]);
    expect((await c.getTask("2")).resultUrls).toEqual(["https://v/720.mp4"]);
    expect((await c.getTask("3")).resultUrls).toEqual(["https://v/o.mp4"]);
  });
  it("getTask: fallback на response.resultUrls и info.resultUrls, failMsg", async () => {
    const { fetchFn } = fakeFetch([
      { code: 200, data: { state: "success", response: { resultUrls: ["https://r/a"] } } },
      { code: 200, data: { state: "success", info: { resultUrls: ["https://r/b"] } } },
      { code: 200, data: { state: "fail", failMsg: "bad prompt" } },
    ]);
    const c = createKieClient("k", { fetchFn });
    expect((await c.getTask("1")).resultUrls).toEqual(["https://r/a"]);
    expect((await c.getTask("2", "/api/v1/veo/record-info")).resultUrls).toEqual(["https://r/b"]);
    expect(await c.getTask("3")).toEqual({ state: "fail", resultUrls: [], creditsConsumed: undefined, failMsg: "bad prompt" });
  });
  it("uploadFile шлёт multipart на хост загрузки", async () => {
    const { fetchFn, calls } = fakeFetch([{ code: 200, data: { downloadUrl: "https://tmp/f.png" } }]);
    const url = await createKieClient("k", { fetchFn }).uploadFile(new Blob(["abc"], { type: "image/png" }), "f.png");
    expect(url).toBe("https://tmp/f.png");
    expect(calls[0].url).toBe("https://kieai.redpandaai.co/api/file-stream-upload");
    expect(calls[0].headers.get("authorization")).toBe("Bearer k");
    expect(calls[0].headers.get("content-type")).toContain("multipart/form-data");
    const form = await calls[0].formData();
    expect(form.get("uploadPath")).toBe("kie-bot");
    expect(form.get("fileName")).toBe("f.png");
    expect(form.get("file")).toBeInstanceOf(Blob);
  });
  it("chat openai-формат", async () => {
    const { fetchFn, calls } = fakeFetch([{ choices: [{ message: { content: "привет" } }], credits_consumed: 0.5 }]);
    const r = await createKieClient("k", { fetchFn }).chat(openai, [
      { role: "user", content: [{ type: "text", text: "что тут?" }, { type: "image", url: "https://i/1.png" }] },
      { role: "assistant", content: "ок" },
    ], "sys");
    expect(r).toEqual({ text: "привет", credits: 0.5 });
    expect(calls[0].url).toBe("https://api.kie.ai/gemini-4-argon-openai/v1/chat/completions");
    // у OpenAI-эндпоинтов Kie модель задаётся путём; поле model в теле Kie отвергает («Invalid model name», запуск 2026-12-16)
    expect(await calls[0].json()).toEqual({
      stream: false,
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: [{ type: "text", text: "что тут?" }, { type: "image_url", image_url: { url: "https://i/1.png" } }] },
        { role: "assistant", content: "ок" },
      ],
    });
  });
  it("chat openai: ошибка code в теле", async () => {
    const { fetchFn } = fakeFetch([{ code: 402, msg: "Insufficient credits" }]);
    const e = await createKieClient("k", { fetchFn }).chat(openai, [], "s").catch((x) => x);
    expect(classifyKieError(e)).toBe("no_credits");
  });
  it("chat anthropic-формат", async () => {
    const { fetchFn, calls } = fakeFetch([{ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }], credits_consumed: 1 }]);
    const r = await createKieClient("k", { fetchFn }).chat(anthropic, [
      { role: "user", content: [{ type: "text", text: "hi" }, { type: "image", url: "https://i/2.png" }] },
    ], "sys");
    expect(r).toEqual({ text: "ab", credits: 1 });
    expect(calls[0].url).toBe("https://api.kie.ai/claude/v1/messages");
    expect(calls[0].headers.get("anthropic-version")).toBe("2023-06-01");
    expect(calls[0].headers.get("authorization")).toBe("Bearer k");
    expect(await calls[0].json()).toEqual({
      model: "claude-x", max_tokens: 4096, stream: false, system: "sys",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }, { type: "image", source: { type: "url", url: "https://i/2.png" } }] }],
    });
  });
  it("classifyKieError", () => {
    expect([402, 433, 429, 410, 408, 500].map((c) => classifyKieError(new KieError(c, "")))).toEqual(["no_credits", "key_limit", "rate_limit", "model_gone", "timeout", "other"]);
    expect(classifyKieError(new Error("x"))).toBe("other");
  });
});
