// @vitest-environment node
/**
 * O MCP ENXERGA E ESCREVE AS OUTRAS PESSOAS DO NEGÓCIO (#1506 F3).
 *
 * A F1 leu, a F2 escreveu pela ROTA; esta fatia fecha o contrato para agentes:
 *
 *  - `crm_get_lead` devolve `contatos_relacionados` (âncora, nome, papel) SÓ
 *    depois das guardas que já existiam — organização conferida e contato do
 *    turno. No caminho `NEGOCIO_FORA_DA_CONVERSA` nenhuma leitura nova acontece;
 *  - `crm_link_contact_to_lead` vincula e desvincula com papel, pelo MESMO
 *    módulo da rota (`lib/leads/contatos-relacionados`), então as três defesas
 *    da F1/#3083 valem aqui sem cópia: organização do ALVO além da RLS, o
 *    principal não é participante de si mesmo e a trilha só diz "havia papel".
 *
 * O que este arquivo mede, caso a caso:
 *
 *  (a) vincular grava a linha com `target_kind='contact'`, `link_kind='related'`
 *      e o papel em `metadata`, e audita `lead.participant_added`;
 *  (b) `crm_get_lead` do MESMO negócio passa a devolver a pessoa;
 *  (c) desvincular apaga a linha e a leitura seguinte não traz mais a pessoa;
 *  (d) contato de OUTRA organização é recusado SEM gravar (a defesa que a RLS
 *      do `crm_lead_links` não cobre: ela só olha a org do NEGÓCIO);
 *  (e) contato igual ao principal é recusado com motivo — o card não exibe a
 *      mesma pessoa duas vezes;
 *  (f) violação do índice único vira CONFLITO nomeado, nunca um 500/throw.
 *
 * O dublê HONRA `eq`/`in`/`order`/`limit` e ESCREVE de verdade (upsert respeita
 * a identidade do índice único; delete apaga o que os filtros alcançam). Um
 * dublê de lista fixa passaria "gravou" sem gravar nada.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { crmGetLead, crmLinkContactToLead } from "@/lib/mcp/tools/leads";
import type { McpContext } from "@/lib/mcp/types";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LEAD = "11111111-1111-4111-8111-111111111111";
const PRINCIPAL = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const MARIA = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
const DE_OUTRA_ORG = "cccccccc-cccc-4ccc-8ccc-ccccccccccc3";

type Linha = Record<string, unknown>;

interface Estado {
  tabelas: Record<string, Linha[]>;
  /** Simula a corrida que o upsert não resolveu (unique_violation 23505). */
  erroNoUpsert: { code: string; message: string } | null;
}

function contato(id: string, organization_id: string, extra: Partial<Linha> = {}): Linha {
  return {
    id,
    organization_id,
    name: null,
    display_name: null,
    is_merged_into: null,
    is_anonymized: false,
    is_personal: false,
    phone_number: null,
    ...extra,
  };
}

function negocio(extra: Partial<Linha> = {}): Linha {
  return {
    id: LEAD,
    organization_id: ORG_A,
    title: "Negócio da Maria",
    contact_id: PRINCIPAL,
    pipeline_id: null,
    stage_id: null,
    owner_user_id: null,
    status: "open",
    ...extra,
  };
}

/**
 * Dublê de PostgREST com escrita de verdade e filtros aplicados. `upsert`
 * respeita `(lead_id, target_kind, target_id, link_kind)` — a identidade do
 * índice único `uniq_crm_lead_links_lead_target_link` — e `delete().select()`
 * devolve as linhas apagadas, como o PostgREST.
 */
