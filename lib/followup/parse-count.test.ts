import { describe, expect, it } from "vitest";

import { parseReplyCount } from "./parse-count";

describe("parseReplyCount", () => {
  it("lê o primeiro número e respeita o teto", () => {
    expect(parseReplyCount("tenho 4 filhos", 12)).toBe(4);
    expect(parseReplyCount("15", 12)).toBe(12);
    expect(parseReplyCount("0", 12)).toBe(0);
  });

  it("aceita nenhum/dois", () => {
    expect(parseReplyCount("nenhum", 12)).toBe(0);
    expect(parseReplyCount("dois", 12)).toBe(2);
  });

  it("reads the complete first integer before applying the cap", () => {
    expect(parseReplyCount("100 unidades em 2 lotes", 12)).toBe(12);
    expect(parseReplyCount("002 unidades", 12)).toBe(2);
    expect(parseReplyCount("0".repeat(300) + "4", 12)).toBe(4);
    expect(parseReplyCount("9".repeat(400), 12)).toBe(12);
  });

  it("recusa texto sem quantidade", () => {
    expect(parseReplyCount("oi", 12)).toBeNull();
    expect(parseReplyCount("   ", 12)).toBeNull();
    expect(parseReplyCount(null, 12)).toBeNull();
  });
});
