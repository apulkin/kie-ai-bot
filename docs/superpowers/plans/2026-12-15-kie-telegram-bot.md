# Telegram-агрегатор на ключах Kie AI — план сборки

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Бесплатный Telegram-бот на Cloudflare Workers, через который пользователь со своим ключом Kie AI генерирует картинки и видео по фото товара и переписывается с текстовыми моделями; плюс документация, по которой чужой AI-агент развернёт свою копию.

**Architecture:** Один Worker: `fetch` принимает webhook Telegram (`/tg`), уведомления Kie (`/kie/callback`) и служебную настройку (`/admin/setup`); `queue` выполняет долгие запросы к текстовым моделям; `scheduled` досылает зависшие результаты и чистит данные. Состояние — в D1. Логика бота — grammY; все внешние вызовы (Kie, скачивание файлов Telegram) идут через внедряемые зависимости, чтобы тесты работали без сети.

**Tech Stack:** TypeScript, Cloudflare Workers + D1 + Queues + Cron Triggers, Wrangler ^4.173, grammY ^1.48, Vitest ^4.1 + @cloudflare/vitest-pool-workers ^0.23, @cloudflare/workers-types.

**Spec:** `docs/superpowers/specs/2026-12-15-kie-telegram-bot-design.md` — исполнитель читает его вместе с планом.

## Global Constraints

- Только бесплатный тариф Cloudflare: Workers Free (100 000 запросов/сутки, `waitUntil` ≤ 30 с, малый лимит CPU), D1 Free, Queues Free (10 000 операций/сутки ≈ 3 300 сообщений), Cron Triggers. Не кодировать файлы в base64 в JS, не разбирать потоковые (SSE) ответы — только обычные JSON-ответы.
- Ключ Kie пользователя: хранится только зашифрованным (AES-GCM, секрет `ENCRYPTION_KEY`), никогда не пишется в логи и не показывается целиком — только `maskKey()` (последние 4 символа).
- Ссылку на файл Telegram (`https://api.telegram.org/file/bot<токен>/…`) никогда не передавать в Kie или куда-либо ещё — файл скачивается Worker-ом и загружается в Kie.
- Никаких автоматических повторов, которые тратят кредиты: `createTask` и запросы к текстовым моделям не повторяются; очередь чата — `max_retries: 0`.
- Ответы Kie: ошибка = HTTP не 2xx **или** поле `code !== 200` в теле.
- Базы Kie: API `https://api.kie.ai`, загрузка файлов `https://kieai.redpandaai.co`.
- Весь текст интерфейса — в `src/texts.ts`, по-русски. Свои сообщения бота — `parse_mode: "HTML"`; ответы текстовых моделей — простым текстом без `parse_mode`. Любой внешний текст (описание пользователя, `failMsg` от Kie, подписи) вставляется в HTML-сообщения только через `escapeHtml`.
- Все модели — в `src/catalog/models.ts`. Ключ модели (`key`) — латиница, ≤ 12 символов; `callback_data` кнопок ≤ 64 байт.
- Время в базе — миллисекунды Unix (`INTEGER`).
- История чата — последние 20 сообщений на пользователя.
- По умолчанию в шаблоне `ACCESS_MODE=allowlist`, `INACTIVE_DAYS=90`, `CLOSED=false`.
- Порог «мало кредитов» в онбординге — `LOW_BALANCE = 100` кредитов.
- Стартовое сообщение — дословно из §5.1 спецификации (в HTML-разметке, см. Task 6).
- Ветка разработки `feat/v1`; коммиты в конце каждой задачи.

## Review Focus

1. **Telegram повторно присылает тот же update** (Worker ответил медленно/ошибкой) — ожидание: обработан один раз, задача в Kie создана один раз. Тест — Task 7.
2. **Уведомление Kie пришло дважды или одновременно с проверкой по расписанию** — ожидание: результат отправлен в чат один раз. Тест — Task 10.
3. **Фото товара прислано файлом (документом) ради качества** — ожидание: jpg/png/webp принимаются так же, как фото; прочие файлы и файлы > 20 МБ — вежливый отказ. Тест — Task 9.
4. **Пользователь удалил свои данные (`/delete`), пока шла генерация** — ожидание: уведомление Kie не роняет бота, в чат ничего не уходит, задача помечается `failed`. Тест — Task 10.
5. **Пользователь пишет текст, когда бот ждёт нажатия кнопки** (выбор модели/формата) — ожидание: сценарий генерации сбрасывается, текст уходит в чат как обычное сообщение. Тест — Task 9.

---

### Task 1: Каркас проекта, схема БД, тестовая среда

**Files:**
- Create: `package.json`, `tsconfig.json`, `wrangler.example.jsonc`, `vitest.config.ts`, `.gitignore`, `.dev.vars.example`, `migrations/0001_init.sql`, `src/env.ts`, `src/index.ts`, `test/setup.ts`, `test/smoke.test.ts`

**Interfaces:**
- Produces: `Env` (src/env.ts); `export default { fetch, queue, scheduled }` в `src/index.ts` (пока `fetch` отвечает только на `GET /`).

- [ ] **Step 1: Репозиторий и зависимости**

```bash
cd "/Users/andreipulkin/Проекты/51) AI-агрегатор"
git init -b main && git commit --allow-empty -m "chore: init" && git checkout -b feat/v1
npm init -y
npm i grammy@^1.48
npm i -D wrangler@^4.173 typescript @cloudflare/workers-types vitest@^4.1 @cloudflare/vitest-pool-workers@^0.23
```
`package.json` scripts: `"test": "vitest run"`, `"typecheck": "tsc --noEmit"`, `"deploy": "wrangler deploy"`.
`.gitignore`: `node_modules/`, `.wrangler/`, `.dev.vars`, `wrangler.jsonc`.

- [ ] **Step 2: `wrangler.example.jsonc`** (шаблон; рабочий `wrangler.jsonc` создаётся копированием при развёртывании и не коммитится)

```jsonc
{
  "name": "kie-ai-bot",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01",
  "d1_databases": [{ "binding": "DB", "database_name": "kie-ai-bot", "database_id": "REPLACE_WITH_D1_ID", "migrations_dir": "migrations" }],
  "queues": {
    "producers": [{ "binding": "JOBS", "queue": "kie-ai-bot-jobs" }],
    "consumers": [{ "queue": "kie-ai-bot-jobs", "max_batch_size": 1, "max_retries": 0 }]
  },
  "triggers": { "crons": ["*/5 * * * *", "0 3 * * *"] },
  "vars": { "ACCESS_MODE": "allowlist", "ALLOWED_USER_IDS": "", "CLOSED": "false", "INACTIVE_DAYS": "90", "GITHUB_URL": "" }
}
```
Если grammY на Workers требует `compatibility_flags` — добавить по его руководству для Cloudflare Workers.

- [ ] **Step 3: `src/env.ts`**

```ts
export interface Env {
  DB: D1Database;
  JOBS: Queue<ChatJob>;           // ChatJob — из src/jobs/chat-job.ts (Task 11); до Task 11 — Queue<unknown>
  BOT_TOKEN: string;
  ENCRYPTION_KEY: string;         // base64 от 32 байт
  WEBHOOK_SECRET: string;
  ACCESS_MODE: "public" | "allowlist";
  ALLOWED_USER_IDS: string;       // через запятую
  CLOSED: string;                 // "true" | "false"
  INACTIVE_DAYS: string;          // "90"
  GITHUB_URL: string;
}
```
`.dev.vars.example`: `BOT_TOKEN=`, `ENCRYPTION_KEY=`, `WEBHOOK_SECRET=` (пустые).

- [ ] **Step 4: `migrations/0001_init.sql`**

```sql
CREATE TABLE users (
  telegram_id INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL,
  kie_key_enc TEXT,
  onboarding TEXT NOT NULL DEFAULT 'new',      -- new|key|topup|favorites|done
  awaiting_key INTEGER NOT NULL DEFAULT 0,
  favorites TEXT NOT NULL DEFAULT '[]',
  settings TEXT NOT NULL DEFAULT '{}',
  chat_model TEXT,
  flow TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  kind TEXT NOT NULL,                           -- image|video
  model_key TEXT NOT NULL,
  params TEXT NOT NULL,                         -- JSON GenParams
  callback_token TEXT NOT NULL UNIQUE,
  kie_task_id TEXT,
  status TEXT NOT NULL,                         -- creating|pending|delivering|delivered|failed
  status_message_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX tasks_status ON tasks(status, updated_at);
CREATE INDEX tasks_user ON tasks(telegram_id);
CREATE TABLE chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id INTEGER NOT NULL,
  role TEXT NOT NULL,                           -- user|assistant
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX chat_user ON chat_messages(telegram_id, id);
CREATE TABLE pending_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id INTEGER NOT NULL,
  file_id TEXT NOT NULL,
  ext TEXT NOT NULL,                            -- jpg|png|webp
  media_group_id TEXT,
  caption TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX photos_user ON pending_photos(telegram_id, id);
CREATE TABLE media_groups (media_group_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL);
CREATE TABLE processed_updates (update_id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL);
```

- [ ] **Step 5: Тестовая среда.** `vitest.config.ts` и `test/setup.ts` — по README `@cloudflare/vitest-pool-workers` 0.23: тесты выполняются в workerd с привязками из `wrangler.example.jsonc`; миграции из `migrations/` применяются к `env.DB` перед тестами (`readD1Migrations` в конфиге + `applyD1Migrations` в setup). Тестовые значения секретов в конфиге: `BOT_TOKEN="test-token"`, `ENCRYPTION_KEY=` base64 от 32 байт `0x07`, `WEBHOOK_SECRET="test-secret"`; то же значение ключа — константа `TEST_KEY` в `test/fixtures.ts`.

- [ ] **Step 6: Падающий smoke-тест** `test/smoke.test.ts`

```ts
it("GET / отвечает ok", async () => {
  const res = await SELF.fetch("https://bot.test/");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("ok");
});
it("миграции применены", async () => {
  const r = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  expect(r.results.map((x: any) => x.name)).toEqual(expect.arrayContaining(
    ["chat_messages", "media_groups", "pending_photos", "processed_updates", "tasks", "users"]));
});
```
Run: `npm test` → FAIL (нет обработчика).

