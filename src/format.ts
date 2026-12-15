const NBSP = " ";

/**
 * Кредиты: группы по 3 через неразрывный пробел, десятичная запятая,
 * не больше одного знака после запятой; ",0" отбрасывается.
 * Форматирование вручную, без Intl: разные ICU дают разные пробелы.
 */
export function formatCredits(n: number): string {
  const tenths = Math.round(Math.abs(n) * 10);
  const intPart = Math.floor(tenths / 10);
  const frac = tenths % 10;
  const digits = String(intPart);
  let grouped = "";
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) grouped += NBSP;
    grouped += digits[i];
  }
  const sign = n < 0 && tenths > 0 ? "-" : "";
  return sign + grouped + (frac ? `,${frac}` : "");
}

/**
 * Режет текст на части не длиннее limit: по последнему переводу строки
 * до лимита, а если его нет — жёстко по лимиту. Перевод строки на стыке отбрасывается.
 */
export function splitMessage(text: string, limit = 4096): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const nl = rest.lastIndexOf("\n", limit);
    if (nl > 0) {
      parts.push(rest.slice(0, nl));
      rest = rest.slice(nl + 1);
    } else {
      parts.push(rest.slice(0, limit));
      rest = rest.slice(limit);
    }
  }
  parts.push(rest);
  return parts;
}

/** Экранирует &, <, > для Telegram HTML. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
