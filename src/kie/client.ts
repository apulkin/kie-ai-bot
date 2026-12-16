import type { ChatModel } from "../catalog/models";
import { KieError } from "./errors";

export interface KieTask {
  state: "waiting" | "queuing" | "generating" | "success" | "fail";
  resultUrls: string[];
  creditsConsumed?: number;
  failMsg?: string;
}
export type ChatPart = { type: "text"; text: string } | { type: "image"; url: string };
export interface ChatMsg {
  role: "user" | "assistant";
  content: string | ChatPart[];
}
export interface KieClient {
  getCredits(): Promise<number>;
  uploadFile(file: Blob, fileName: string): Promise<string>;
  createTask(body: { model: string; input: Record<string, unknown> }, callBackUrl: string, path?: string): Promise<string>;
  getTask(taskId: string, path?: string): Promise<KieTask>;
  chat(model: ChatModel, messages: ChatMsg[], system: string): Promise<{ text: string; credits?: number }>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export function createKieClient(
  apiKey: string,
  opts: { fetchFn?: typeof fetch; apiBase?: string; uploadBase?: string } = {},
): KieClient {
  const fetchFn = opts.fetchFn ?? fetch;
  const apiBase = opts.apiBase ?? "https://api.kie.ai";
  const uploadBase = opts.uploadBase ?? "https://kieai.redpandaai.co";

  async function call(url: string, init: RequestInit = {}, extraHeaders: Record<string, string> = {}): Promise<Json> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${apiKey}`);
    for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v);
    const res = await fetchFn(url, { ...init, headers });
    const body: Json = await res.json().catch(() => null);
    const code = typeof body?.code === "number" ? body.code : undefined;
    if (!res.ok || (code !== undefined && code !== 200)) {
      const msg = body?.msg ?? body?.error?.message ?? res.statusText;
      throw new KieError(code ?? res.status, String(msg || `HTTP ${res.status}`));
    }
    return body;
  }

  const postJson = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
    call(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, headers);

  function openaiPart(p: ChatPart): Json {
    return p.type === "text" ? { type: "text", text: p.text } : { type: "image_url", image_url: { url: p.url } };
  }
  function anthropicPart(p: ChatPart): Json {
    return p.type === "text" ? { type: "text", text: p.text } : { type: "image", source: { type: "url", url: p.url } };
  }

  return {
    async getCredits() {
      const r = await call(`${apiBase}/api/v1/chat/credit`);
      return r.data as number;
    },

    async uploadFile(file, fileName) {
      const form = new FormData();
      form.append("file", file, fileName);
      form.append("uploadPath", "kie-bot");
      form.append("fileName", fileName);
      const r = await call(`${uploadBase}/api/file-stream-upload`, { method: "POST", body: form });
      return r.data.downloadUrl as string;
    },

    async createTask(body, callBackUrl, path = "/api/v1/jobs/createTask") {
      const r = await postJson(`${apiBase}${path}`, { ...body, callBackUrl });
      return r.data.taskId as string;
    },

    async getTask(taskId, path = "/api/v1/jobs/recordInfo") {
      const r = await call(`${apiBase}${path}?taskId=${encodeURIComponent(taskId)}`);
      const d: Json = r.data ?? {};
      let rj: Json = null;
      if (typeof d.resultJson === "string" && d.resultJson) {
        try {
          rj = JSON.parse(d.resultJson);
        } catch {
          rj = null;
        }
      } else if (d.resultJson && typeof d.resultJson === "object") {
        rj = d.resultJson;   // некоторые модели отдают resultJson уже объектом
      }
      // Ссылки лежат по-разному: обычно resultJson.resultUrls; у Veo 1080p/4k — resultJson.data.result_urls,
      // а 720p-версия — в data.origin_urls. Берём первый непустой список, итоговое качество — раньше запасного.
      const lists: unknown[] = [
        rj?.resultUrls, rj?.result_urls, rj?.data?.resultUrls, rj?.data?.result_urls,
        d.response?.resultUrls, d.response?.result_urls, d.info?.resultUrls, d.info?.result_urls,
        rj?.data?.origin_urls, rj?.originUrls, rj?.origin_urls, d.response?.originUrls, d.info?.originUrls,
      ];
      const found = lists.find((l): l is string[] => Array.isArray(l) && l.some((u) => typeof u === "string" && u !== ""));
      const urls: string[] = found ? found.filter((u) => typeof u === "string" && u !== "") : [];
      return { state: d.state, resultUrls: urls, creditsConsumed: d.creditsConsumed, failMsg: d.failMsg || undefined };
    },

    async chat(model, messages, system) {
      if (model.api === "chat-anthropic") {
        const r = await postJson(
          `${apiBase}${model.path}`,
          {
            model: model.kieModel,
            max_tokens: 4096,
            stream: false,
            system,
            messages: messages.map((m) => ({
              role: m.role,
              content: typeof m.content === "string" ? m.content : m.content.map(anthropicPart),
            })),
          },
          { "anthropic-version": "2023-06-01" },
        );
        const text = ((r.content ?? []) as Json[]).map((c) => c.text ?? "").join("");
        return { text, credits: r.credits_consumed };
      }
      // модель задана путём (model.path); поле model в теле Kie отвергает: «Invalid model name»
      const r = await postJson(`${apiBase}${model.path}`, {
        messages: [
          { role: "system", content: system },
          ...messages.map((m) => ({
            role: m.role,
            content: typeof m.content === "string" ? m.content : m.content.map(openaiPart),
          })),
        ],
        stream: false,
      });
      return { text: r.choices?.[0]?.message?.content ?? "", credits: r.credits_consumed };
    },
  };
}
