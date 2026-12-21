import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EstadoCalculado } from "@/lib/leads/risk-seed";
import { observaTravessias } from "@/lib/leads/risk-worker";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";

/**
 * O RETORNO DO NEGÓCIO ENCERRA A PROPOSTA DE RETOMADA (#6517).
 *
 * Quando o negócio sai de `em_risco` e volta para `em_dia`, o observador de
 * risco emite `lead_reactivated`. A pergunta "retomar?" deixou de existir: a
 * proposta viva (`pending`) precisa ser encerrada ali mesmo, sem abrir item na
 * Central e sem segunda linha na timeline. Sem isso, a proposta continuaria no
 * card (simulando atenção) e, ao vencer, a Central abriria um alarme sobre um
 * negócio que já está andando de novo.
 *
 * O cliente falso tem a mesma forma que o worker usa (leitura/upsert de
 * `crm_lead_risk_states` + update condicional de `crm_lead_reactivations`), e o
 * módulo de reativação roda DE VERDADE — a asserção é sobre a própria linha.
 */

const ORG = "00000000-0000-4000-8000-000000000001";
const LEAD = "00000000-0000-4000-8000-000000000011";
const PROPOSTA = "00000000-0000-4000-8000-000000000021";
const AGORA = new Date("2026-12-20T12:00:00Z");

vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));

let estados: EstadoCalculado[] = [];
vi.mock("@/lib/leads/risk-seed", () => ({
  calculaBucketsAtuais: async () => estados,
}));

interface PropostaMock {
  id: string;
  organization_id: string;
  lead_id: string;
  status: string;
  decided_at: string | null;
}

function adminDuble(proposta: PropostaMock) {
  const gravados = [{ lead_id: LEAD, bucket: "em_risco" }];
  const upserts: string[] = [];
  const insercoes: string[] = [];

  const client = {
    from(tabela: string) {
      if (tabela === "crm_lead_risk_states") {
        const consulta = (opts: { count?: string } | undefined, linhas: typeof gravados) => ({
          in: (_coluna: string, lote: string[]) => {
            const doLote = new Set(lote);
            return consulta(
              opts,
              linhas.filter((g) => doLote.has(g.lead_id)),
            );
          },
          order: () => ({
            range: async () => ({
              data: linhas,
              error: null,
              count: opts?.count ? linhas.length : null,
            }),
          }),
        });
        return {
          select: (_colunas: string, opts?: { count?: string }) => ({
            eq: () => consulta(opts, gravados),
          }),
          upsert: async (linha: { lead_id: string }) => {
            upserts.push(linha.lead_id);
            return { error: null };
          },
        };
      }
      if (tabela === "crm_lead_reactivations") {
        return {
          update: (payload: Partial<PropostaMock>) => {
            const filtros: Array<[string, unknown]> = [];
            const builder = {
              eq: (coluna: string, valor: unknown) => {
                filtros.push([coluna, valor]);
                return builder;
              },
              select: async (_colunas: string) => {
                const casa = filtros.every(([coluna, valor]) => {
                  if (coluna === "organization_id") return valor === proposta.organization_id;
                  if (coluna === "lead_id") return valor === proposta.lead_id;
                  if (coluna === "status") return valor === proposta.status;
                  return false;
                });
                if (!casa) return { data: [], error: null };
                Object.assign(proposta, payload);
                return { data: [{ id: proposta.id }], error: null };
              },
            };
            return builder;
          },
        };
      }
      if (tabela === "agent_inbox_items") {
        insercoes.push(tabela);
        throw new Error("o retorno do negócio não abre item na Central");
      }
      throw new Error(`tabela não modelada no dublê: ${tabela}`);
    },
  };

  return { client, upserts, insercoes };
}

describe("observaTravessias — lead_reactivated encerra a proposta viva (#6517)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    estados = [{ leadId: LEAD, contactId: null, bucket: "em_dia", since: AGORA, coldHours: 72 }];
  });

  it("negócio voltou a andar: a proposta pending é encerrada sem abrir item na Central", async () => {
    const proposta: PropostaMock = {
      id: PROPOSTA,
      organization_id: ORG,
      lead_id: LEAD,
      status: "pending",
      decided_at: null,
    };
    const db = adminDuble(proposta);

    const r = await observaTravessias(db.client as never, ORG, AGORA);

    expect(r.reativaram).toBe(1);
    expect(r.propostas).toBe(0);
    // A proposta viva saiu de `pending` com decisão datada — o CHECK da tabela
    // exige `decided_at` para qualquer status não-pendente.
    expect(proposta.status).toBe("expired");
    expect(proposta.decided_at).toBe(AGORA.toISOString());
    // O retorno já tem a SUA linha na timeline; encerrar a proposta não abre
    // item de caixa nem emite segunda atividade.
    expect(db.insercoes).toEqual([]);
    expect(vi.mocked(emitLeadActivity)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(emitLeadActivity).mock.calls[0]?.[1]).toMatchObject({
      leadId: LEAD,
      type: "lead_reactivated",
    });
  });
});
