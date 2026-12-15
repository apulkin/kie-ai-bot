import { env as testEnv } from "cloudflare:test";
import { onTestFinished, vi } from "vitest";
import type { Bot } from "grammy";
import type { Update } from "grammy/types";
import type { BotInfo, Deps, JobDeps, MyContext } from "../../src/bot/context";
import { createBot } from "../../src/bot/create-bot";
import { MODELS } from "../../src/catalog/models";
import { setKieKey, touchUser, updateUser } from "../../src/db/users";
import type { Env } from "../../src/env";
import type { ChatModel } from "../../src/catalog/models";
import type { KieClient, KieTask } from "../../src/kie/client";
import { KieError } from "../../src/kie/errors";
import { insertTask, setTaskCreated } from "../../src/db/tasks";
import { handleTelegram } from "../../src/routes";
import type { ChatJob } from "../../src/jobs/chat-job";
import type { Kind } from "../../src/types";

export const BOT_INFO: BotInfo = {
  id: 999, is_bot: true, first_name: "Test", username: "test_bot",
  can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
  can_connect_to_business: false, has_main_web_app: false, has_topics_enabled: false,
  allows_users_to_create_topics: false, supports_guest_queries: false, needs_inline_query_location: false,
  has_topic_sidebar: false, can_manage_bots: false, supports_join_request_queries: false,
};

export class FakeKie implements KieClient {
  credits = 1000;
  calls: { method: string; args: any[] }[] = [];
  nextError?: KieError;
  tasks = new Map<string, KieTask>();
  chatReply: { text: string; credits?: number } = { text: "ответ" };
  private uploads = 0;
  private taskSeq = 0;

  private enter(method: string, args: any[]): void {
    this.calls.push({ method, args });
    if (this.nextError) {
      const e = this.nextError;
      this.nextError = undefined;
      throw e;
    }
  }
  async getCredits() {
    this.enter("getCredits", []);
    return this.credits;
  }
  async uploadFile(file: Blob, fileName: string) {
    this.enter("uploadFile", [file, fileName]);
    const ext = fileName.includes(".") ? fileName.split(".").pop() : "bin";
    return `https://kie.test/upload/${++this.uploads}.${ext}`;
  }
  async createTask(body: { model: string; input: Record<string, unknown> }, callBackUrl: string, path?: string) {
    this.enter("createTask", [body, callBackUrl, path]);
    return `task-${++this.taskSeq}`;
  }
  async getTask(taskId: string, path?: string): Promise<KieTask> {
    this.enter("getTask", [taskId, path]);
    return this.tasks.get(taskId) ?? { state: "waiting", resultUrls: [] };
  }
  async chat(model: ChatModel, messages: Parameters<KieClient["chat"]>[1], system: string) {
    this.enter("chat", [model, messages, system]);
    return this.chatReply;
  }
}

export interface Harness {
  bot: Bot<MyContext>;
  env: Env;
  deps: Deps;
  jobDeps: JobDeps;
  /** Content-Length ответа на HEAD (undefined — без заголовка) */
  headLength: number | undefined;
  calls: { method: string; payload: any }[];
  kie: FakeKie;
  queued: ChatJob[];
  handledCount: number;
  post(update: Update): Promise<Response>;
  text(t: string, o?: { userId?: number }): Promise<void>;
  photo(o?: { fileId?: string; caption?: string; mediaGroupId?: string; userId?: number }): Promise<void>;
  document(o: { fileId?: string; mimeType: string; fileName: string; fileSize?: number; userId?: number }): Promise<void>;
  press(data: string, o?: { userId?: number }): Promise<void>;
  sent(method?: string): { method: string; payload: any }[];
  onboard(userId?: number): Promise<void>;
  flush(): Promise<void>;
}

const TABLES = ["users", "tasks", "chat_messages", "pending_photos", "media_groups", "processed_updates"];
let nextUpdateId = 1_000;

