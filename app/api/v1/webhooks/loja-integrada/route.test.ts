// @vitest-environment node
/**
 * O MÓDULO DESLIGADO FECHA A ROTA ANTES DO BANCO (#5315).
 *
 * O defeito medido: a rota do webhook da Loja Integrada ficava no ar em toda
 * instalação, porque não havia gate nenhum. O padrão do produto é o contrário:
 * módulo opcional nasce desligado e falha fechado (`lib/instalacao/modulos.ts`).
 *
 * Este arquivo prende as duas metades:
 *   - desligado: 404, e `tenant_integrations` NÃO é lido (nem o corpo é aceito);
 *   - ligado: o caminho feliz continua aceitando o aviso e emitindo o evento.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  ligado: false,
  leiturasDaIntegracao: 0,
  inserts: 0,
  emissoes: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/instalacao/modulos", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/instalacao/modulos")>();
  return {
    ...original,
    moduloLigado: vi.fn(async (_db: unknown, modulo: string) => {
      expect(modulo).toBe("loja_integrada");
      return h.ligado;
    }),
  };
});

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      if (tabela === "tenant_integrations") {
        const consulta = {
          select: () => consulta,
          eq: () => consulta,
          maybeSingle: async () => {
            h.leiturasDaIntegracao += 1;
            return {
              data: {
                id: "integracao-1",
                organization_id: "org-1",
                webhook_secret_encrypted: "cifrado",
              },
              error: null,
            };
          },
        };
        return consulta;
      }
      if (tabela === "webhook_events_log") {
        return {
          insert: () => {
            h.inserts += 1;
            const fim = { select: () => fim, single: async () => ({ data: { id: "aviso-1" }, error: null }) };
            return fim;
          },
        };
      }
      throw new Error(`tabela inesperada: ${tabela}`);
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "fn_decrypt_oauth") return { data: "segredo-da-loja-0001", error: null };
      if (nome === "emit_event") {
        h.emissoes.push(args);
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

import { POST } from "@/app/api/v1/webhooks/loja-integrada/[event]/route";

const PEDIDO = {
  id: 9001,
  numero: "9001",
  valor_total: 259.9,
  cliente: { id: 412, nome: "Maria" },
  situacao: { codigo: "pedido_pago", aprovado: true },
};

function requisicao(): NextRequest {
  return new NextRequest("http://localhost/api/v1/webhooks/loja-integrada/pedido-criado", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-loja-integrada-token": "segredo-da-loja-0001",
      "x-loja-integrada-loja": "12345",
    },
    body: JSON.stringify(PEDIDO),
  });
}

const CTX = { params: Promise.resolve({ event: "pedido-criado" }) };

beforeEach(() => {
  h.ligado = false;
  h.leiturasDaIntegracao = 0;
  h.inserts = 0;
  h.emissoes = [];
});

describe("gate do módulo loja_integrada", () => {
  it("desligado (o padrão de fábrica) devolve 404 e não lê tenant_integrations", async () => {
    const resposta = await POST(requisicao(), CTX);

    expect(resposta.status).toBe(404);
    expect(h.leiturasDaIntegracao).toBe(0);
    expect(h.inserts).toBe(0);
    expect(h.emissoes).toHaveLength(0);
  });

  it("ligado mantém o caminho feliz: aceita o aviso, grava a trilha e emite o evento", async () => {
    h.ligado = true;

    const resposta = await POST(requisicao(), CTX);

    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ data: { accepted: true } });
    expect(h.leiturasDaIntegracao).toBe(1);
    expect(h.inserts).toBe(1);
    expect(h.emissoes).toHaveLength(1);
    expect(h.emissoes[0]).toMatchObject({
      p_event_type: "loja_integrada.order_created",
      p_organization_id: "org-1",
    });
  });
});