- [ ] **Step 7: `src/index.ts`** — `fetch`: `GET /` → `200 "ok"`, остальное → `404`; `queue` и `scheduled` — пустые заглушки.

- [ ] **Step 8:** `npm test && npm run typecheck` → PASS.

- [ ] **Step 9: Commit** — `git add -A && git commit -m "chore: scaffold worker, D1 schema, test env"`

---

### Task 2: Утилиты — шифрование ключа и форматирование

**Files:**
- Create: `src/crypto.ts`, `src/format.ts`, `test/crypto.test.ts`, `test/format.test.ts`

**Interfaces:**
- Produces:
  - `encryptSecret(plain: string, keyB64: string): Promise<string>` → `"<iv base64>.<ciphertext base64>"`, AES-GCM 256, новый случайный IV 12 байт на каждый вызов.
  - `decryptSecret(enc: string, keyB64: string): Promise<string>` — бросает при подмене/чужом ключе.
  - `maskKey(key: string): string` → `"••••" + последние 4 символа`.
  - `randomToken(bytes?: number): string` — base64url, по умолчанию 24 байта.
  - `formatCredits(n: number): string` — группы по 3 через U+00A0, десятичная запятая, не больше 1 знака, `,0` отбрасывается.
  - `splitMessage(text: string, limit?: number): string[]` — по умолчанию 4096; режет по последнему `\n` до лимита, иначе жёстко.
  - `escapeHtml(s: string): string` — заменяет `&`, `<`, `>` на сущности.

- [ ] **Step 1: Падающие тесты**

```ts
const K = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
it("шифрует и расшифровывает", async () => {
  const enc = await encryptSecret("kie-secret-key-123", K);
  expect(enc).not.toContain("kie-secret");
  expect(await decryptSecret(enc, K)).toBe("kie-secret-key-123");
});
it("каждый раз новый IV", async () => {
  expect(await encryptSecret("a", K)).not.toBe(await encryptSecret("a", K));
});
it("чужой мастер-ключ не расшифровывает", async () => {
  const other = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
  await expect(decryptSecret(await encryptSecret("a", K), other)).rejects.toThrow();
});
it("maskKey", () => expect(maskKey("abcdef123456")).toBe("••••3456"));
it("randomToken уникален и url-safe", () => {
  const t = randomToken(); expect(t).toMatch(/^[A-Za-z0-9_-]+$/); expect(t).not.toBe(randomToken());
});
it("formatCredits", () => {
  expect(formatCredits(1380)).toBe("1 380");
  expect(formatCredits(24.5)).toBe("24,5");
  expect(formatCredits(24)).toBe("24");
  expect(formatCredits(1234567.04)).toBe("1 234 567");
});
it("splitMessage", () => {
  expect(splitMessage("abc")).toEqual(["abc"]);
  const t = "a".repeat(3000) + "\n" + "b".repeat(3000);
  expect(splitMessage(t)).toEqual(["a".repeat(3000), "b".repeat(3000)]);
  expect(splitMessage("x".repeat(5000)).map(s => s.length)).toEqual([4096, 904]);
});
it("escapeHtml", () => expect(escapeHtml("a<b>&c")).toBe("a&lt;b&gt;&amp;c"));
```
Run: `npx vitest run test/crypto.test.ts test/format.test.ts` → FAIL.

- [ ] **Step 2: Реализовать** `src/crypto.ts` (WebCrypto `crypto.subtle`) и `src/format.ts` (форматирование вручную, без `Intl` — разные ICU дают разные пробелы).

- [ ] **Step 3:** те же тесты → PASS.

- [ ] **Step 4: Commit** — `git commit -am "feat: key encryption and formatting utils"` (с `git add` новых файлов).

---

### Task 3: Слой данных (D1)

**Files:**
- Create: `src/types.ts`, `src/db/users.ts`, `src/db/tasks.ts`, `src/db/chat.ts`, `src/db/photos.ts`, `src/db/updates.ts`, `src/db/maintenance.ts`, `test/db.test.ts`

**Interfaces:**
- Consumes: `encryptSecret`, `decryptSecret` (Task 2).
- Produces (`src/types.ts`):

```ts
export type Kind = "image" | "video";
export type Onboarding = "new" | "key" | "topup" | "favorites" | "done";
export type Step = "choose_kind" | "choose_model" | "await_prompt" | "await_question" | "choose_aspect" | "choose_duration";
export interface Flow { step: Step; kind?: Kind; modelKey?: string; prompt?: string; aspect?: string; duration?: number; withPhotos: boolean; }
export interface PhotoRef { fileId: string; ext: "jpg" | "png" | "webp"; }
export interface GenParams { kind: Kind; modelKey: string; prompt: string; aspect: string; duration?: number; photos: PhotoRef[]; }
export interface UserRow {
  telegramId: number; chatId: number; kieKeyEnc: string | null; onboarding: Onboarding; awaitingKey: boolean;
  favorites: string[]; settings: { defaultAspect?: string }; chatModel: string | null; flow: Flow | null;
  createdAt: number; lastSeenAt: number;
}
export type TaskStatus = "creating" | "pending" | "delivering" | "delivered" | "failed";
export interface TaskRow {
  id: number; telegramId: number; chatId: number; kind: Kind; modelKey: string; params: GenParams;
  callbackToken: string; kieTaskId: string | null; status: TaskStatus; statusMessageId: number | null;
  createdAt: number; updatedAt: number;
}
```
- Produces (функции; первый аргумент — `db: D1Database`):
  - users: `getUser(db, id): Promise<UserRow|null>`; `touchUser(db, id, chatId, now): Promise<UserRow>` (создаёт с `onboarding='new'`; `last_seen_at` обновляет, только если старше 24 ч); `updateUser(db, id, patch: Partial<Omit<UserRow,"telegramId"|"createdAt">>): Promise<void>`; `setKieKey(db, id, plainKey, encKeyB64): Promise<void>`; `getKieKey(db, id, encKeyB64): Promise<string|null>`; `deleteUserData(db, id): Promise<void>` (users, tasks, chat_messages, pending_photos).
  - tasks: `insertTask(db, t: {telegramId; chatId; kind; modelKey; params; callbackToken; now}): Promise<number>` (status `creating`); `setTaskCreated(db, id, kieTaskId, statusMessageId, now)` (→ `pending`); `setTaskStatus(db, id, status, now)`; `setStatusMessage(db, id, messageId)`; `getTaskRow(db, id)`; `getTaskByToken(db, token)`; `claimTask(db, id, now, staleMs = 600_000): Promise<boolean>`; `listStaleTasks(db, now, olderThanMs = 180_000, limit = 20): Promise<TaskRow[]>`.
  - chat: `addChatMessage(db, id, role: "user"|"assistant", content, now)`; `getHistory(db, id, limit = 20): Promise<{role; content}[]>` (старые → новые); `pruneHistory(db, id, keep = 20)`; `clearHistory(db, id)`.
  - photos: `addPendingPhoto(db, p: {telegramId; fileId; ext; mediaGroupId: string|null; caption: string|null; now}): Promise<{firstInGroup: boolean}>`; `getPendingPhotos(db, id): Promise<(PhotoRef & {caption: string|null})[]>` (по порядку прихода); `clearPendingPhotos(db, id)`; `setPendingPhotos(db, id, photos: PhotoRef[], now)`.
  - updates: `markUpdateProcessed(db, updateId, now): Promise<boolean>` — `true`, если update новый.
  - maintenance: `deleteInactiveUsers(db, cutoff): Promise<number>` (всё, что у `deleteUserData`, для `last_seen_at < cutoff`); `wipeAll(db)`; `pruneOld(db, now)` (processed_updates и media_groups старше 2 суток, pending_photos старше 1 суток, tasks `delivered|failed` старше 30 суток).

- [ ] **Step 1: Падающие тесты** `test/db.test.ts` (каждый тест чистит таблицы в `beforeEach`):

```ts
it("touchUser создаёт нового пользователя", async () => {
  const u = await touchUser(env.DB, 1, 1, 1000);
  expect(u).toMatchObject({ telegramId: 1, onboarding: "new", favorites: [], flow: null, awaitingKey: false });
});
it("ключ хранится зашифрованным", async () => {
  await touchUser(env.DB, 1, 1, 0);
  await setKieKey(env.DB, 1, "kie-plain-key-0001", TEST_KEY);
  const raw = await env.DB.prepare("SELECT kie_key_enc FROM users").first<string>("kie_key_enc");
  expect(raw).not.toContain("kie-plain");
  expect(await getKieKey(env.DB, 1, TEST_KEY)).toBe("kie-plain-key-0001");
});
it("updateUser сохраняет flow и favorites как JSON", async () => {
  await touchUser(env.DB, 1, 1, 0);
  await updateUser(env.DB, 1, { flow: { step: "await_prompt", withPhotos: true }, favorites: ["nbpro"] });
  expect(await getUser(env.DB, 1)).toMatchObject({ flow: { step: "await_prompt", withPhotos: true }, favorites: ["nbpro"] });
});
it("claimTask выдаёт задачу только одному", async () => {
  const id = await insertTask(env.DB, { telegramId: 1, chatId: 1, kind: "image", modelKey: "nbpro", params: P, callbackToken: "t1", now: 0 });
  await setTaskCreated(env.DB, id, "kie-1", 5, 0);
  expect(await claimTask(env.DB, id, 1000)).toBe(true);
  expect(await claimTask(env.DB, id, 1000)).toBe(false);
  expect(await claimTask(env.DB, id, 1000 + 600_001)).toBe(true); // зависшая доставка
});
it("listStaleTasks: pending старше 3 минут", async () => { /* pending с updated_at=0 при now=180_001 → в списке; при now=100_000 → нет */ });
it("альбом: первое фото — firstInGroup, остальные — нет, новое фото сбрасывает альбом", async () => {
  const add = (fileId: string, g: string | null) => addPendingPhoto(env.DB, { telegramId: 1, fileId, ext: "jpg", mediaGroupId: g, caption: null, now: 0 });
  expect(await add("a", "g1")).toEqual({ firstInGroup: true });
  expect(await add("b", "g1")).toEqual({ firstInGroup: false });
  expect((await getPendingPhotos(env.DB, 1)).map(p => p.fileId)).toEqual(["a", "b"]);
  expect(await add("c", null)).toEqual({ firstInGroup: true });
  expect((await getPendingPhotos(env.DB, 1)).map(p => p.fileId)).toEqual(["c"]);
});
it("markUpdateProcessed: второй раз false", async () => {
  expect(await markUpdateProcessed(env.DB, 42, 0)).toBe(true);
  expect(await markUpdateProcessed(env.DB, 42, 0)).toBe(false);
});
it("история: хранит последние 20", async () => { /* 25 сообщений → pruneHistory → getHistory длиной 20, первое — №6 */ });
it("deleteInactiveUsers удаляет неактивных со всеми данными", async () => { /* user last_seen=0, cutoff=1 → 1; users/tasks/chat/photos пусты */ });
it("wipeAll очищает все таблицы", async () => { /* … */ });
```
(`P` — валидный `GenParams`; `P` и `TEST_KEY` — в `test/fixtures.ts`.)
Run: `npx vitest run test/db.test.ts` → FAIL.

