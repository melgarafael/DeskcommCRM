// @vitest-environment node
/**
 * #6721 — A PROPOSTA DE RETOMADA NÃO NASCE NUM NEGÓCIO JÁ FECHADO.
 *
 * O defeito: `propoeReativacao` lia o negócio (só o `contact_id`) e inseria a
 * proposta na chamada seguinte. Quem chamava já tinha conferido que o negócio
 * estava `open`, mas essa conferência acontecia ANTES: se o negócio fechasse
 * entre a leitura e o INSERT, a proposta nascia `pending` num negócio fechado.
 * O gatilho do fecho (#6718) não vê esse caso: ele dispara no UPDATE de
 * `crm_leads`, não no INSERT em `crm_lead_reactivations`.
 *
 * O conserto mora no próprio INSERT: `insert ... select` condicionado ao
 * negócio `open` (com contato, sem proposta viva) e com `for update` na linha
 * do negócio, para um fecho simultâneo esperar e não escapar pela janela. Sem
 * schema novo — a porta SQL (`@/lib/db`) é a mesma que o resto do produto usa.
 *
 * O que este arquivo prova: o SQL do INSERT carrega a guarda e os parâmetros
 * do tenant; negócio fechado na leitura nem chega ao INSERT; e a corrida
 * (fechou depois da leitura, o INSERT condicionado não casa) devolve `null`
 * sem criar proposta. A sabotagem que tira `l.status = 'open'` do SQL reprova
 * o primeiro caso.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { createAdminClient } from "@/lib/supabase/admin";

const porta = vi.hoisted(() => ({ queryOne: vi.fn() }));

vi.mock("@/lib/db", () => ({
  portaDaAplicacao: () => ({ queryOne: porta.queryOne }),
}));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));

import { propoeReativacao } from "@/lib/leads/reactivation";

const ORG = "00000000-0000-4000-8000-000000000001";
const LEAD = "00000000-0000-4000-8000-000000000011";
const CONTATO = "00000000-0000-4000-8000-000000000031";
const PROP = "00000000-0000-4000-8000-000000000021";
const AGORA = new Date("2026-12-20T12:00:00Z");
const VENCE_EM = new Date(AGORA.getTime() + 48 * 3_600_000).toISOString();

interface Estado {
  negocio: { contact_id: string | null; status: string | null } | null;
  viva: { id: string } | null;
  /** Toda tentativa de INSERT pelo PostgREST: o de proposta não pode existir. */
  insertsNoPostgrest: string[];
  /** Colunas pedidas na leitura do negócio. */
  colunasDoNegocio: string[];
}

function estadoBase(parcial: Partial<Estado> = {}): Estado {
  return {
    negocio: { contact_id: CONTATO, status: "open" },
    viva: null,
    insertsNoPostgrest: [],
    colunasDoNegocio: [],
    ...parcial,
  };
}

/** Dublê do cliente admin: só as duas leituras que `propoeReativacao` faz. */
function adminFalso(estado: Estado): ReturnType<typeof createAdminClient> {
  const encadeia = (terminal: () => Promise<{ data: unknown; error: null }>) => {
    const b = {
      eq: () => b,
      maybeSingle: terminal,
    };
    return b;
  };
  return {
    from(tabela: string) {
      if (tabela === "crm_leads") {
        return {
          select: (colunas: string) => {
            estado.colunasDoNegocio.push(colunas);
            return encadeia(async () => ({
              data: estado.negocio ? { ...estado.negocio } : null,
              error: null,
            }));
          },
        };
      }
      if (tabela === "crm_lead_reactivations") {
        return {
          select: () =>
            encadeia(async () => ({ data: estado.viva ? { ...estado.viva } : null, error: null })),
          insert: () => {
            estado.insertsNoPostgrest.push(tabela);
            throw new Error("o INSERT da proposta não usa o PostgREST");
          },
        };
      }
      throw new Error(`tabela inesperada no dublê: ${tabela}`);
    },
  } as unknown as ReturnType<typeof createAdminClient>;
}

describe("propoeReativacao — proposta não nasce em negócio fechado (#6721)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("negócio que fecha ENTRE a leitura e o INSERT não ganha proposta", async () => {
    const estado = estadoBase();
    porta.queryOne.mockResolvedValue(null);

    const proposta = await propoeReativacao(adminFalso(estado), {
      organizationId: ORG,
      leadId: LEAD,
      coldHours: 48,
      now: AGORA,
    });

    // A leitura viu o negócio aberto; fechou antes do INSERT, e o INSERT
    // condicionado não casou nenhuma linha — nenhuma proposta nasce.
    expect(proposta).toBeNull();
    expect(estado.insertsNoPostgrest).toEqual([]);
    expect(porta.queryOne).toHaveBeenCalledTimes(1);

    const [sql, params] = porta.queryOne.mock.calls[0] as [string, unknown[]];
    // A guarda que reprova a sabotagem: sem `l.status = 'open'` o INSERT
    // voltaria a criar pending num negócio fechado.
    expect(sql).toContain("l.status = 'open'");
    expect(sql).toContain("l.contact_id is not null");
    expect(sql).toContain("not exists");
    expect(sql).toMatch(/for update of l/i);
    expect(sql).toContain("on conflict do nothing");
    expect(params).toEqual([LEAD, ORG, VENCE_EM]);
  });

  it("negócio já fechado na leitura: nem chega ao INSERT condicionado", async () => {
    const estado = estadoBase({ negocio: { contact_id: CONTATO, status: "lost" } });

    const proposta = await propoeReativacao(adminFalso(estado), {
      organizationId: ORG,
      leadId: LEAD,
      coldHours: 48,
      now: AGORA,
    });

    expect(proposta).toBeNull();
    expect(porta.queryOne).not.toHaveBeenCalled();
    expect(estado.insertsNoPostgrest).toEqual([]);
    // A leitura já pergunta o status, para o caso comum sair sem tocar o banco.
    expect(estado.colunasDoNegocio).toEqual(["contact_id, status, nao_comercial_em"]);
  });

  it("negócio aberto e sem proposta viva: a proposta nasce e devolve o id", async () => {
    const estado = estadoBase();
    porta.queryOne.mockResolvedValue({ id: PROP });

    const proposta = await propoeReativacao(adminFalso(estado), {
      organizationId: ORG,
      leadId: LEAD,
      coldHours: 48,
      now: AGORA,
    });

    expect(proposta).toEqual({ id: PROP, leadId: LEAD, expiresAt: new Date(VENCE_EM) });
    // A escrita vai pelo INSERT condicionado, não pelo PostgREST.
    expect(estado.insertsNoPostgrest).toEqual([]);
  });

  it("perdeu a corrida para outro tick (on conflict do nothing): null, sem erro", async () => {
    const estado = estadoBase();
    porta.queryOne.mockResolvedValue(null);

    const proposta = await propoeReativacao(adminFalso(estado), {
      organizationId: ORG,
      leadId: LEAD,
      coldHours: 48,
      now: AGORA,
    });

    expect(proposta).toBeNull();
  });
});
