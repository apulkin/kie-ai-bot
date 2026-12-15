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