- [ ] **Step 2: Реализовать репозитории.** `addPendingPhoto` — одним `db.batch`, чтобы альбом, пришедший параллельными запросами, не терял фото:

```
если mediaGroupId:
  DELETE FROM pending_photos WHERE telegram_id=? AND (media_group_id IS NULL OR media_group_id != ?)
  INSERT INTO pending_photos …
  INSERT OR IGNORE INTO media_groups(media_group_id, created_at) VALUES (?, ?)
  firstInGroup = (meta.changes последней вставки === 1)
иначе:
  DELETE FROM pending_photos WHERE telegram_id=?
  INSERT INTO pending_photos …
  firstInGroup = true
```
`claimTask`: `UPDATE tasks SET status='delivering', updated_at=?now WHERE id=? AND (status='pending' OR (status='delivering' AND updated_at < ?now - staleMs))` → `meta.changes === 1`.

- [ ] **Step 3:** `npx vitest run test/db.test.ts` → PASS.

- [ ] **Step 4: Commit** — `feat: D1 repositories`

---

### Task 4: Клиент Kie AI

**Files:**
- Create: `src/kie/client.ts`, `src/kie/errors.ts`, `test/kie-client.test.ts`

**Interfaces:**
- Produces:

```ts
export class KieError extends Error { constructor(public code: number, message: string); }
export type KieErrorKind = "bad_key" | "no_credits" | "key_limit" | "rate_limit" | "model_gone" | "timeout" | "other";
export function classifyKieError(e: unknown): KieErrorKind; // 401→bad_key, 402→no_credits, 433→key_limit, 429→rate_limit, 410→model_gone, 408→timeout, иначе other
export interface KieTask { state: "waiting" | "queuing" | "generating" | "success" | "fail"; resultUrls: string[]; creditsConsumed?: number; failMsg?: string; }
export type ChatPart = { type: "text"; text: string } | { type: "image"; url: string };
export interface ChatMsg { role: "user" | "assistant"; content: string | ChatPart[]; }
export interface KieClient {
  getCredits(): Promise<number>;                                            // GET /api/v1/chat/credit
  uploadFile(file: Blob, fileName: string): Promise<string>;                // POST {upload}/api/file-stream-upload → data.downloadUrl
  createTask(body: { model: string; input: Record<string, unknown> }, callBackUrl: string, path?: string): Promise<string>; // по умолчанию /api/v1/jobs/createTask → data.taskId
  getTask(taskId: string, path?: string): Promise<KieTask>;                 // по умолчанию /api/v1/jobs/recordInfo?taskId=
  chat(model: ChatModel, messages: ChatMsg[], system: string): Promise<{ text: string; credits?: number }>;
}
export function createKieClient(apiKey: string, opts?: { fetchFn?: typeof fetch; apiBase?: string; uploadBase?: string }): KieClient;
```
(`ChatModel` — из `src/catalog/models.ts`, Task 5; в этой задаче объявить его там минимально: `{ key; title; api: "chat-openai" | "chat-anthropic"; kieModel: string; path?: string; vision: boolean }` — Task 5 расширит.)

Правила:
- Заголовок `Authorization: Bearer <apiKey>` во всех запросах.
- `uploadFile`: multipart, поля `file`, `uploadPath="kie-bot"`, `fileName`.
- `getTask`: `resultUrls` берётся из `JSON.parse(data.resultJson).resultUrls`, иначе из `data.response.resultUrls`, иначе из `data.info.resultUrls` (формат Veo).
- `chat`, `api="chat-openai"`: `POST {apiBase}{model.path}` с `{ model: model.kieModel, messages: [{role:"system", content: system}, …], stream: false }`; картинки — `{type:"image_url", image_url:{url}}`; текст — `choices[0].message.content`; кредиты — поле `credits_consumed`, если есть.
- `chat`, `api="chat-anthropic"`: `POST {apiBase}/anthropic/v1/messages`, заголовок `anthropic-version: 2023-06-01`, тело `{ model, max_tokens: 4096, system, messages }`; картинки — `{type:"image", source:{type:"url", url}}`; текст — склейка `content[].text`.
- Ошибки: HTTP не 2xx или `code` в теле ≠ 200 → `KieError(code ?? status, msg ?? statusText)`. Текст ошибки не содержит ключ.

- [ ] **Step 1: Падающие тесты** (фейковый `fetchFn` записывает запросы и отдаёт заготовленные ответы):

```ts
it("getCredits", async () => {
  const { fetchFn, calls } = fakeFetch([{ code: 200, msg: "success", data: 100.5 }]);
  expect(await createKieClient("k-123", { fetchFn }).getCredits()).toBe(100.5);
  expect(calls[0].url).toBe("https://api.kie.ai/api/v1/chat/credit");
  expect(calls[0].headers.get("authorization")).toBe("Bearer k-123");
});
it("ошибка в теле при HTTP 200 → KieError", async () => {
  const { fetchFn } = fakeFetch([{ code: 401, msg: "You do not have access permissions" }]);
  const e = await createKieClient("k", { fetchFn }).getCredits().catch(x => x);
  expect(e).toBeInstanceOf(KieError); expect(e.code).toBe(401); expect(classifyKieError(e)).toBe("bad_key");
});
it("createTask шлёт model, input, callBackUrl", async () => {
  const { fetchFn, calls } = fakeFetch([{ code: 200, data: { taskId: "t-1" } }]);
  const id = await createKieClient("k", { fetchFn }).createTask({ model: "nano-banana-pro", input: { prompt: "x" } }, "https://w/kie/callback?t=abc");
  expect(id).toBe("t-1");
  expect(calls[0].url).toBe("https://api.kie.ai/api/v1/jobs/createTask");
  expect(await calls[0].json()).toEqual({ model: "nano-banana-pro", input: { prompt: "x" }, callBackUrl: "https://w/kie/callback?t=abc" });
});
it("getTask разбирает resultJson", async () => {
  const { fetchFn } = fakeFetch([{ code: 200, data: { state: "success", resultJson: JSON.stringify({ resultUrls: ["https://r/1.png"] }), creditsConsumed: 24 } }]);
  expect(await createKieClient("k", { fetchFn }).getTask("t-1")).toEqual({ state: "success", resultUrls: ["https://r/1.png"], creditsConsumed: 24, failMsg: undefined });
});
it("uploadFile шлёт multipart на хост загрузки", async () => { /* url = https://kieai.redpandaai.co/api/file-stream-upload; ответ data.downloadUrl возвращается */ });
it("chat openai-формат", async () => { /* path /gemini-4-argon-openai/v1/chat/completions; system первым сообщением; ответ choices[0].message.content; credits_consumed → credits */ });
it("chat anthropic-формат", async () => { /* url https://api.kie.ai/anthropic/v1/messages; заголовок anthropic-version; content[].text склеен */ });
it("classifyKieError", () => {
  expect([402, 433, 429, 410, 408, 500].map(c => classifyKieError(new KieError(c, "")))).toEqual(["no_credits", "key_limit", "rate_limit", "model_gone", "timeout", "other"]);
});
```
Run → FAIL.

- [ ] **Step 2: Реализовать** `src/kie/errors.ts`, `src/kie/client.ts`.
- [ ] **Step 3:** тесты → PASS.
- [ ] **Step 4: Commit** — `feat: Kie AI client`

---

### Task 5: Каталог моделей и шаги сценария

**Files:**
- Create/Modify: `src/catalog/models.ts`, `src/catalog/flow.ts`, `test/catalog.test.ts`

**Interfaces:**
- Produces:

```ts
export interface MediaModel {
  key: string; title: string; description: string; category: Kind; recommended: boolean;
  kieModel: string;              // id без входного фото
  kieModelWithImage?: string;    // id с входными фото, если другой
  maxImages: number;             // 0 — фото не принимает
  aspects: string[];             // первый — по умолчанию
  durations?: number[];          // только видео; первый — по умолчанию (самый короткий)
  typicalSeconds: number;
  createPath?: string; statusPath?: string;   // если не стандартные /api/v1/jobs/*
  buildInput(p: { prompt: string; aspect: string; duration?: number; imageUrls: string[] }): Record<string, unknown>;
}
export interface ChatModel { key: string; title: string; description: string; category: "text"; recommended: boolean; api: "chat-openai" | "chat-anthropic"; kieModel: string; path?: string; vision: boolean; }
export type AnyModel = MediaModel | ChatModel;
export const MODELS: AnyModel[];
export function byKey(key: string): AnyModel | undefined;
export function modelsOf(category: Kind | "text"): AnyModel[];
export function buildTaskBody(m: MediaModel, p: GenParams, imageUrls: string[]): { model: string; input: Record<string, unknown> };
export function orderedAspects(m: MediaModel, preferred?: string): string[]; // preferred первым, если модель его поддерживает
// src/catalog/flow.ts
export function nextStep(flow: Flow, model: MediaModel | undefined): Step | "start"; // kind → model → prompt → aspect → duration(если у модели есть durations) → start
```

