import type { Api, Context } from "grammy";
import type { Env } from "../env";
import type { ChatJob } from "../jobs/chat-job";
import type { KieClient } from "../kie/client";
import type { UserRow } from "../types";

export interface Deps {
  kie: (apiKey: string) => KieClient;
  fetchFn: typeof fetch;                 // скачивание файлов Telegram и результатов Kie
  now: () => number;
  workerUrl: string;                     // origin Worker-а, для callBackUrl
  enqueueChat: (job: ChatJob) => Promise<void>;
  waitUntil: (p: Promise<unknown>) => void;
}
export type MyContext = Context & { env: Env; deps: Deps; user: UserRow };
export interface JobDeps extends Deps { api: Api; }   // для фоновых задач вне контекста update
export type BotInfo = Awaited<ReturnType<Api["getMe"]>>;   // UserFromGetMe