function base(userId: number) {
  return { from: { id: userId, is_bot: false, first_name: "U" }, chat: { id: userId, type: "private" as const }, date: 1_700_000_000 };
}

export function photoUpdate(o: { updateId: number; userId?: number; fileId?: string; caption?: string; mediaGroupId?: string }): Update {
  const fileId = o.fileId ?? "photo-1";
  return {
    update_id: o.updateId,
    message: {
      message_id: o.updateId, ...base(o.userId ?? 1),
      photo: [{ file_id: fileId, file_unique_id: `u-${fileId}`, width: 800, height: 800 }],
      ...(o.caption ? { caption: o.caption } : {}),
      ...(o.mediaGroupId ? { media_group_id: o.mediaGroupId } : {}),
    },
  } as Update;
}

export async function makeHarness(overrides: Partial<Env> = {}, opts: { enqueueFails?: boolean } = {}): Promise<Harness> {
  const env = {
    ...testEnv,
    ACCESS_MODE: "public", ALLOWED_USER_IDS: "", CLOSED: "false", GITHUB_URL: "https://github.com/test/bot",
    ...overrides,
  } as Env;
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));

  const kie = new FakeKie();
  const queued: ChatJob[] = [];
  const pending: Promise<unknown>[] = [];
  const calls: { method: string; payload: any }[] = [];
  const deps: Deps = {
    kie: () => kie,
    fetchFn: (async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        return new Response(null, { headers: h.headLength === undefined ? {} : { "content-length": String(h.headLength) } });
      }
      return new Response(new Blob(["file"], { type: "application/octet-stream" }));
    }) as typeof fetch,
    now: () => Date.now(),
    workerUrl: "https://bot.test",
    enqueueChat: async (job) => {
      if (opts.enqueueFails) throw new Error("queue limit");
      queued.push(job);
    },
    waitUntil: (p) => { pending.push(p.catch(() => {})); },
  };

  const bot = createBot(env, deps, BOT_INFO);
  let msgId = 1;
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload });
    let result: unknown = true;
    if (method === "sendMessage") {
      result = { message_id: msgId++, date: 1_700_000_000, chat: { id: (payload as any).chat_id, type: "private" }, text: (payload as any).text };
    } else if (method === "getFile") {
      result = { file_id: (payload as any).file_id, file_unique_id: "u", file_path: "photos/x.jpg" };
    }
    return { ok: true, result } as any;
  });

  const h: Harness = {
    bot, env, deps, jobDeps: { ...deps, api: bot.api }, headLength: undefined, calls, kie, queued, handledCount: 0,
    async post(update) {
      return handleTelegram(
        new Request("https://bot.test/tg", {
          method: "POST",
          headers: { "X-Telegram-Bot-Api-Secret-Token": env.WEBHOOK_SECRET, "content-type": "application/json" },
          body: JSON.stringify(update),
        }),
        env, async () => bot, Date.now(),
      );
    },
    async text(t, o = {}) {
      const id = nextUpdateId++;
      const cmd = t.startsWith("/") ? /^\/\S+/.exec(t)![0].length : 0;
      await h.post({
        update_id: id,
        message: { message_id: id, ...base(o.userId ?? 1), text: t, ...(cmd ? { entities: [{ type: "bot_command", offset: 0, length: cmd }] } : {}) },
      } as Update);
    },
    async photo(o = {}) {
      await h.post(photoUpdate({ updateId: nextUpdateId++, userId: o.userId, fileId: o.fileId, caption: o.caption, mediaGroupId: o.mediaGroupId }));
    },
    async document(o) {
      const id = nextUpdateId++;
      await h.post({
        update_id: id,
        message: {
          message_id: id, ...base(o.userId ?? 1),
          document: { file_id: o.fileId ?? "doc-1", file_unique_id: "u-doc", mime_type: o.mimeType, file_name: o.fileName, ...(o.fileSize !== undefined ? { file_size: o.fileSize } : {}) },
        },
      } as Update);
    },
    async press(data, o = {}) {
      const id = nextUpdateId++;
      const b = base(o.userId ?? 1);
      await h.post({
        update_id: id,
        callback_query: {
          id: String(id), from: b.from, chat_instance: "ci", data,
          message: { message_id: 1, date: b.date, chat: b.chat, text: "x" },
        },
      } as Update);
    },
    sent: (method = "sendMessage") => calls.filter((c) => c.method === method),
    async onboard(userId = 1) {
      await touchUser(env.DB, userId, userId, Date.now());
      await setKieKey(env.DB, userId, "test-kie-key-0001", env.ENCRYPTION_KEY);
      await updateUser(env.DB, userId, {
        onboarding: "done",
        favorites: MODELS.filter((m) => m.recommended).map((m) => m.key),
      });
    },
    async flush() {
      while (pending.length) await Promise.all(pending.splice(0));
    },
  };

  // считаем реально обработанные (не отброшенные как повтор) обновления
  const handle = bot.handleUpdate.bind(bot);
  bot.handleUpdate = async (update, ...rest) => {
    h.handledCount++;
    return handle(update, ...rest);
  };
  return h;
}

