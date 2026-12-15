export class KieError extends Error {
  constructor(public code: number, message: string) {
    super(message);
    this.name = "KieError";
  }
}

export type KieErrorKind = "bad_key" | "no_credits" | "key_limit" | "rate_limit" | "model_gone" | "timeout" | "other";

const KINDS: Record<number, KieErrorKind> = {
  401: "bad_key",
  402: "no_credits",
  433: "key_limit",
  429: "rate_limit",
  410: "model_gone",
  408: "timeout",
};

export function classifyKieError(e: unknown): KieErrorKind {
  return e instanceof KieError ? (KINDS[e.code] ?? "other") : "other";
}