- [ ] **Step 1: Сверить id и поля с документацией Kie** (`https://docs.kie.ai/llms.txt` → страницы `market/google/pro-image-to-image.md`, `market/google/nano-banana-3.md`, `market/gpt/gpt-image-2-image-to-image.md`, `market/seedream/5-5-image-to-image.md`, `market/flux2/pro-image-to-image.md`, `veo3-api/generate-veo-3-video.md`, `market/kling/kling-3-0.md` и страницы Kling 4.0, `market/bytedance/seedance-2-5.md`, `market/gemini/gemini-4-argon-openai.md`, `market/chat/claude-code-integration.md`). Найти: id текстовых вариантов (text-to-image), есть ли Kling 4.0 в формате createTask, отдельные пути создания/статуса у Veo 3.1, id Claude, есть ли GPT и DeepSeek в формате chat-completions. **Документация главнее таблицы ниже**: расхождения исправить в каталоге и перечислить в сообщении коммита. GPT/DeepSeek добавить, только если найден путь chat-completions; иначе не добавлять.

Стартовая таблица (картинки: `resolution`/`size` = `2K` — высоты 1K не хватает для карточки 1080×1440):

| key | title | kieModel / WithImage | фото: поле, max | aspects | прочие поля input |
|---|---|---|---|---|---|
| `nbpro` | Nano Banana Pro | `nano-banana-pro` | `image_input`, 8 | 3:4, 1:1, 9:16, 4:3, 16:9 | `resolution:"2K"`, `output_format:"png"` |
| `nb3` | Nano Banana 3 | `nano-banana-3` | `image_input`, 14 | те же | `resolution:"2K"`, `output_format:"png"` |
| `gptimg2` | GPT Image 2 | текстовый id из доков / `gpt-image-2-image-to-image` | `input_urls`, 16 | по докам, 3:4 первым | `resolution:"2K"` |
| `sd55` | Seedream 5.5 | текстовый id из доков / `seedream/5-5-image-to-image` | `image_urls`, 10 | 3:4, 1:1, 9:16, 4:3, 16:9 | `size:"2K"`, `output_format:"png"` |
| `flux2p` | Flux 2 Pro | текстовый id из доков / `flux-2/pro-image-to-image` | `input_urls`, 8 | 3:4, 1:1, 9:16, 4:3, 16:9 | `resolution:"2K"` |
| `veo31` | Veo 3.1 | `veo-3-1` | `image_urls`, 1 | 9:16, 16:9 | `model:"veo3_lite"`, `generation_type` по наличию фото, `resolution:"1080p"`; durations 4, 6, 8 |
| `kling` | Kling | `kling-3.0/video` (или 4.0) | `image_urls`, 1 | 9:16, 1:1, 16:9 | `mode:"std"`, `sound:false`, `multi_shots:false`, `duration` строкой; durations 5, 10 |
| `sd25` | Seedance 2.5 | `bytedance/seedance-2-5` | `first_frame_url` (строка), 1 | 3:4, 9:16, 1:1, 16:9 | `resolution:"1080p"`, `generate_audio:false`; durations 5, 10 |
| `sonnet` | Claude Sonnet 5.5 | `claude-sonnet-5-5` | chat-anthropic, vision | — | — |
| `opus` | Claude Opus 5.5 | `claude-opus-5-5` | chat-anthropic, vision | — | — |
| `gemini4` | Gemini 4 Argon | id из доков, `path:"/gemini-4-argon-openai/v1/chat/completions"` | chat-openai, vision | — | — |

`recommended: true` — ровно `nbpro`, `sd55`, `kling`, `veo31`, `sonnet`, `gemini4`. `typicalSeconds`: картинки 30–60, видео 120–180. `description` — одна строка по-русски, чем модель хороша.

- [ ] **Step 2: Падающие тесты**

```ts
it("ключи уникальны и короткие", () => {
  const keys = MODELS.map(m => m.key);
  expect(new Set(keys).size).toBe(keys.length);
  keys.forEach(k => expect(k).toMatch(/^[a-z0-9]{1,12}$/));
});
it("рекомендованные — как в спецификации", () => {
  expect(MODELS.filter(m => m.recommended).map(m => m.key).sort()).toEqual(["gemini4", "kling", "nbpro", "sd55", "sonnet", "veo31"]);
});
it("3:4 первым там, где поддерживается", () => {
  for (const m of [...modelsOf("image"), ...modelsOf("video")] as MediaModel[])
    if (m.aspects.includes("3:4")) expect(m.aspects[0]).toBe("3:4");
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
it("orderedAspects ставит предпочтение первым", () => {
  expect(orderedAspects(byKey("nbpro") as MediaModel, "1:1")[0]).toBe("1:1");
  expect(orderedAspects(byKey("veo31") as MediaModel, "3:4")[0]).toBe("9:16");
});
it("nextStep", () => {
  const img = byKey("nbpro") as MediaModel, vid = byKey("kling") as MediaModel;
  expect(nextStep({ step: "choose_kind", withPhotos: true }, undefined)).toBe("choose_kind");
  expect(nextStep({ step: "choose_model", kind: "image", withPhotos: true }, undefined)).toBe("choose_model");
  expect(nextStep({ step: "choose_model", kind: "image", modelKey: "nbpro", withPhotos: true }, img)).toBe("await_prompt");
  expect(nextStep({ step: "await_prompt", kind: "image", modelKey: "nbpro", prompt: "x", withPhotos: true }, img)).toBe("choose_aspect");
  expect(nextStep({ step: "choose_aspect", kind: "image", modelKey: "nbpro", prompt: "x", aspect: "3:4", withPhotos: true }, img)).toBe("start");
  expect(nextStep({ step: "choose_aspect", kind: "video", modelKey: "kling", prompt: "x", aspect: "9:16", withPhotos: true }, vid)).toBe("choose_duration");
});
```
Run → FAIL.

- [ ] **Step 3: Реализовать** каталог (по одной записи на модель, `buildInput` у каждой) и `nextStep`. `buildTaskBody` обрезает `imageUrls` до `maxImages` и выбирает `kieModelWithImage ?? kieModel`, если фото есть.
- [ ] **Step 4:** тесты → PASS.
- [ ] **Step 5: Commit** — `feat: model catalog` (+ перечень расхождений с исходной таблицей).

---

### Task 6: Тексты и клавиатуры

**Files:**
- Create: `src/texts.ts`, `src/bot/keyboards.ts`, `test/texts.test.ts`

**Interfaces:**
- Produces: `T` — объект со всеми строками и функциями-шаблонами; константы `KIE_TERMS_URL = "https://kie.ai/terms-of-use"`, `KIE_API_KEY_URL = "https://kie.ai/api-key"`, `KIE_TOPUP_URL = "https://kie.ai/pricing"` (заменить на точную страницу пополнения на шаге развёртывания); `MENU` — подписи кнопок главного меню. Клавиатуры: `mainMenu(): Keyboard`; `favoritesKeyboard(category, favorites: string[]): InlineKeyboard`; `modelsKeyboard(models: AnyModel[], withAll: boolean): InlineKeyboard`; `aspectsKeyboard(aspects: string[]): InlineKeyboard`; `durationsKeyboard(durations: number[]): InlineKeyboard`; `resultKeyboard(taskId: number): InlineKeyboard`.

Зафиксированные значения:
- `MENU = { image: "🖼 Картинка", video: "🎬 Видео", chat: "💬 Чат", balance: "💰 Баланс", settings: "⚙️ Настройки" }`; раскладка — §5.2 спецификации.
- `T.welcome` — дословно (HTML):

```
👋 <b>Привет! Это бесплатный бот для работы с нейросетями</b>

GPT, Claude, Gemini, Nano Banana, Veo, Kling и другие топовые модели — в одном чате.

<b>Как это работает</b>
Бот подключается к вашему личному счёту на платформе Kie AI. Вы платите только Kie и только за то, что сгенерировали. Бот бесплатный и комиссию не берёт.

<b>Почему это выгодно</b>
• Никаких подписок — платите за каждую генерацию
• Купленные кредиты не сгорают
• Пополнение российской картой или через СБП
• Одна оплата вместо отдельной подписки на каждый сервис

<b>Для старта нужно 3 шага (около 5 минут)</b>
1. Зарегистрироваться на Kie AI и получить API-ключ
2. Пополнить баланс
3. Выбрать модели, которыми будете пользоваться

Пользуясь Kie AI, вы принимаете <a href="https://kie.ai/terms-of-use">условия использования платформы</a>.
```
- Кнопки: `"🚀 Начать настройку"` (`ob:start`), `"Я пополнил — проверить баланс"` (`ob:topped`), `"Пропустить"` (`ob:skip`), `"Все модели"` (`gen:all`), `"Далее →"` / `"Готово"` (`fav:n:<category>`), `"🔁 Ещё вариант"` (`res:again:<id>`), `"✏️ Изменить запрос"` (`res:edit:<id>`), `"Попробовать снова"` (`res:again:<id>`).
- Шаблоны: `T.generating(title, sec)` → `"⏳ Генерирую… <title>, обычно ~<sec> сек"`; `T.spent(spent, left)` → `"Списано <spent> кр., осталось <left>"` (числа через `formatCredits`); `T.keyAccepted(masked, credits)` → `"Ключ принят (<masked>). На балансе <credits> кредитов"`; `T.finish` → `"Пришлите фото товара — сделаю из него картинку или видео. Или просто напишите вопрос"`; `T.failed(msg)` → причина + `"Кредиты за неудачную генерацию не списываются"`; `T.errors[kind: KieErrorKind]` — по §5.6 («Ключ не работает. Пришлите новый», «Недостаточно кредитов…», «Достигнут лимит расхода на этом ключе…», «Слишком много запросов, попробуйте через минуту», «Модель больше недоступна в Kie, выберите другую», «Kie не ответил вовремя…», «Что-то пошло не так…»); `T.privateBot(userId, githubUrl)` — «Это личный бот… Ваш Telegram ID: <id>» + ссылка «развернуть свой»; `T.closed(githubUrl)`; `T.privacy(inactiveDays)` — состав данных по §5.7 и срок автоудаления; `T.keyInstructions` — шаги: зарегистрироваться на kie.ai → открыть `KIE_API_KEY_URL` → создать **отдельный** ключ для бота, при возможности с лимитом расхода → прислать ключ сообщением («сообщение с ключом бот сразу удалит»).
- Остальные тексты исполнитель пишет сам по §5 спецификации.

- [ ] **Step 1: Падающие тесты**

