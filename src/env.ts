import type { ChatJob } from "./jobs/chat-job";
export interface Env {
  DB: D1Database;
  JOBS: Queue<ChatJob>;
  BOT_TOKEN: string;
  ENCRYPTION_KEY: string;         // base64 от 32 байт
  WEBHOOK_SECRET: string;
  ACCESS_MODE: "public" | "allowlist";
  ALLOWED_USER_IDS: string;       // через запятую
  CLOSED: string;                 // "true" | "false"
  INACTIVE_DAYS: string;          // "90"
  GITHUB_URL: string;
}
