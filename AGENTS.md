# AGENTS.md — инструкция для AI-агента

Проект: Telegram-бот на Cloudflare Workers + D1 + Queues (бесплатный тариф). Каждый пользователь бота работает на своём ключе Kie AI. Задача: развернуть копию бота для владельца репозитория, добавлять модели, подтягивать обновления.

Пользователь не программист. Объясняй коротко и по-русски. Если Cloudflare не отвечает или `wrangler` сбоит, попроси включить VPN.

Команды ниже написаны для bash (macOS, Linux). На Windows выполняй их в Git Bash или WSL.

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

1. Проверь Node: `node -v` (нужен 22 или новее). Если Node нет или версия старше, попроси пользователя установить LTS-версию с [nodejs.org](https://nodejs.org) и заново открыть терминал. Затем `npm ci` и `npm test`. Тесты должны пройти.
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
   - `BOT_TOKEN`: пользователь вводит сам, ты токен не видишь и не просишь. Объясни ему, как это сделать:
     - открыть свой терминал в папке проекта и выполнить `npx wrangler secret put BOT_TOKEN`;
     - на запрос вставить токен от @BotFather и нажать Enter.
   - `ENCRYPTION_KEY` (32 случайных байта, значение не печатается):
     ```
     node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put ENCRYPTION_KEY
     ```
   - `WEBHOOK_SECRET`: храни его в `.dev.vars` (в git не попадает) и передай в wrangler, не печатая значение. Команда не затирает `.dev.vars`: если секрет там уже есть, она берёт его, иначе дописывает новый (пустые строки `WEBHOOK_SECRET=` пропускаются):
     ```
     grep -q '^WEBHOOK_SECRET=.' .dev.vars 2>/dev/null || { [ -s .dev.vars ] && [ -n "$(tail -c1 .dev.vars)" ] && echo >> .dev.vars; echo "WEBHOOK_SECRET=$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))")" >> .dev.vars; }
     sed -n 's/^WEBHOOK_SECRET=\(..*\)/\1/p' .dev.vars | tr -d '\n' | npx wrangler secret put WEBHOOK_SECRET
     ```
7. `npx wrangler deploy` (после подтверждения пользователя). В выводе будет адрес `https://kie-ai-bot.<поддомен>.workers.dev`. Если аккаунт Cloudflare новый, деплой может остановиться и попросить зарегистрировать поддомен `workers.dev`. Тогда попроси пользователя один раз открыть в панели Cloudflare раздел **Workers & Pages** (поддомен создастся там) и повтори деплой.
8. Подключи вебхук Telegram, команды и описание бота одним запросом, не печатая секрет:
   ```
   curl -X POST <адрес>/admin/setup -H "Authorization: Bearer $(sed -n 's/^WEBHOOK_SECRET=\(..*\)/\1/p' .dev.vars)"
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
   - Если у модели нестандартные адреса API (не `/api/v1/jobs/createTask` и `/api/v1/jobs/recordInfo`, как у Veo), укажи `createPath` и `statusPath`.
   - Текстовые модели (`ChatModel`): `category: "text"`, `api` (`chat-openai` или `chat-anthropic`), `kieModel`, `path` (начинается с `/`), `vision`.
   - `key`: только латиница и цифры, не длиннее 12 символов. Должен быть уникальным.
3. Если у модели новый формат API, добавь новую ветку в `buildInput` или в клиент Kie (`src/kie/client.ts`). Если результат приходит в другом формате (ссылки на файлы лежат не в `resultJson.resultUrls`), разбор добавь в `getTask` в `src/kie/client.ts`. Не вставляй автоповторы.
4. Добавь тест в `test/catalog.test.ts` по образцу существующих: проверь итоговое тело запроса через `buildTaskBody`. Если меняется набор рекомендованных моделей, обнови тест «рекомендованные — как в спецификации».
5. `npm test`, затем `npm run typecheck`.
6. `npx wrangler deploy` (после подтверждения).

## Как подтянуть обновления из исходного репозитория

1. Исходный репозиторий: https://github.com/apulkin/kie-ai-bot. Если копия сделана через git: один раз выполни `git remote add upstream https://github.com/apulkin/kie-ai-bot`, затем `git pull upstream main` (ветку проверь на странице репозитория). Если скачан ZIP: скачай новый ZIP этого репозитория и перенеси в него свой `wrangler.jsonc` и `.dev.vars`.
2. `npm ci` и `npm test`.
3. Сверь `wrangler.example.jsonc` со своим `wrangler.jsonc`: если появились новые переменные или настройки, добавь их.
4. `npx wrangler d1 migrations apply kie-ai-bot --remote`
5. `npx wrangler deploy` (после подтверждения).
6. Если обновление поменяло команды или описание бота (`commands`, `botDescription`, `botShortDescription` в `src/texts.ts`), повтори шаг 8 первого деплоя (`/admin/setup`).

Секреты повторно задавать не нужно, они уже хранятся в Cloudflare.

## Если бот ведёт себя странно

Запусти `npx wrangler tail` в папке проекта и попроси пользователя повторить действие в боте. Команда показывает журнал Worker-а в реальном времени: ошибки Kie видны там с кодом и моделью. Ключи, токены и тексты запросов бот в журнал не пишет.

## Удаление

Только по явной просьбе владельца и после подтверждения каждой команды. Выполняй их в папке проекта (там, где лежит `wrangler.jsonc`):

```
npx wrangler delete
npx wrangler d1 delete kie-ai-bot
npx wrangler queues delete kie-ai-bot-jobs
```

## Справка

- Скрипты: `npm test`, `npm run typecheck`, `npm run deploy` (то же, что `wrangler deploy`).
- Переменные и секреты описаны в `src/env.ts`; шаблон настроек в `wrangler.example.jsonc`.
- Маршруты Worker: `/tg` (вебхук Telegram), `/kie/callback` (уведомления Kie), `/admin/setup` (настройка вебхука).