```ts
it("стартовое сообщение дословно по спецификации", () => {
  expect(T.welcome).toBe(WELCOME_FROM_SPEC); // строка выше, вставленная в тест
});
it("шаблоны", () => {
  expect(T.spent(24, 1380)).toBe("Списано 24 кр., осталось 1 380");
  expect(T.generating("Kling", 180)).toBe("⏳ Генерирую… Kling, обычно ~180 сек");
});
it("у каждого KieErrorKind есть текст", () => {
  for (const k of ["bad_key", "no_credits", "key_limit", "rate_limit", "model_gone", "timeout", "other"]) expect(T.errors[k]).toBeTruthy();
});
it("callback_data всех кнопок ≤ 64 байт", () => {
  const kbs = [favoritesKeyboard("image", ["nbpro"]), modelsKeyboard(MODELS, true), aspectsKeyboard(["3:4"]), durationsKeyboard([5, 10]), resultKeyboard(2_147_483_647)];
  for (const kb of kbs) for (const row of kb.inline_keyboard) for (const b of row)
    if ("callback_data" in b) expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64);
});
it("избранные отмечены ✅", () => {
  const labels = favoritesKeyboard("image", ["nbpro"]).inline_keyboard.flat().map(b => b.text);
  expect(labels).toContain("✅ Nano Banana Pro");
});
```
Run → FAIL.

- [ ] **Step 2: Реализовать.** Форматы `callback_data`: `fav:t:<key>` (переключить), `fav:n:<category>` (далее), `gen:k:image|video|ask`, `gen:m:<key>`, `gen:all`, `gen:a:<ratio>`, `gen:d:<sec>`, `res:again:<id>`, `res:edit:<id>`, `chat:m:<key>`, `chat:new`, `set:key|fav|ar|del`, `set:ar:<ratio>`, `del:yes|no`, `ob:start|topped|skip|resume`.
- [ ] **Step 3:** тесты → PASS.
- [ ] **Step 4: Commit** — `feat: UI texts and keyboards`

---

### Task 7: Ядро бота — маршрутизация, доступ, защита от повторов, настройка webhook

**Files:**
- Create: `src/bot/context.ts`, `src/bot/create-bot.ts`, `src/bot/access.ts`, `src/routes.ts`, `test/helpers/harness.ts`, `test/core.test.ts`
- Modify: `src/index.ts`

**Interfaces:**
- Consumes: репозитории (Task 3), `createKieClient` (Task 4), `T`, клавиатуры (Task 6).
- Produces:

```ts
// src/bot/context.ts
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
// src/bot/create-bot.ts
export function createBot(env: Env, deps: Deps, botInfo: UserFromGetMe): Bot<MyContext>;
// src/bot/access.ts
export function accessDecision(env: Env, userId: number): "ok" | "closed" | "private";
// src/routes.ts — обработчики маршрутов отделены от index.ts, чтобы тесты подставляли бота харнесса
export async function handleTelegram(req: Request, env: Env, getBot: () => Promise<Bot<MyContext>>, now: number): Promise<Response>;
export async function handleSetup(req: Request, env: Env, api: Api): Promise<Response>;
// handleKieCallback добавляет Task 10
```
- `createBot` подключает по порядку: (1) доступ — `closed` → `T.closed`, `private` → `T.privateBot(id, GITHUB_URL)`, дальше не идёт, в БД не пишет; (2) `touchUser` → `ctx.user`; (3) обработчики из Tasks 8–12 (`registerOnboarding(bot)`, `registerGeneration(bot)`, `registerChat(bot)`, `registerSettings(bot)` — каждая задача добавляет свой вызов); (4) `bot.catch` — лог `error.message` (без ключей) и `T.errors.other` пользователю.
- `src/index.ts` только собирает зависимости и вызывает функции из `src/routes.ts`. Маршруты:
  - `POST /tg` (путь без секрета — проверки заголовка достаточно; это намеренное упрощение §6.2): пустой `WEBHOOK_SECRET` или заголовок `X-Telegram-Bot-Api-Secret-Token` ≠ `WEBHOOK_SECRET` → `401`. Иначе `markUpdateProcessed(update_id)`; если `false` → `200` без обработки. Иначе `bot.handleUpdate(update)`; любые исключения ловятся, ответ всегда `200`.
  - `POST /admin/setup`: `Authorization: Bearer <WEBHOOK_SECRET>`, иначе `401`. Вызывает `setWebhook({url: origin+"/tg", secret_token, allowed_updates: ["message","callback_query"]})`, `setMyCommands` (start, balance, new, models, key, delete, privacy, help, about — описания по-русски), `setMyDescription`/`setMyShortDescription` (тексты из `T`); отвечает JSON `getWebhookInfo`.
  - `botInfo` — `getMe` один раз на изолят (кэш в переменной модуля).
- `test/helpers/harness.ts`:

```ts
export interface Harness {
  bot: Bot<MyContext>; env: Env; calls: { method: string; payload: any }[]; kie: FakeKie; queued: ChatJob[];
  post(update: Update): Promise<Response>;                      // через handleTelegram с верным секретом
  text(t: string, o?: { userId?: number }): Promise<void>;
  photo(o?: { fileId?: string; caption?: string; mediaGroupId?: string; userId?: number }): Promise<void>;
  document(o: { fileId?: string; mimeType: string; fileName: string; fileSize?: number; userId?: number }): Promise<void>;
  press(data: string, o?: { userId?: number }): Promise<void>;
  sent(method?: string): { method: string; payload: any }[];   // вызовы Bot API, по умолчанию sendMessage
  onboard(userId?: number): Promise<void>;                     // пользователь с ключом "test-kie-key-0001", onboarding="done", favorites = рекомендованные
  flush(): Promise<void>;                                      // дождаться всех waitUntil
}
export function makeHarness(env?: Partial<Env>): Promise<Harness>;
export class FakeKie implements KieClient { credits: number; calls: { method: string; args: any[] }[]; nextError?: KieError; tasks: Map<string, KieTask>; chatReply: { text: string; credits?: number }; }
export function photoUpdate(o: { updateId: number; userId?: number; fileId?: string }): Update;
```
Bot API подменяется через `bot.api.config.use((prev, method, payload) => …)`: вызов записывается, возвращается правдоподобный `result` (`sendMessage` → `{message_id: n++, …}`, `getFile` → `{file_path: "photos/x.jpg"}`). `fetchFn` харнесса отдаёт `Blob` для файлов Telegram и результатов.

- [ ] **Step 1: Падающие тесты** `test/core.test.ts`

```ts
it("webhook без секрета → 401", async () => {
  expect((await SELF.fetch("https://bot.test/tg", { method: "POST", body: "{}" })).status).toBe(401);
});
it("повтор того же update_id обрабатывается один раз", async () => {   // Review Focus 1
  const h = await makeHarness(); await h.onboard();
  const upd = photoUpdate({ updateId: 777 });
  await h.post(upd); await h.post(upd);
  expect(h.sent().filter(c => c.payload.text?.includes("Что сделать")).length).toBe(1);
});
it("allowlist: чужой получает свой ID и ссылку, в БД не попадает", async () => {
  const h = await makeHarness({ ACCESS_MODE: "allowlist", ALLOWED_USER_IDS: "1", GITHUB_URL: "https://github.com/x/y" });
  await h.text("привет", { userId: 2 });
  expect(h.sent()[0].payload.text).toContain("2");
  expect(h.sent()[0].payload.text).toContain("https://github.com/x/y");
  expect(await getUser(h.env.DB, 2)).toBeNull();
});
it("CLOSED: любое сообщение → текст о закрытии", async () => {
  const h = await makeHarness({ CLOSED: "true", ACCESS_MODE: "public" });
  await h.text("/start");
  expect(h.sent()[0].payload.text).toBe(T.closed(h.env.GITHUB_URL));
});
it("/admin/setup требует секрет", async () => {
  expect((await SELF.fetch("https://bot.test/admin/setup", { method: "POST" })).status).toBe(401);
});
```
Run → FAIL.

- [ ] **Step 2: Реализовать** `context.ts`, `access.ts`, `create-bot.ts`, маршруты в `index.ts`, харнесс.
- [ ] **Step 3:** тесты → PASS; `npm run typecheck` → без ошибок.
- [ ] **Step 4: Commit** — `feat: bot core, access control, update dedupe, webhook setup`

---

### Task 8: Онбординг

**Files:**
- Create: `src/bot/onboarding.ts`, `test/onboarding.test.ts`
- Modify: `src/bot/create-bot.ts` (вызов `registerOnboarding`)

**Interfaces:**
- Consumes: `Deps.kie`, `setKieKey`, `updateUser`, `T`, `favoritesKeyboard`, `mainMenu`, `LOW_BALANCE`.
- Produces: `registerOnboarding(bot: Bot<MyContext>): void`; `requireReady(ctx: MyContext): Promise<boolean>` — `true`, если есть ключ и `onboarding="done"`; иначе отвечает «Сначала завершите настройку» с кнопкой `ob:resume` и возвращает `false` (используют Tasks 9, 11, 12).

Поведение (§5.1 спецификации):
- `/start`: `onboarding≠"done"` → `T.welcome` (HTML, без превью ссылок) + кнопка `ob:start`. `onboarding="done"` → `T.welcomeBack` + `mainMenu()`.
- `ob:start` → `onboarding="key"`, `awaitingKey=true`, `T.keyInstructions`.
- Текст при `awaitingKey`: **сначала** удалить сообщение пользователя (`deleteMessage`, ошибки игнорировать), затем: пробелы внутри или длина < 16 → `T.keyBadFormat`; иначе `kie(key).getCredits()`: успех → `setKieKey`, `awaitingKey=false`, `T.keyAccepted(maskKey(key), credits)`; далее, если `onboarding≠"done"`: `credits < LOW_BALANCE` → `onboarding="topup"`, `T.topup` + кнопки `ob:topped`, `ob:skip` и ссылка `KIE_TOPUP_URL`; иначе — экран избранного. `KieError` → `T.errors[classifyKieError(e)]`, ключ остаётся ожидаемым.
- `ob:topped` → баланс; `≥ LOW_BALANCE` → экран избранного; иначе «Пока N кредитов» + те же кнопки. `ob:skip` → экран избранного.
- Экран избранного: при первом входе `favorites` пуст → заполнить рекомендованными. Три экрана по порядку image → video → text; `fav:t:<key>` переключает и перерисовывает (`editMessageReplyMarkup`); `fav:n:<category>` → следующий экран; после text: при онбординге — `onboarding="done"`, `T.finish` + `mainMenu()`; при вызове из `/models` — «Сохранено» + `mainMenu()`.
- `ob:resume` → продолжить с текущего `onboarding`.