function montarBanco(tabelas: Record<string, Linha[]>): Estado {
  const estado: Estado = { tabelas, erroNoUpsert: null };
  const identidade = (l: Linha) =>
    [l.lead_id, l.target_kind, l.target_id, l.link_kind].join("|");

  const from = (nome: string) => {
    const base = (estado.tabelas[nome] ??= []);
    const eqs: [string, unknown][] = [];
    const ins: [string, unknown[]][] = [];
    let ordem: { coluna: string; crescente: boolean } | null = null;
    let limite: number | null = null;
    let modo: "select" | "delete" = "select";

    const elo: Record<string, unknown> = {
      select: () => elo,
      order: (coluna: string, opcoes?: { ascending?: boolean }) => {
        ordem = { coluna, crescente: opcoes?.ascending !== false };
        return elo;
      },
      limit: (n: number) => {
        limite = n;
        return elo;
      },
      eq: (coluna: string, valor: unknown) => {
        eqs.push([coluna, valor]);
        return elo;
      },
      in: (coluna: string, valores: unknown[]) => {
        ins.push([coluna, valores]);
        return elo;
      },
      delete: () => {
        modo = "delete";
        return elo;
      },
      upsert: (linha: Linha) => {
        if (estado.erroNoUpsert) return Promise.resolve({ data: null, error: estado.erroNoUpsert });
        const i = base.findIndex((l) => identidade(l) === identidade(linha));
        if (i >= 0) base[i] = { ...base[i], ...linha };
        else base.push({ ...linha });
        return Promise.resolve({ data: null, error: null });
      },
    };

    const filtradas = () =>
      base.filter(
        (l) => eqs.every(([c, v]) => l[c] === v) && ins.every(([c, v]) => v.includes(l[c])),
      );
    const linhas = () => {
      let encontradas = filtradas();
      if (ordem) {
        const { coluna, crescente } = ordem;
        encontradas = [...encontradas].sort(
          (a, b) => String(a[coluna]).localeCompare(String(b[coluna])) * (crescente ? 1 : -1),
        );
      }
      if (limite !== null) encontradas = encontradas.slice(0, limite);
      return encontradas;
    };

    elo.maybeSingle = () => Promise.resolve({ data: linhas()[0] ?? null, error: null });
    elo.then = (
      aoOk?: (valor: { data: Linha[]; error: null }) => unknown,
      aoErr?: (erro: unknown) => unknown,
    ) => {
      if (modo === "delete") {
        const apagadas = linhas();
        for (const l of apagadas) {
          const i = base.indexOf(l);
          if (i >= 0) base.splice(i, 1);
        }
        return Promise.resolve({ data: apagadas, error: null }).then(aoOk, aoErr);
      }
      return Promise.resolve({ data: linhas(), error: null }).then(aoOk, aoErr);
    };

    return elo;
  };

  return Object.assign(estado, {
    // `nomesDosAtendentesCom` lê nomes por RPC; o negócio do teste não tem dono.
    rpc: () => Promise.resolve({ data: [], error: null }),
    from,
  }) as unknown as Estado;
}

type Banco = Estado & {
  from: (nome: string) => unknown;
  rpc: () => Promise<unknown>;
};

function ctxDoAgente(banco: Banco, contatoDoTurno?: string): McpContext {
  return {
    organizationId: ORG_A,
    role: "agent",
    actor: { type: "ai_agent", id: "run-de-a", role: "agent" },
    apiTokenId: "token-1",
    requestId: "req-1506-f3",
    supabase: banco as never,
    ...(contatoDoTurno ? { contatoDoTurno } : {}),
  };
}

function bancoPadrao(): Banco {
  return montarBanco({
    crm_leads: [negocio()],
    contacts: [
      contato(PRINCIPAL, ORG_A, { name: "João Principal" }),
      contato(MARIA, ORG_A, { name: "Maria Silva" }),
      contato(DE_OUTRA_ORG, ORG_B, { name: "João de Outra Empresa" }),
    ],
    crm_lead_links: [],
    conversations: [],
  }) as Banco;
}

function elo(nome: string, acao: "vincular" | "desligar", papel?: string) {
  return {
    lead_id: LEAD,
    contact_id: MARIA,
    acao,
    ...(papel === undefined ? {} : { papel }),
  };
}

async function vincular(
  banco: Banco,
  args: { lead_id?: string; contact_id?: string; acao?: "vincular" | "desligar"; papel?: string },
  contatoDoTurno?: string,
) {
  const def = crmLinkContactToLead;
  return (await def.handler(args as never, ctxDoAgente(banco, contatoDoTurno))) as Linha;
}

async function lerNegocio(banco: Banco, contatoDoTurno?: string) {
  return (await crmGetLead.handler({ lead_id: LEAD }, ctxDoAgente(banco, contatoDoTurno))) as Linha;
}

beforeEach(() => {
  vi.mocked(audit).mockClear();
});

