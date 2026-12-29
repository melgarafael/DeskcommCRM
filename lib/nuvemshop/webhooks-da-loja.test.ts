// @vitest-environment node
/**
 * O inventário da loja trata o bytea vazio como ausência de token (#7070).
 *
 * Depois do `store/redact` ou da desconexão pela tela, a coluna NOT NULL
 * guarda `"\x"`, que o supabase-js devolve como string verdadeira. Se o
 * inventário a decifrasse como credencial, a exclusão e a desconexão
 * tentariam usar um token que não existe.
 *
 * E a remoção dos webhooks tem UM prazo para o conjunto: sem ele, oito webhooks
 * de 15 s cada prenderiam a tela por até 2 minutos.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn(async () => "tok") }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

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

  describe("com a loja respondendo pela rede", () => {
    const loja = { storeId: "9", accessToken: "tok", webhookIds: [1, 2, 3] };
    const resposta = (status: number) => new Response(null, { status });
    /** A loja que nunca responde: a chamada só termina quando o sinal dela aborta. */
    const semResposta = (_url: unknown, opcoes?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const sinal = opcoes?.signal;
        if (sinal?.aborted) return reject(sinal.reason);
        sinal?.addEventListener("abort", () => reject(sinal.reason), { once: true });
      });
    const fetcher = vi.fn<typeof fetch>();

    beforeEach(() => {
      vi.useFakeTimers();
      // O `AbortSignal.timeout` nativo não obedece ao relógio falso.
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controle = new AbortController();
        setTimeout(() => controle.abort(new DOMException("prazo", "TimeoutError")), ms);
        return controle.signal;
      });
      fetcher.mockReset();
      vi.stubGlobal("fetch", fetcher);
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it("a loja muda não segura a remoção além de 10 s no total, e o desfecho é falhou", async () => {
      fetcher.mockImplementation(semResposta);
      let desfecho: string | null = null;
      void desligarNuvemshop("org-1", loja).then((d) => {
        desfecho = d;
      });

      await vi.advanceTimersByTimeAsync(9_999);
      expect(desfecho).toBeNull();
      await vi.advanceTimersByTimeAsync(1);

      expect(desfecho).toBe("falhou");
      // Esgotado o prazo, os webhooks restantes nem são tentados.
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("o prazo é do conjunto: respostas lentas somadas também o esgotam", async () => {
      fetcher.mockImplementation((url, opcoes) =>
        Promise.race([
          semResposta(url, opcoes),
          new Promise<Response>((r) => setTimeout(() => r(resposta(204)), 6_000)),
        ]),
      );
      const remocao = desligarNuvemshop("org-1", loja);
      await vi.advanceTimersByTimeAsync(60_000);

      // O primeiro saiu aos 6 s; o segundo foi cortado aos 10 s; o terceiro ficou na loja.
      expect(await remocao).toBe("falhou");
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it("dentro do prazo, todos são removidos e o desfecho é ok", async () => {
      fetcher.mockImplementation(async () => resposta(204));

      expect(await desligarNuvemshop("org-1", loja)).toBe("ok");
      expect(fetcher.mock.calls.map(([url]) => String(url).split("/").pop())).toEqual(["1", "2", "3"]);
    });

    it("404 conta como já removido; outro erro continua sendo falha", async () => {
      fetcher.mockImplementation(async () => resposta(404));
      expect(await desligarNuvemshop("org-1", loja)).toBe("ok");

      fetcher.mockImplementation(async () => resposta(500));
      expect(await desligarNuvemshop("org-1", loja)).toBe("falhou");
    });
  });
});