- [ ] **Step 1: Падающие тесты**

```ts
it("/start новому пользователю — приветствие и кнопка настройки", async () => {
  const h = await makeHarness({ ACCESS_MODE: "public" }); await h.text("/start");
  const m = h.sent()[0].payload;
  expect(m.text).toBe(T.welcome); expect(m.parse_mode).toBe("HTML");
  expect(m.reply_markup.inline_keyboard[0][0]).toMatchObject({ text: "🚀 Начать настройку", callback_data: "ob:start" });
});
it("ключ: сообщение удаляется, ключ сохраняется зашифрованным, баланс показан", async () => {
  const h = await makeHarness({ ACCESS_MODE: "public" }); h.kie.credits = 500;
  await h.text("/start"); await h.press("ob:start"); await h.text("kie-real-key-abcdef");
  expect(h.sent("deleteMessage").length).toBe(1);
  expect(h.sent().at(-2)!.payload.text).toBe(T.keyAccepted("••••cdef", 500));
  const raw = await h.env.DB.prepare("SELECT kie_key_enc FROM users").first<string>("kie_key_enc");
  expect(raw).not.toContain("kie-real-key");
  expect(JSON.stringify(h.calls)).not.toContain("kie-real-key-abcdef");   // ключ не отправлен обратно в Telegram
});
it("неверный ключ → просьба прислать новый, ожидание ключа сохраняется", async () => {
  const h = await makeHarness({ ACCESS_MODE: "public" }); h.kie.nextError = new KieError(401, "no");
  await h.text("/start"); await h.press("ob:start"); await h.text("kie-wrong-key-000000");
  expect(h.sent().at(-1)!.payload.text).toBe(T.errors.bad_key);
  expect((await getUser(h.env.DB, 1))!.awaitingKey).toBe(true);
});
it("баланс ниже 100 → шаг пополнения", async () => { /* credits=0 → текст T.topup, кнопки ob:topped/ob:skip */ });
it("избранное: рекомендованные предотмечены, переключение и завершение", async () => {
  /* credits=500 → экран image содержит "✅ Nano Banana Pro"; fav:t:nbpro → снято; fav:n:image → video; fav:n:video → text; fav:n:text → onboarding="done", последнее сообщение T.finish с reply_markup = mainMenu() */
});
it("генерация до завершения настройки → просьба завершить", async () => {
  const h = await makeHarness({ ACCESS_MODE: "public" }); await h.text("/start"); await h.photo();
  expect(h.sent().at(-1)!.payload.reply_markup.inline_keyboard[0][0].callback_data).toBe("ob:resume");
});
```
(Последний тест проходит после Task 9; до неё пометить `it.todo` и включить в Task 9.)
Run → FAIL.

- [ ] **Step 2: Реализовать** `src/bot/onboarding.ts`, подключить в `createBot`.
- [ ] **Step 3:** тесты → PASS.
- [ ] **Step 4: Commit** — `feat: onboarding (key, top-up, favorites)`

---

### Task 9: Генерация — приём фото, выбор шагов, запуск задачи

**Files:**
- Create: `src/bot/generation.ts`, `src/jobs/start-generation.ts`, `test/generation.test.ts`
- Modify: `src/bot/create-bot.ts`

**Interfaces:**
- Consumes: `addPendingPhoto`, `getPendingPhotos`, `setPendingPhotos`, `clearPendingPhotos`, `insertTask`, `setTaskCreated`, `setTaskStatus`, `getTaskRow`, `getKieKey`, `nextStep`, `buildTaskBody`, `orderedAspects`, `byKey`, `modelsOf`, `requireReady`, клавиатуры, `randomToken`.
- Produces:
  - `registerGeneration(bot): void`
  - `startGeneration(deps: JobDeps, env: Env, who: { telegramId: number; chatId: number }, params: GenParams): Promise<number>` — id строки задачи.
  - `isFlowAwaitingText(flow: Flow | null): boolean` — `true` для `await_prompt`/`await_question` (использует Task 11).

Поведение (§5.3–5.4):
- Фото: берётся самый большой размер, `ext="jpg"`. Документ: `image/jpeg|png|webp` → как фото (`ext` по MIME); другой MIME → `T.unsupportedFile`; `file_size > 20 МБ` → `T.fileTooBig`. Сначала `requireReady`. `addPendingPhoto`; если `firstInGroup` → `flow = {step:"choose_kind", withPhotos:true}` и сообщение «Что сделать с фото?» с кнопками `gen:k:image`, `gen:k:video`, `gen:k:ask`.
- Кнопки меню `MENU.image` / `MENU.video` → `clearPendingPhotos`, `flow = {step:"choose_model", kind, withPhotos:false}` → выбор модели.
- Выбор модели: избранные этой категории (при `withPhotos` — только с `maxImages > 0`) + `gen:all`; `gen:all` → все модели категории.
- `gen:m:<key>`: при `withPhotos` и числе фото > `maxImages` → `T.tooManyPhotos(n)` («Модель принимает до N фото — возьму первые N»). Если `flow.prompt` пуст и у фото есть подпись → подпись становится `prompt`. Далее — по `nextStep`.
- `await_prompt` + текст → `flow.prompt` → `nextStep`.
- `choose_aspect` → `aspectsKeyboard(orderedAspects(model, user.settings.defaultAspect))`; `gen:a:<ratio>` → `nextStep`. `choose_duration` → `durationsKeyboard(model.durations)`; `gen:d:<sec>` → `nextStep`.
- `"start"` → `params` из `flow` + `getPendingPhotos`; `flow=null`; `startGeneration`.
- `gen:k:ask` → `flow = {step:"await_question", withPhotos:true}`, ответ «Что спросить о фото?». Отправку вопроса в чат (и сразу по подписи, если она есть) подключает Task 11.
- `res:again:<id>` → задача пользователя (чужая — игнор) → `startGeneration` с теми же `params`. `res:edit:<id>` → `setPendingPhotos(params.photos)`, `flow = {step:"await_prompt", kind, modelKey, aspect, duration, withPhotos: photos.length>0}`, «Опишите, что изменить» → после текста сразу `"start"`.
- `startGeneration`: `insertTask` (status `creating`, `callbackToken=randomToken()`) → сообщение `T.generating(title, typicalSeconds)` → для каждого фото (до `maxImages`): `getFile` → скачать `https://api.telegram.org/file/bot<BOT_TOKEN>/<file_path>` через `deps.fetchFn` → `kie.uploadFile(blob, "photo-<i>.<ext>")` → URL → `kie.createTask(buildTaskBody(...), "<workerUrl>/kie/callback?t=<token>", model.createPath)` → `setTaskCreated`. Ошибка Kie → `setTaskStatus("failed")`, сообщение «Генерирую…» заменяется на `T.errors[kind]`; **без повтора**. При `model_gone` к тексту добавляются кнопки избранных моделей той же категории без снятой (`modelsKeyboard`), чтобы выбрать другую.

- [ ] **Step 1: Падающие тесты**

```ts
it("фото → картинка → модель → описание → формат → задача в Kie", async () => {
  const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
  await h.photo({ fileId: "F1" });
  await h.press("gen:k:image"); await h.press("gen:m:nbpro");
  await h.text("товар на белом фоне"); await h.press("gen:a:3:4");
  const create = h.kie.calls.find(c => c.method === "createTask")!;
  expect(create.args[0]).toEqual({ model: "nano-banana-pro", input: expect.objectContaining({ prompt: "товар на белом фоне", aspect_ratio: "3:4", image_input: [expect.stringMatching(/^https:/)] }) });
  expect(create.args[1]).toMatch(/^https:\/\/bot\.test\/kie\/callback\?t=[A-Za-z0-9_-]+$/);
  expect(h.kie.calls.find(c => c.method === "uploadFile")).toBeTruthy();
  expect(JSON.stringify(h.kie.calls)).not.toContain("api.telegram.org");     // токен бота не уходит в Kie
  expect(h.sent().some(c => c.payload.text === T.generating("Nano Banana Pro", (byKey("nbpro") as MediaModel).typicalSeconds))).toBe(true);
});
it("подпись к фото = описание, шаг описания пропускается", async () => { /* photo({caption:"на мраморе"}) → gen:k:image → gen:m:nbpro → сразу клавиатура форматов */ });
it("видео: после формата — длительность", async () => { /* gen:k:video → gen:m:kling → текст → gen:a:9:16 → кнопки gen:d:5/gen:d:10 → gen:d:5 → createTask с duration "5" */ });
it("альбом из 3 фото для модели на 1 фото → предупреждение и первое фото", async () => {
  /* 3 × photo({mediaGroupId:"g"}) → одно «Что сделать с фото?»; gen:k:video → gen:m:veo31 → текст T.tooManyPhotos(1); в createTask один URL */
});
it("фото файлом (png) принимается, pdf — нет, >20 МБ — нет", async () => {   // Review Focus 3
  const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
  await h.document({ mimeType: "image/png", fileName: "a.png" });
  expect(h.sent().at(-1)!.payload.text).toContain("Что сделать");
  await h.document({ mimeType: "application/pdf", fileName: "a.pdf" });
  expect(h.sent().at(-1)!.payload.text).toBe(T.unsupportedFile);
  await h.document({ mimeType: "image/jpeg", fileName: "b.jpg", fileSize: 21 * 1024 * 1024 });
  expect(h.sent().at(-1)!.payload.text).toBe(T.fileTooBig);
});
it("текст вместо нажатия кнопки сбрасывает сценарий", async () => {   // Review Focus 5
  const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
  await h.photo(); await h.press("gen:k:image");          // ждём выбора модели
  await h.text("как дела?");
  expect((await getUser(h.env.DB, 1))!.flow).toBeNull();
  // уход в чат проверяется в Task 11
});
it("недостаточно кредитов при создании → понятный текст, задача failed, повторов нет", async () => {
  /* h.kie.nextError = new KieError(402,"") на createTask → сообщение T.errors.no_credits; createTask вызван 1 раз; статус задачи failed */
});
it("«Ещё вариант» повторяет параметры, «Изменить запрос» спрашивает новый текст", async () => {
  /* res:again:<id> → второй createTask с тем же input; res:edit:<id> → текст «Опишите, что изменить» → новый текст → createTask с новым prompt и прежним aspect_ratio, без клавиатуры форматов */
});
it("модель снята в Kie → текст и выбор другой модели", async () => {
  /* nextError 410 на createTask → T.errors.model_gone; в кнопках нет gen:m:nbpro, есть gen:m:sd55 */
});
```
Run → FAIL.