describe("crm_link_contact_to_lead — vincular e desvincular (#1506 F3)", () => {
  it("(a) vincular grava o vínculo com papel e audita 'havia papel'", async () => {
    const banco = bancoPadrao();

    const r = await vincular(banco, elo(MARIA, "vincular", "Responsável financeiro"));

    expect(r).toEqual({
      lead_id: LEAD,
      contact_id: MARIA,
      papel: "Responsável financeiro",
      acao: "vincular",
    });
    expect(banco.tabelas.crm_lead_links).toEqual([
      expect.objectContaining({
        organization_id: ORG_A,
        lead_id: LEAD,
        target_kind: "contact",
        target_id: MARIA,
        link_kind: "related",
        metadata: { papel: "Responsável financeiro" },
      }),
    ]);
    // A trilha no NEGÓCIO, e o papel só como "havia papel": o texto é livre e
    // não vai para o audit.
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "lead.participant_added",
        organizationId: ORG_A,
        resourceType: "crm_lead",
        resourceId: LEAD,
        metadata: { contact_id: MARIA, com_papel: true },
      }),
    );
  });

  it("(b) crm_get_lead do mesmo negócio passa a devolver a pessoa", async () => {
    const banco = bancoPadrao();
    await vincular(banco, elo(MARIA, "vincular", "Responsável financeiro"));

    const r = await lerNegocio(banco);

    expect(r.contatos_relacionados).toEqual([
      { contact_id: MARIA, nome: "Maria Silva", papel: "Responsável financeiro" },
    ]);
    // O contrato antigo continua no lugar.
    expect((r.lead as Linha).id).toBe(LEAD);
  });

  it("(c) desvincular apaga a linha, e a leitura seguinte não traz a pessoa", async () => {
    const banco = bancoPadrao();
    await vincular(banco, elo(MARIA, "vincular", "Pagante"));

    const r = await vincular(banco, elo(MARIA, "desligar"));

    expect(r).toEqual({ lead_id: LEAD, contact_id: MARIA, papel: null, acao: "desligar" });
    expect(banco.tabelas.crm_lead_links).toEqual([]);
    expect(audit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "lead.participant_removed",
        resourceId: LEAD,
        metadata: { contact_id: MARIA },
      }),
    );
    const leitura = await lerNegocio(banco);
    expect(leitura.contatos_relacionados).toEqual([]);
  });

  it("(d) contato de OUTRA organização é recusado SEM gravar", async () => {
    const banco = bancoPadrao();

    const r = await vincular(banco, { lead_id: LEAD, contact_id: DE_OUTRA_ORG, acao: "vincular" });

    expect(r).toEqual({
      erro: { codigo: "contato_nao_encontrado", mensagem: "Contato não encontrado." },
    });
    expect(banco.tabelas.crm_lead_links).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("(e) contato igual ao principal é recusado com motivo", async () => {
    const banco = bancoPadrao();

    const r = await vincular(banco, { lead_id: LEAD, contact_id: PRINCIPAL, acao: "vincular" });

    expect(r).toEqual({
      erro: {
        codigo: "contato_e_o_principal",
        mensagem: "Este contato já é o contato principal do negócio.",
      },
    });
    expect(banco.tabelas.crm_lead_links).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("(f) duplicata devolve CONFLITO nomeado, nunca 500", async () => {
    const banco = bancoPadrao();
    banco.erroNoUpsert = { code: "23505", message: "duplicate key value violates unique constraint" };

    const r = await vincular(banco, elo(MARIA, "vincular", "Pagante"));

    expect(r).toEqual({
      erro: { codigo: "conflito", mensagem: "Este contato já está vinculado ao negócio." },
    });
    expect(banco.tabelas.crm_lead_links).toEqual([]);
  });
});

describe("crm_get_lead — guardas antes da leitura nova (#1506 F3)", () => {
  it("negócio de outro cliente no turno devolve NEGOCIO_FORA_DA_CONVERSA e NÃO lê os vínculos", async () => {
    const banco = bancoPadrao();
    await vincular(banco, elo(MARIA, "vincular", "Pagante"));
    // Conta as consultas a `crm_lead_links`: a recusa acontece ANTES de qualquer
    // leitura nova do vínculo (é o que o critério da fatia exige).
    const original = banco.from;
    let leiturasDeVinculo = 0;
    banco.from = (nome: string) => {
      if (nome === "crm_lead_links") leiturasDeVinculo++;
      return original(nome);
    };

    const r = await lerNegocio(banco, "dddddddd-dddd-4ddd-8ddd-dddddddddddd");

    expect(r).toMatchObject({ permitido: false, motivo: "fora_da_conversa" });
    expect(leiturasDeVinculo).toBe(0);
  });

  it("contato do turno igual ao principal continua devolvendo o negócio com as pessoas", async () => {
    const banco = bancoPadrao();
    await vincular(banco, elo(MARIA, "vincular", "Mãe"));

    const r = await lerNegocio(banco, PRINCIPAL);

    expect(r.contatos_relacionados).toEqual([{ contact_id: MARIA, nome: "Maria Silva", papel: "Mãe" }]);
  });
});
