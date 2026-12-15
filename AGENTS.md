# AGENTS.md — инструкция для AI-агента

Проект: Telegram-бот на Cloudflare Workers + D1 + Queues (бесплатный тариф). Каждый пользователь бота работает на своём ключе Kie AI. Задача: развернуть копию бота для владельца репозитория, добавлять модели, подтягивать обновления.

Пользователь не программист. Объясняй коротко и по-русски. Если Cloudflare не отвечает или `wrangler` сбоит, попроси включить VPN.

## Правила

- Перед `npx wrangler deploy` и перед любой командой удаления (`wrangler delete`, `d1 delete`, `queues delete`) спроси у пользователя подтверждение.
- Никогда не читай, не печатай и не логируй `BOT_TOKEN`, `ENCRYPTION_KEY`, `WEBHOOK_SECRET` и ключи Kie пользователей бота.
- Никогда не меняй `ENCRYPTION_KEY` после первого деплоя: сохранённые ключи пользователей перестанут читаться.
- Не добавляй автоматические повторы платных запросов (`createTask`, запросы к текстовым моделям). Очередь чата работает с `max_retries: 0`.
- Не добавляй в git `wrangler.jsonc` и `.dev.vars` (они в `.gitignore`).
- Только бесплатный тариф Cloudflare. Не кодируй файлы в base64 в JS, не разбирай потоковые (SSE) ответы.
- Все тексты бота лежат в `src/texts.ts`, все модели в `src/catalog/models.ts`.

## Первый деплой

Выполняй шаги по порядку в корне репозитория.

1. Проверь Node: `node -v` (нужен 22 или новее). Затем `npm ci` и `npm test`. Тесты должны пройти.
2. `npx wrangler login`. Пользователь подтверждает вход в браузере.
3. Создай ресурсы:
   ```
   npx wrangler d1 create kie-ai-bot
   npx wrangler queues create kie-ai-bot-jobs
   ```
   Из вывода первой команды возьми `database_id`.
4. `cp wrangler.example.jsonc wrangler.jsonc`. В `wrangler.jsonc` впиши `database_id` вместо `REPLACE_WITH_D1_ID`. В блоке `vars` задай:
   - `ACCESS_MODE`: `allowlist` (по умолчанию, личный бот) или `public`;
   - `ALLOWED_USER_IDS`: Telegram ID через запятую (сначала пусто, см. шаг 9);
   - `GITHUB_URL`: ссылка на репозиторий проекта (показывается в ответах «закрыто» и «личный бот»; можно оставить пустой);
   - остальные не трогай: `CLOSED` = `"false"`, `INACTIVE_DAYS` = `"90"`.
5. `npx wrangler d1 migrations apply kie-ai-bot --remote`
6. Секреты:
   - `BOT_TOKEN`: пользователь вводит сам. Скажи ему выполнить `npx wrangler secret put BOT_TOKEN` в терминале и вставить токен от @BotFather. Ты токен не видишь и не просишь.
   - `ENCRYPTION_KEY`: `openssl rand -base64 32 | npx wrangler secret put ENCRYPTION_KEY`
   - `WEBHOOK_SECRET`: сгенерируй, сохрани в `.dev.vars` (в git не попадает) и передай в wrangler, не печатая значение:
     ```
     S=$(openssl rand -hex 32) && echo "WEBHOOK_SECRET=$S" > .dev.vars && printf %s "$S" | npx wrangler secret put WEBHOOK_SECRET
     ```
7. `npx wrangler deploy` (после подтверждения пользователя). В выводе будет адрес `https://kie-ai-bot.<поддомен>.workers.dev`.
8. Подключи вебхук Telegram, команды и описание бота одним запросом, не печатая секрет:
   ```
   curl -X POST <адрес>/admin/setup -H "Authorization: Bearer $(sed -n 's/^WEBHOOK_SECRET=//p' .dev.vars)"
   ```
   В ответе (это `getWebhookInfo`) поле `url` должно равняться `<адрес>/tg`, а поля `last_error_message` быть не должно.
9. Личный бот (`ACCESS_MODE=allowlist`) при пустом `ALLOWED_USER_IDS`: попроси владельца написать боту. Любому, кого нет в списке, бот отвечает «Это личный бот» и показывает его Telegram ID. Впиши этот ID в `ALLOWED_USER_IDS` в `wrangler.jsonc` и снова `npx wrangler deploy` (после подтверждения).
10. Проверка: владелец отправляет боту `/start` и видит приветствие.

Если нужен открытый бот: `ACCESS_MODE` = `public`, затем `npx wrangler deploy`.

## Закрыть общий бот

В `wrangler.jsonc` поставь `"CLOSED": "true"`, затем `npx wrangler deploy` (после подтверждения). Бот на любое сообщение ответит, что он закрыт (со ссылкой `GITHUB_URL`, если она задана). Фоновая задача по расписанию стирает все ключи, истории и задачи. Это необратимо, предупреди пользователя заранее.

## Как добавить или обновить модель

1. Открой документацию Kie: `https://docs.kie.ai/llms.txt` (индекс страниц). Найди страницу нужной модели и сверь идентификатор и поля `input`.
2. В `src/catalog/models.ts` добавь одну запись в массив `MODELS` по образцу соседних.
   - Картинки и видео (`MediaModel`): `key`, `title`, `description`, `category` (`image` или `video`), `recommended`, `kieModel` (и `kieModelWithImage`, если id с фото другой), `maxImages` (0, если фото не принимает), `aspects` (первый по умолчанию; `3:4` ставь первым, если он есть), `durations` (только для видео, первый самый короткий), `typicalSeconds`, `buildInput` (собирает поле `input` запроса).
   - Текстовые модели (`ChatModel`): `category: "text"`, `api` (`chat-openai` или `chat-anthropic`), `kieModel`, `path` (начинается с `/`), `vision`.
   - `key`: только латиница и цифры, не длиннее 12 символов. Должен быть уникальным.
3. Если у модели новый формат API, добавь новую ветку в `buildInput` или в клиент Kie (`src/kie/client.ts`). Не вставляй автоповторы.
4. Добавь тест в `test/catalog.test.ts` по образцу существующих: проверь итоговое тело запроса через `buildTaskBody`. Если меняется набор рекомендованных моделей, обнови тест «рекомендованные — как в спецификации».
5. `npm test`, затем `npm run typecheck`.
6. `npx wrangler deploy` (после подтверждения).

## Как подтянуть обновления из исходного репозитория

1. Если копия сделана через git: `git pull`. Если скачан ZIP: скачай новый ZIP и перенеси в него свой `wrangler.jsonc` и `.dev.vars`.
2. `npm ci` и `npm test`.
3. Сверь `wrangler.example.jsonc` со своим `wrangler.jsonc`: если появились новые переменные или настройки, добавь их.
4. `npx wrangler d1 migrations apply kie-ai-bot --remote`
5. `npx wrangler deploy` (после подтверждения).

Секреты повторно задавать не нужно, они уже хранятся в Cloudflare.

## Удаление

Только по явной просьбе владельца и после подтверждения каждой команды:

```
npx wrangler delete
npx wrangler d1 delete kie-ai-bot
npx wrangler queues delete kie-ai-bot-jobs
```

## Справка

- Скрипты: `npm test`, `npm run typecheck`, `npm run deploy` (то же, что `wrangler deploy`).
- Переменные и секреты описаны в `src/env.ts`; шаблон настроек в `wrangler.example.jsonc`.
- Маршруты Worker: `/tg` (вебхук Telegram), `/kie/callback` (уведомления Kie), `/admin/setup` (настройка вебхука).