- [ ] **Step 2: Реализовать** `generation.ts`, `start-generation.ts`; подключить; включить `it.todo` из Task 8.
- [ ] **Step 3:** тесты → PASS.
- [ ] **Step 4: Commit** — `feat: photo intake and generation flow`

---

### Task 10: Доставка результата и приём уведомлений Kie

**Files:**
- Create: `src/jobs/deliver.ts`, `test/deliver.test.ts`
- Modify: `src/routes.ts` (`handleKieCallback(req: Request, env: Env, deps: JobDeps): Promise<Response>`), `src/index.ts` (маршрут `POST /kie/callback`)

**Interfaces:**
- Consumes: `claimTask`, `getTaskRow`, `getTaskByToken`, `setTaskStatus`, `getKieKey`, `KieClient.getTask`, `getCredits`, `T`, `resultKeyboard`.
- Produces: `deliverTask(deps: JobDeps, env: Env, taskId: number): Promise<"delivered" | "failed" | "not_ready" | "skipped">`.

Поведение:
- `POST /kie/callback?t=<token>`: тело не используется (формат у моделей разный); задача по токену не найдена или не `pending` → `200`. Иначе `deps.waitUntil(deliverTask(...))`, ответ `200`.
- `deliverTask`: `claimTask` = `false` → `"skipped"`. Нет ключа (пользователь удалён) → `failed`, ничего не отправлять, `"skipped"`. `getTask(kieTaskId, model.statusPath)`:
  - `success`: картинки — для каждого URL `sendPhoto(InputFile(URL))` (ошибку превью игнорировать) и `sendDocument(InputFile(URL, "result-<n>.<ext>"))`; видео — `sendVideo(InputFile(URL))`, если `Content-Length` (HEAD через `fetchFn`) ≤ 50 МБ, иначе текст со ссылкой и «ссылка действует 14 дней». Затем `T.spent(creditsConsumed ?? 0, getCredits())` + `resultKeyboard(taskId)`; сообщение «Генерирую…» удалить; статус `delivered`.
  - `fail`: сообщение «Генерирую…» → `T.failed(failMsg)` + кнопка `res:again:<id>`; статус `failed`.
  - `waiting|queuing|generating`: статус обратно `pending`, `"not_ready"`.
  - `KieError`: 408 → как `fail` с `T.errors.timeout`; иное → статус `pending` (досылка по расписанию).

- [ ] **Step 1: Падающие тесты**

```ts
it("успех: превью, файл-оригинал, расход и кнопки", async () => {
  const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
  const id = await seedPendingTask(h, { kind: "image", kieTaskId: "k1" });
  h.kie.tasks.set("k1", { state: "success", resultUrls: ["https://r/1.png"], creditsConsumed: 24 }); h.kie.credits = 1380;
  expect(await deliverTask(h.jobDeps, h.env, id)).toBe("delivered");
  expect(h.sent("sendPhoto").length).toBe(1); expect(h.sent("sendDocument").length).toBe(1);
  const last = h.sent().at(-1)!.payload;
  expect(last.text).toBe(T.spent(24, 1380));
  expect(last.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data)).toEqual([`res:again:${id}`, `res:edit:${id}`]);
});
it("двойное уведомление → результат отправлен один раз", async () => {   // Review Focus 2
  /* Promise.all из двух handleKieCallback(?t=<token>, h.env, h.jobDeps) + h.flush() → sendDocument ровно 1; статус delivered */
});
it("пользователь удалил данные во время генерации", async () => {     // Review Focus 4
  /* seedPendingTask → deleteUserData → ручная вставка строки задачи без пользователя (или удаление только users) → deliverTask → "skipped", вызовов send* нет, статус failed */
});
it("ошибка генерации → причина, «не списываются», кнопка повтора", async () => { /* state fail, failMsg "NSFW" → editMessageText содержит "NSFW" и "не списываются" */ });
it("видео больше 50 МБ → ссылка вместо файла", async () => { /* HEAD Content-Length 60 МБ → sendVideo нет, текст содержит URL и "14 дней" */ });
it("ещё не готово → not_ready, статус pending", async () => { /* state generating */ });
it("неизвестный токен → 200 без действий", async () => { /* handleKieCallback(?t=nope) → 200, вызовов Kie и Telegram нет */ });
```
(`seedPendingTask` и `h.jobDeps` добавить в харнесс.)
Run → FAIL.

- [ ] **Step 2: Реализовать** `deliver.ts` и маршрут.
- [ ] **Step 3:** тесты → PASS.
- [ ] **Step 4: Commit** — `feat: result delivery via Kie callbacks`

---

### Task 11: Чат с текстовыми моделями

**Files:**
- Create: `src/bot/chat-mode.ts`, `src/jobs/chat-job.ts`, `test/chat.test.ts`
- Modify: `src/bot/create-bot.ts`, `src/bot/generation.ts` (`gen:k:ask`: есть подпись → сразу `sendToChat` с первым фото и подписью; `await_question` + текст → `sendToChat` с первым фото), `src/index.ts` (`queue`), `src/env.ts` (`Queue<ChatJob>`)

**Interfaces:**
- Consumes: `addChatMessage`, `getHistory`, `pruneHistory`, `clearHistory`, `getKieKey`, `KieClient.chat`, `KieClient.uploadFile`, `splitMessage`, `formatCredits`, `isFlowAwaitingText`, `requireReady`.
- Produces:

```ts
export interface ChatJob { type: "chat"; telegramId: number; chatId: number; text: string; photo?: PhotoRef; thinkingMessageId: number; }
export function registerChat(bot: Bot<MyContext>): void;
export async function sendToChat(ctx: MyContext, text: string, photo?: PhotoRef): Promise<void>; // «💭 Думаю…» + enqueueChat
export async function runChatJob(deps: JobDeps, env: Env, job: ChatJob): Promise<void>;
export const CHAT_SYSTEM_PROMPT: string; // «Отвечай на языке пользователя. Пиши простым текстом без Markdown-таблиц.»
```

Поведение (§5.5):
- Обычный текст (не команда, не кнопка меню, не ожидание ключа, flow не ждёт текста) → `flow=null`, `requireReady`, `sendToChat`.
- `enqueueChat` в проде: `env.JOBS.send(job)`; если `send` бросил (исчерпан бесплатный лимит очереди) → `ctx.waitUntil(runChatJob(...))`.
- Текущая модель: `user.chatModel` → иначе первая избранная текстовая → иначе `sonnet`. Для фото — модель с `vision`, иначе первая vision из избранных, иначе `gemini4`.
- `MENU.chat` → текущая модель + кнопки избранных текстовых `chat:m:<key>` + `chat:new`. `chat:m:<key>` → `chatModel`. `/new` и `chat:new` → `clearHistory`, «Начали новый диалог».
- `runChatJob`: история (20) + новое сообщение (фото → `uploadFile` → `{type:"image"}`) → `kie.chat` → сохранить пару сообщений (`"[фото] "` + текст для фото) → `pruneHistory` → удалить «Думаю…» → ответ кусками `splitMessage`, без `parse_mode`; если `credits` есть — к последнему куску `"\n\n— списано <N> кр."`. `KieError` → «Думаю…» заменить на `T.errors[kind]`. Никаких повторов.
- `queue` в `index.ts`: для каждого сообщения `runChatJob`, затем `ack()` всегда.

- [ ] **Step 1: Падающие тесты**

```ts
it("текст уходит в очередь, ответ модели приходит с расходом", async () => {
  const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
  await h.text("Придумай заголовок для карточки");
  expect(h.queued).toHaveLength(1);
  h.kie.chatReply = { text: "Вот заголовок", credits: 3 };
  await runChatJob(h.jobDeps, h.env, h.queued[0]);
  expect(h.sent().at(-1)!.payload.text).toBe("Вот заголовок\n\n— списано 3 кр.");
  expect(h.sent().at(-1)!.payload.parse_mode).toBeUndefined();
});
it("история: модель получает предыдущие сообщения, /new очищает", async () => { /* 2 обмена → третий вызов chat получает 4 прошлых сообщения + новое; /new → история пуста */ });
it("длинный ответ делится на части ≤ 4096", async () => { /* chatReply 9000 символов → 3 sendMessage */ });
it("текст во время выбора модели уходит в чат", async () => {   // Review Focus 5, продолжение
  /* photo → gen:k:image → text "как дела?" → h.queued.length === 1, flow === null */
});
it("«Спросить о фото» с подписью → в чат уходит фото, модель с vision", async () => { /* photo({caption:"что за ткань?"}) → gen:k:ask → job.photo задан; в runChatJob вызван uploadFile и chat с моделью vision */ });
it("ошибка модели → понятный текст, без повтора", async () => { /* nextError 402 → T.errors.no_credits; chat вызван 1 раз */ });
it("очередь переполнена → обработка через waitUntil", async () => { /* enqueueChat бросает → flush → ответ отправлен */ });
```
Run → FAIL.

- [ ] **Step 2: Реализовать**, подключить, связать `gen:k:ask`/`await_question` с `sendToChat`.
- [ ] **Step 3:** тесты → PASS.
- [ ] **Step 4: Commit** — `feat: chat with text models via queue`

---

### Task 12: Баланс, настройки, удаление данных, справка

**Files:**
- Create: `src/bot/settings.ts`, `test/settings.test.ts`
- Modify: `src/bot/create-bot.ts`

**Interfaces:**
- Consumes: `getKieKey`, `getCredits`, `deleteUserData`, `updateUser`, `requireReady`, экраны избранного из Task 8, `T`.
- Produces: `registerSettings(bot): void`.

