import { beforeEach, describe, expect, it, vi } from "vitest";

const decrypt = vi.fn();
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: (...a: unknown[]) => decrypt(...a) }));

import { credenciaisDaInstanciaFzap, modoGerenciadoFzap } from "@/lib/channels/fzap/credentials";

function adminCom(linha: Record<string, unknown> | null) {
  const calls: Array<[string, unknown[]]> = [];
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => {
      calls.push([c, [v]]);
      return q;
    },
    is: () => q,
    maybeSingle: async () => ({ data: linha, error: null }),
  };
  return { db: { from: () => q } as never, calls };
}

beforeEach(() => {
  decrypt.mockReset();
  decrypt.mockResolvedValue("tok-decifrado");
  delete process.env.FZAP_BASE_URL;
  delete process.env.FZAP_ADMIN_TOKEN;
});

describe("credenciais FZAP por sessão", () => {
  it("resolve por organization_id e sessionRef (id da instância), decifra token e nunca usa admin token", async () => {
    process.env.FZAP_BASE_URL = "https://fzap.gerenciado";
    process.env.FZAP_ADMIN_TOKEN = "tok-admin";
    const { db } = adminCom({
      id: "sess-1",
      provider: "fzap",
      fzap_instance_id: "inst-1",
      fzap_base_url: "https://fzap.manual",
      fzap_token_encrypted: "\\x01",
      webhook_secret_encrypted: "\\x02",
      fzap_webhook_id: "wh-1",
    });
    const r = await credenciaisDaInstanciaFzap(db, { organizationId: "org-1", sessionRef: "inst-1" });
    expect(r).toMatchObject({
      channelSessionId: "sess-1",
      baseUrl: "https://fzap.manual",
      token: "tok-decifrado",
      instanceId: "inst-1",
      webhookId: "wh-1",
    });
    expect(r?.token).not.toBe("tok-admin");
  });

  it("cai para a base URL como chave quando o modo manual não informou id", async () => {
    const { db, calls } = adminCom({
      id: "sess-2",
      provider: "fzap",
      fzap_instance_id: null,
      fzap_base_url: "https://fzap.manual",
      fzap_token_encrypted: "\\x01",
      webhook_secret_encrypted: "\\x02",
      fzap_webhook_id: null,
    });
    const r = await credenciaisDaInstanciaFzap(db, { organizationId: "org-1", sessionRef: "https://fzap.manual" });
    expect(r?.baseUrl).toBe("https://fzap.manual");
    expect(calls.some(([c, v]) => c === "organization_id" && v[0] === "org-1")).toBe(true);
    expect(calls.some(([c, v]) => c === "fzap_base_url" && v[0] === "https://fzap.manual")).toBe(true);
  });

  it("falha fechada: sessão inexistente, sem base URL, sem cifra ou decifra nula devolve null", async () => {
    expect(await credenciaisDaInstanciaFzap(adminCom(null).db, { organizationId: "org-1", sessionRef: "inst-x" })).toBeNull();
    const semBase = adminCom({ id: "s", provider: "fzap", fzap_instance_id: "inst", fzap_base_url: null, fzap_token_encrypted: "\\x01" });
    expect(await credenciaisDaInstanciaFzap(semBase.db, { organizationId: "org-1", sessionRef: "inst" })).toBeNull();
    decrypt.mockResolvedValue(null);
    const semDecifra = adminCom({ id: "s", provider: "fzap", fzap_instance_id: "inst", fzap_base_url: "https://x", fzap_token_encrypted: "\\x01" });
    expect(await credenciaisDaInstanciaFzap(semDecifra.db, { organizationId: "org-1", sessionRef: "inst" })).toBeNull();
  });

  it("falha fechada quando a sessão não é do provider fzap", async () => {
    const deOutroProvider = adminCom({
      id: "sess-w",
      provider: "waha",
      fzap_instance_id: "inst-1",
      fzap_base_url: "https://fzap.manual",
      fzap_token_encrypted: "\\x01",
      webhook_secret_encrypted: "\\x02",
      fzap_webhook_id: "wh-1",
    });
    expect(
      await credenciaisDaInstanciaFzap(deOutroProvider.db, { organizationId: "org-1", sessionRef: "inst-1" }),
    ).toBeNull();
  });

  it("modo gerenciado só existe com as duas envs válidas", () => {
    expect(modoGerenciadoFzap()).toBeNull();
    process.env.FZAP_BASE_URL = "https://fzap.admin";
    expect(modoGerenciadoFzap()).toBeNull();
    process.env.FZAP_ADMIN_TOKEN = "tok";
    expect(modoGerenciadoFzap()).toEqual({ baseUrl: "https://fzap.admin", adminToken: "tok" });
    process.env.FZAP_BASE_URL = "http://127.0.0.1:3000";
    expect(modoGerenciadoFzap()).toBeNull();
  });
});
