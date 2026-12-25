// @vitest-environment node
/**
 * O inventário da loja trata o bytea vazio como ausência de token (#7070).
 *
 * Depois do `store/redact` ou da desconexão pela tela, a coluna NOT NULL
 * guarda `"\x"`, que o supabase-js devolve como string verdadeira. Se o
 * inventário a decifrasse como credencial, a exclusão e a desconexão
 * tentariam usar um token que não existe.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn(async () => "tok") }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/nuvemshop/api-client", () => ({ NuvemshopApiClient: vi.fn() }));

import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { desligarNuvemshop, inventariarNuvemshop } from "./webhooks-da-loja";

function adminCom(linha: Record<string, unknown> | null): SupabaseClient {
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = () => b;
  b.maybeSingle = async () => ({ data: linha, error: null });
  return { from: () => b } as unknown as SupabaseClient;
}

const linhaDaLoja = (credencial: string) => ({
  oauth_access_token_encrypted: credencial,
  store_metadata: { store_id: 9 },
  webhook_subscriptions: { "order/created": { id: 77 }, "order/paid": { id: null } },
});

describe("inventariarNuvemshop", () => {
  beforeEach(() => {
    vi.mocked(decryptWebhookSecret).mockClear();
  });

  it('o bytea vazio ("\\x") não é token: devolve null sem decifrar', async () => {
    const admin = adminCom(linhaDaLoja("\\x"));

    expect(await inventariarNuvemshop(admin, "org-1")).toBeNull();
    expect(decryptWebhookSecret).not.toHaveBeenCalled();
  });

  it("controle: uma credencial cifrada é decifrada e inventaria a loja", async () => {
    const admin = adminCom(linhaDaLoja("cifrado"));

    expect(await inventariarNuvemshop(admin, "org-1")).toEqual({
      storeId: "9",
      accessToken: "tok",
      webhookIds: [77],
    });
    expect(decryptWebhookSecret).toHaveBeenCalledWith(admin, "cifrado");
  });
});

describe("desligarNuvemshop", () => {
  it("sem loja inventariada não há o que remover", async () => {
    expect(await desligarNuvemshop("org-1", null)).toBe("nao_se_aplica");
  });
});
