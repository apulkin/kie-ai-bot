// Весь текст интерфейса бота. Свои сообщения идут с parse_mode "HTML":
// любой внешний текст вставляйте только через escapeHtml.
import { escapeHtml, formatCredits } from "./format";
import type { KieErrorKind } from "./kie/errors";

export const KIE_TERMS_URL = "https://kie.ai/terms-of-use";
export const KIE_API_KEY_URL = "https://kie.ai/api-key";
export const KIE_GUIDE_URL = "https://telegra.ph/Kak-podklyuchit-bota-k-Kie-AI-12-16";
// TODO (шаг развёртывания): заменить на точную страницу пополнения.
export const KIE_TOPUP_URL = "https://kie.ai/ru/billing";

/** Порог «мало кредитов» в онбординге. */
export const LOW_BALANCE = 100;

const USD_PER_CREDIT = 0.005;

export const MENU = {
  image: "🖼 Картинка",
  video: "🎬 Видео",
  chat: "💬 Чат",
  balance: "💰 Баланс",
  settings: "⚙️ Настройки",
};

const CATEGORY_TITLES: Record<string, string> = { image: "Картинки", video: "Видео", text: "Текст" };

const ERRORS = {
  bad_key: "Ключ не работает. Проверьте в настройках ключа на Kie, что выбрано «Разрешить любой IP», или пришлите новый",
  no_credits: "Недостаточно кредитов. Пополните баланс на сайте Kie и проверьте его снова.",
  key_limit: "Ключ упёрся в ограничение, заданное в его настройках на Kie (например, эта модель для ключа не разрешена). Проверьте настройки ключа на сайте Kie или пришлите другой ключ.",
  rate_limit: "Слишком много запросов, попробуйте через минуту",
  model_gone: "Модель больше недоступна в Kie, выберите другую",
  timeout: "Kie не ответил вовремя. Проверьте результат чуть позже или попробуйте снова.",
  other: "Что-то пошло не так. Попробуйте ещё раз чуть позже.",
} satisfies Record<KieErrorKind, string>;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

const link = (url: string, label: string) => (url ? `<a href="${escapeHtml(url).replace(/"/g, "&quot;")}">${label}</a>` : "");

