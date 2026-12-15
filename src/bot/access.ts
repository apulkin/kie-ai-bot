import type { Env } from "../env";

export function accessDecision(env: Env, userId: number): "ok" | "closed" | "private" {
  if (env.CLOSED === "true") return "closed";
  if (env.ACCESS_MODE === "public") return "ok";
  const allowed = env.ALLOWED_USER_IDS.split(",").map((s) => s.trim()).filter(Boolean);
  return allowed.includes(String(userId)) ? "ok" : "private";
}