Поведение (§5.2, §5.7):
- `MENU.balance` / `/balance` → `T.balance(credits)` («На балансе N кредитов (≈ $X)», `X = N × 0.005`, 2 знака) + кнопка-ссылка «Пополнить» → `KIE_TOPUP_URL`.
- `MENU.settings` → кнопки `set:key`, `set:fav`, `set:ar`, `set:del`. `set:key` и `/key` → `awaitingKey=true`, `T.keyInstructions` (дальше — обработчик ключа из Task 8). `set:fav` и `/models` → экраны избранного (режим «Сохранено»). `set:ar` → кнопки `set:ar:<ratio>` для 3:4, 1:1, 9:16, 4:3, 16:9 → `settings.defaultAspect`.
- `set:del` и `/delete` → подтверждение `del:yes` / `del:no`; `del:yes` → `deleteUserData`, `T.deleted`.
- `/privacy` → `T.privacy(INACTIVE_DAYS)`; `/about` → `T.about(GITHUB_URL)` («Разверните свою копию бота»); `/help` → краткая памятка по сценариям и командам.

- [ ] **Step 1: Падающие тесты**

```ts
it("баланс", async () => {
  const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard(); h.kie.credits = 1380;
  await h.text("💰 Баланс");
  expect(h.sent().at(-1)!.payload.text).toContain("1 380");
  expect(h.sent().at(-1)!.payload.text).toContain("$6.90");
});
it("удаление данных — только после подтверждения", async () => {
  const h = await makeHarness({ ACCESS_MODE: "public" }); await h.onboard();
  await h.text("/delete"); expect(await getUser(h.env.DB, 1)).not.toBeNull();
  await h.press("del:yes"); expect(await getUser(h.env.DB, 1)).toBeNull();
});
it("формат по умолчанию влияет на порядок кнопок", async () => { /* set:ar:1:1 → photo → gen:k:image → gen:m:nbpro → текст → первая кнопка gen:a:1:1 */ });
it("/about содержит ссылку на GitHub", async () => { /* GITHUB_URL в тексте */ });
it("/privacy называет срок автоудаления", async () => { /* содержит "90" */ });
```
Run → FAIL.

- [ ] **Step 2: Реализовать**, подключить.
- [ ] **Step 3:** тесты → PASS.
- [ ] **Step 4: Commit** — `feat: balance, settings, data deletion, help`

---

### Task 13: Расписание — досылка, автоочистка, режим «закрыт»

**Files:**
- Create: `src/jobs/sweeper.ts`, `test/sweeper.test.ts`
- Modify: `src/index.ts` (`scheduled`)

**Interfaces:**
- Consumes: `listStaleTasks`, `deliverTask`, `setTaskStatus`, `deleteInactiveUsers`, `wipeAll`, `pruneOld`.
- Produces: `sweep(deps: JobDeps, env: Env, cron: string, now: number): Promise<void>`.

Поведение (§6.4, §6.9):
- `CLOSED="true"` → `wipeAll`, больше ничего.
- Каждый запуск: `listStaleTasks(now)` → по очереди `deliverTask`; задачи в `pending` старше 60 минут → `failed` + `T.errors.timeout` в чат.
- `cron === "0 3 * * *"` дополнительно: `deleteInactiveUsers(now − INACTIVE_DAYS × 86 400 000)`, `pruneOld(now)`.
- `scheduled` в `index.ts`: `JobDeps` с `api = new Api(env.BOT_TOKEN)`, `workerUrl = ""`.

- [ ] **Step 1: Падающие тесты**

```ts
it("досылает зависшую задачу", async () => { /* pending, updated_at = now − 4 мин, kie success → sendDocument вызван, статус delivered */ });
it("не трогает свежие задачи", async () => { /* updated_at = now − 1 мин → getTask не вызван */ });
it("задача старше часа → failed и сообщение о тайм-ауте", async () => { /* kie generating, created_at = now − 61 мин */ });
it("ночной запуск удаляет неактивных 90+ дней", async () => {
  /* user last_seen = now − 91 сут, второй — now − 1 сут → после sweep(…, "0 3 * * *") первый удалён, второй на месте */
});
it("5-минутный запуск неактивных не удаляет", async () => { /* тот же набор, cron "*/5 * * * *" → оба на месте */ });
it("CLOSED стирает всё", async () => { /* CLOSED="true" → все таблицы пусты */ });
```
Run → FAIL.

- [ ] **Step 2: Реализовать** `sweeper.ts`, `scheduled`.
- [ ] **Step 3:** `npm test` (весь набор) → PASS; `npm run typecheck` → без ошибок.
- [ ] **Step 4: Commit** — `feat: scheduled sweeper, inactive cleanup, closed mode`

---

### Task 14: Документация для людей и агентов

**Files:**
- Create: `README.md`, `AGENTS.md`, `CLAUDE.md`, `LICENSE`

Содержание (§7 спецификации):
- `README.md` (по-русски, для человека без опыта программирования): что это и чем выгодно (тезисы из стартового сообщения); что понадобится — Telegram, аккаунт Kie AI, бесплатный аккаунт Cloudflare, AI-агент (Claude Code, Codex, Cursor и т. п.), **VPN на время настройки** (Cloudflare замедляется в России; работе бота это не мешает); создать бота в @BotFather и сохранить токен; «скачайте репозиторий (или ZIP), откройте папку в агенте и скажите: *Разверни бота по AGENTS.md*»; как открыть бот для других (`ACCESS_MODE=public`); как закрыть общий бот (`CLOSED=true`); как удалить всё (`wrangler delete`, удалить D1 и очередь); лицензия MIT.
- `AGENTS.md` (для агента любой марки, по шагам, с командами):
  1. Проверить Node ≥ 22, `npm ci`, `npm test`.
  2. `npx wrangler login` (пользователь подтверждает в браузере; при сбоях из России — включить VPN).
  3. `npx wrangler d1 create kie-ai-bot`, `npx wrangler queues create kie-ai-bot-jobs`.
  4. `cp wrangler.example.jsonc wrangler.jsonc`, вписать `database_id`; `vars`: `ACCESS_MODE`, `ALLOWED_USER_IDS`, `GITHUB_URL`.
  5. `npx wrangler d1 migrations apply kie-ai-bot --remote`.
  6. Секреты: `BOT_TOKEN` — пользователь вводит сам (`npx wrangler secret put BOT_TOKEN`), агент токен не видит; `ENCRYPTION_KEY` — `openssl rand -base64 32 | npx wrangler secret put ENCRYPTION_KEY`; `WEBHOOK_SECRET` — сгенерировать `openssl rand -hex 32`, сохранить в `.dev.vars` (в git не попадает) и передать в `wrangler secret put`.
  7. `npx wrangler deploy` → адрес `https://kie-ai-bot.<поддомен>.workers.dev`.
  8. `curl -X POST <адрес>/admin/setup -H "Authorization: Bearer <WEBHOOK_SECRET>"` → в ответе `url` = `<адрес>/tg`, нет `last_error_message`.
  9. Личный бот: при пустом `ALLOWED_USER_IDS` написать боту — он ответит Telegram ID; вписать, `npx wrangler deploy`.
  10. Проверка: `/start` → приветствие.
  — **Как добавить или обновить модель:** одна запись в `src/catalog/models.ts` по документации `https://docs.kie.ai/llms.txt`; тест в `test/catalog.test.ts`; `npm test`; `npx wrangler deploy`. Новый формат API — новая ветка в `buildInput`/клиенте.
  — **Как подтянуть обновления** из исходного репозитория (`git pull` или скачать ZIP и перенести `wrangler.jsonc`), затем `npx wrangler d1 migrations apply kie-ai-bot --remote` и `npx wrangler deploy`.
  — **Чего не делать:** не логировать и не выводить ключи и токены; не добавлять автоматические повторы платных запросов; не коммитить `wrangler.jsonc` и `.dev.vars`; не менять `ENCRYPTION_KEY` (сохранённые ключи пользователей перестанут читаться).
- `CLAUDE.md`: одна строка — «Инструкции для агента — в AGENTS.md».
- `LICENSE`: текст MIT, год 2026, правообладатель — уточняется в Task 15 (до этого строка `Copyright (c) 2026` без имени).

- [ ] **Step 1: Написать файлы.**
- [ ] **Step 2: Проверка «чистой копии»:** `git clone . /private/tmp/claude-501/s/760096387003/scratchpad/kie-clean && cd …/kie-clean && npm ci && npm test && npm run typecheck` → PASS (проект собирается из репозитория без локальных файлов). Пройтись по AGENTS.md: каждая команда существует, имена (`kie-ai-bot`, `kie-ai-bot-jobs`, переменные) совпадают с `wrangler.example.jsonc` и `src/env.ts`.
- [ ] **Step 3: Commit** — `docs: README, AGENTS.md, license`

---

### Task 15: Публикация на GitHub и развёртывание общего бота

Выполняется вместе с автором. Это действия во внешних сервисах: каждый шаг, помеченный ✋, — только после явного подтверждения автора в этот момент.

- [ ] **Step 1: Вопросы автору (§8 спецификации):** есть ли в кабинете Kie оплата картой РФ / СБП (если нет — убрать пункт из `T.welcome` и тест-эталона); точная ссылка на страницу пополнения (`KIE_TOPUP_URL`); аккаунт GitHub и имя правообладателя для `LICENSE`. Внести, `npm test` → PASS, commit `chore: launch details`.
- [ ] **Step 2:** `git checkout main && git merge --no-ff feat/v1`.
- [ ] **Step 3 ✋: Публикация.** `gh repo create <аккаунт>/kie-ai-bot --public --source . --push --description "Бесплатный Telegram-бот для нейросетей на вашем ключе Kie AI"` → ссылка на репозиторий = `GITHUB_URL`.
- [ ] **Step 4 ✋: Развёртывание по AGENTS.md** (шаги 2–8) на аккаунте Cloudflare автора: `ACCESS_MODE="public"`, `GITHUB_URL` из Step 3. `BOT_TOKEN` автор вводит сам в своём терминале в папке проекта: `npx wrangler secret put BOT_TOKEN`.
- [ ] **Step 5: Проверка без трат:** ответ `/admin/setup` — webhook `<адрес>/tg`, `pending_update_count` 0, нет `last_error_message`; автор пишет боту `/start` → приветствие и кнопка «🚀 Начать настройку»; `npx wrangler tail` во время проверки — нет ошибок и нет ключей в логах. Тестовых генераций не делаем (решение автора).
- [ ] **Step 6:** сообщить автору адрес бота, ссылку на репозиторий и где лежит `WEBHOOK_SECRET` (`.dev.vars`).
