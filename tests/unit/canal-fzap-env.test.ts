import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { env } from "@/lib/env";

describe("env FZAP opcional", () => {
  it("declara as duas variáveis no schema e no exemplo, vazias por padrão", () => {
    const envTs = readFileSync("lib/env.ts", "utf8");
    const example = readFileSync(".env.example", "utf8");
    expect(envTs).toMatch(/^\s{2}FZAP_BASE_URL: z\.string\(\)\.optional\(\)\.default\(""\),$/m);
    expect(envTs).toMatch(/^\s{2}FZAP_ADMIN_TOKEN: z\.string\(\)\.optional\(\)\.default\(""\),$/m);
    expect(example).toMatch(/^FZAP_BASE_URL=$/m);
    expect(example).toMatch(/^FZAP_ADMIN_TOKEN=$/m);
    expect(typeof env.FZAP_BASE_URL).toBe("string");
    expect(typeof env.FZAP_ADMIN_TOKEN).toBe("string");
  });
});
