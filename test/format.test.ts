import { expect, it } from "vitest";
import { formatCredits, splitMessage, escapeHtml } from "../src/format.ts";

it("formatCredits", () => {
  expect(formatCredits(1380)).toBe("1\u00A0380");
  expect(formatCredits(24.5)).toBe("24,5");
  expect(formatCredits(24)).toBe("24");
  expect(formatCredits(1234567.04)).toBe("1\u00A0234\u00A0567");
});
it("splitMessage", () => {
  expect(splitMessage("abc")).toEqual(["abc"]);
  const t = "a".repeat(3000) + "\n" + "b".repeat(3000);
  expect(splitMessage(t)).toEqual(["a".repeat(3000), "b".repeat(3000)]);
  expect(splitMessage("x".repeat(5000)).map(s => s.length)).toEqual([4096, 904]);
});
it("escapeHtml", () => expect(escapeHtml("a<b>&c")).toBe("a&lt;b&gt;&amp;c"));