/** Вставляет задачу в `pending` с id сообщения «Генерирую…»; возвращает id строки. */
export async function seedPendingTask(
  h: Harness,
  o: { kind: Kind; kieTaskId: string; modelKey?: string; userId?: number },
): Promise<number> {
  const userId = o.userId ?? 1;
  const modelKey = o.modelKey ?? (o.kind === "image" ? "nbpro" : "veo31");
  const id = await insertTask(h.env.DB, {
    telegramId: userId, chatId: userId, kind: o.kind, modelKey,
    params: { kind: o.kind, modelKey, prompt: "p", aspect: "1:1", photos: [] },
    callbackToken: `tok-${o.kieTaskId}`, now: Date.now(),
  });
  await setTaskCreated(h.env.DB, id, o.kieTaskId, 777, Date.now());
  return id;
}

/**
 * Гонка update-ов: первые n чтений пользователя (`SELECT * FROM users …`, его делает middleware)
 * ждут друг друга уже с результатом на руках. Так каждый update видит одно и то же состояние,
 * прочитанное до чужих записей, — как два почти одновременных нажатия.
 */
export function syncUserReads(h: Harness, n = 2): void {
  const real = h.env.DB;
  let arrived = 0;
  let release!: () => void;
  const allRead = new Promise<void>((r) => { release = r; });
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(stmt, {
      get(t, p) {
        if (p === "bind") return (...args: unknown[]) => wrap(t.bind(...args));
        if (p === "first") {
          return async (...args: [string?]) => {
            const row = await t.first(...(args as [string]));
            if (arrived < n) {
              if (++arrived === n) release();
              await allRead;
            }
            return row;
          };
        }
        const v = (t as any)[p];
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  h.env.DB = new Proxy(real, {
    get(t, p) {
      if (p === "prepare") return (sql: string) => (sql.startsWith("SELECT * FROM users") ? wrap(t.prepare(sql)) : t.prepare(sql));
      const v = (t as any)[p];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

/**
 * Метод Telegram API отвечает ошибкой на вызовах с nth-го (по умолчанию — на всех следующих,
 * times — сколько раз подряд). Неудачный вызов в h.calls не попадает.
 */
export function failOn(h: Harness, method: string, nth = 1, times = Infinity): void {
  let n = 0;
  h.bot.api.config.use(async (prev, m, payload, signal) =>
    m === method && ++n >= nth && n < nth + times
      ? ({ ok: false, error_code: 400, description: "boom" } as any)
      : prev(m, payload, signal));
}

/** Ожидаемые записи console.error в этом тесте: глушит их до конца теста; спай — для проверок. */
export function muteErrors() {
  const spy = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => spy.mockRestore());
  return spy;
}
