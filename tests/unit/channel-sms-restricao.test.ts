import { describe, expect, it } from "vitest";

import { restricaoQueRecusou } from "@/lib/channels/sms/session";

describe("o nome da restrição que recusou a conexão de SMS (#4415)", () => {
  it("tira o nome da mensagem do Postgres", () => {
    expect(
      restricaoQueRecusou('duplicate key value violates unique constraint "channel_sessions_phone_per_org_unique"'),
    ).toBe("channel_sessions_phone_per_org_unique");
  });
  it("sem a frase do 23505, não inventa nome", () => {
    expect(restricaoQueRecusou("connection terminated")).toBeNull();
    expect(restricaoQueRecusou(null)).toBeNull();
    expect(restricaoQueRecusou(undefined)).toBeNull();
  });
});