export const T = {
  welcome: `👋 <b>Привет! Это бесплатный бот для работы с нейросетями</b>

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

Пользуясь Kie AI, вы принимаете <a href="${KIE_TERMS_URL}">условия использования платформы</a>.`,

  welcomeBack: "С возвращением! Выберите, что сделать, или пришлите фото — изменю его или сделаю видео.",

  keyInstructions: `<b>Шаг 1. API-ключ Kie AI</b>
1. Зарегистрируйтесь на <a href="https://kie.ai">kie.ai</a>
2. Откройте <a href="${KIE_API_KEY_URL}">страницу ключей</a> и создайте <b>отдельный</b> ключ для этого бота:
• «Срок действия»: «Никогда»
• «Доступ по IP»: <b>«Разрешить любой IP»</b>. С «только указанные IP» бот не заработает
• «Модели»: «Все модели» или только нужные
3. Пришлите ключ сообщением сюда. Сообщение с ключом бот сразу удалит

<a href="${KIE_GUIDE_URL}">Инструкция со скриншотами</a>`,

  keyBadFormat: "Не похоже на ключ Kie. Скопируйте ключ целиком со страницы ключей и пришлите ещё раз.",

  keyAccepted: (masked: string, credits: number) =>
    `Ключ принят (${escapeHtml(masked)}). На балансе ${formatCredits(credits)} кредитов`,

  topup: `<b>Шаг 2. Пополнение</b>
Пополните баланс на сайте Kie: подойдёт российская карта или СБП. Купленные кредиты не сгорают.
Когда пополните — нажмите кнопку ниже.`,

  topupStill: (credits: number) =>
    `Пока на балансе только ${formatCredits(credits)} кредитов. Пополните счёт и проверьте ещё раз — или пропустите этот шаг.`,

  favoritesTitle: (category: string) =>
    `<b>Шаг 3. ${CATEGORY_TITLES[category] ?? category}</b>\nОтметьте модели, которыми будете пользоваться. Рекомендованные уже выбраны.`,

  saved: "Сохранено ✅",
  cancelled: "Отменено",

  finish: `Пришлите фото — изменю его или сделаю из него видео. Картинка с нуля — кнопка «${MENU.image}». Вопрос — просто напишите.`,

  needSetup: "Сначала нужно подключить ключ Kie. Нажмите /start",

  whatToDo: "Что сделать с фото?",
  chooseModel: (kind: "image" | "video" | "text") =>
    kind === "image" ? "Выберите модель для картинки" : kind === "video" ? "Выберите модель для видео" : "Выберите модель",
  askPrompt: "Опишите, что нужно",
  askPromptPhoto: "Опишите, что сделать с фото",
  askEdit: "Опишите, что изменить",
  askQuestion: "Что спросить о фото?",
  chooseAspect: "Выберите формат",
  chooseDuration: "Выберите длительность (короткая — дешевле)",
  photoAgain: "Фото товара больше нет у бота — пришлите его ещё раз.",
  tooManyPhotos: (n: number) => `Эта модель принимает не больше ${n} фото — беру первые ${n}.`,
  unsupportedFile: "Этот файл не подходит. Пришлите фото (JPG, PNG или WebP).",
  fileTooBig: "Файл слишком большой. Пришлите фото поменьше.",
  videoTooBig: (url: string) =>
    `Видео слишком большое для Telegram, поэтому вот ссылка (доступна 14 дней):\n${escapeHtml(url)}`,

  generating: (title: string, sec: number) => `⏳ Генерирую… ${title}, обычно ~${sec} сек`,
  spentOnly: (spent: number) => `Списано ${formatCredits(spent)} кр.`,
  resultLinks: (urls: string[]) =>
    `Не удалось отправить файл в чат, вот ссылка (действует 14 дней):\n${urls.map(escapeHtml).join("\n")}`,
  spent: (spent: number, left: number) => `Списано ${formatCredits(spent)} кр., осталось ${formatCredits(left)}`,
  failed: (msg: string) => `${escapeHtml(msg)}\nКредиты за неудачную генерацию не списываются`,
  resultLate: "Kie пока не прислал результат. Если он придёт, бот пришлёт его сюда.",
  noResultFile: "Kie сообщил, что генерация готова, но не прислал файл. Проверьте результат в личном кабинете Kie.",

  errors: ERRORS,
  /** Текст ошибки Kie; к «other» добавляется ответ Kie (экранирован, до 200 символов) — по нему видно, что чинить. */
  kieError: (kind: KieErrorKind, kieMsg?: string): string =>
    kind === "other" && kieMsg?.trim() ? `${ERRORS.other}\nОтвет Kie: ${escapeHtml(clip(kieMsg.trim(), 200))}` : ERRORS[kind],

  thinking: "💭 Думаю…",
  chatMode: (title: string) => `💬 Режим чата. Модель: ${escapeHtml(title)}. Просто напишите вопрос.`,
  chatModelSet: (title: string) => `Модель для чата: ${escapeHtml(title)}`,
  newDialog: "Начали новый диалог. Прошлые сообщения забыты.",

  balance: (credits: number) =>
    `На балансе ${formatCredits(credits)} кредитов (≈ $${(credits * USD_PER_CREDIT).toFixed(2)})`,

  settings: "⚙️ Настройки",
  chooseDefaultAspect: "Какой формат использовать по умолчанию?",
  defaultAspectSet: (ratio: string) => `Формат по умолчанию: ${escapeHtml(ratio)}`,
  deleteConfirm: "Удалить все ваши данные из бота? Ключ, избранное и история чата сотрутся без возможности восстановления.",
  deleted: "Готово, все ваши данные удалены. Чтобы начать заново, нажмите /start",

  privateBot: (userId: number, githubUrl: string) =>
    `Это личный бот, он не принимает новых пользователей.\nВаш Telegram ID: <code>${userId}</code>` +
    (githubUrl ? `\n\nХотите такого же? ${link(githubUrl, "Разверните свою копию бота")}` : ""),

  closed: (githubUrl: string) =>
    "Бот закрыт и больше не работает. Сохранённые ключи и истории чатов стираются." +
    (githubUrl ? `\n\nМожно ${link(githubUrl, "развернуть свою копию бота")}.` : ""),

  privacy: (inactiveDays: number) => `<b>Что хранит бот</b>
• ваш Telegram ID
• ключ Kie — только в зашифрованном виде
• избранные модели и настройки
• последние 20 сообщений чата
• служебные записи о задачах

<b>Чего не хранит</b>
Сгенерированные картинки и видео бот не сохраняет.

<b>Как удалить</b>
Команда /delete стирает всё безвозвратно. Если вы не пользуетесь ботом ${inactiveDays} дн., данные удаляются автоматически.`,

  about: (githubUrl: string) =>
    "Бесплатный бот для работы с нейросетями через ваш личный счёт Kie AI." +
    (githubUrl ? `\n\n${link(githubUrl, "Разверните свою копию бота")}` : ""),

  help: `<b>Как пользоваться</b>
• Пришлите фото товара или любое изображение — изменю его или сделаю из него видео
• Кнопки «Картинка» и «Видео» — создание по описанию, без фото
• «Чат» или просто текст — вопрос нейросети
• /balance — баланс, /new — новый диалог, /models — избранные модели
• /key — сменить ключ, /privacy — что хранится, /delete — удалить данные`,

  botDescription:
    "Бесплатный бот для работы с нейросетями: картинки, видео и чат с Claude и Gemini. Оплата — с вашего личного счёта Kie AI, бот комиссию не берёт.",
  botShortDescription: "Нейросети для картинок, видео и чата — по вашему ключу Kie AI",

  commands: [
    { command: "start", description: "Начать" },
    { command: "balance", description: "Баланс" },
    { command: "new", description: "Новый диалог" },
    { command: "models", description: "Избранные модели" },
    { command: "key", description: "Сменить ключ" },
    { command: "delete", description: "Удалить мои данные" },
    { command: "privacy", description: "Что хранит бот" },
    { command: "help", description: "Помощь" },
    { command: "about", description: "О боте" },
  ],

  btn: {
    start: "🚀 Начать настройку",
    topped: "Я пополнил — проверить баланс",
    skip: "Пропустить",
    allModels: "Все модели",
    next: "Далее →",
    done: "Готово",
    again: "🔁 Ещё вариант",
    edit: "✏️ Изменить запрос",
    retry: "Попробовать снова",
    topupLink: "Пополнить на сайте Kie",
    resume: "Продолжить настройку",
    newDialog: "🆕 Новый диалог",
    yes: "Да, удалить",
    no: "Отмена",
    cancel: "Отмена",
  },
};
