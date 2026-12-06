/**
 * ADICIONAR EMPRESAS A UMA CAMPANHA EXISTENTE — issue #4359, item 2.
 *
 * ## O pedido
 *
 * Quem já tem uma campanha pausada e arrumou mais empresas (nova planilha, nova
 * busca) hoje precisa criar OUTRA campanha e escolher tudo de novo. O pedido é
 * acrescentar as empresas à campanha que já existe, com a MESMA triagem de uma
 * campanha nova (`previaDaPlanilha`: contato do CRM, supressão da LGPD, linha
 * repetida) — e sem reabrir os negócios nem as conversas que ela já criou.
 *
 * ## A régua
 *
 * Só campanha PAUSADA recebe empresas: a fila de uma campanha rodando é lida
 * pelo tick no mesmo instante, e acrescentar linha no meio do envio mudaria o
 * ritmo enquanto ele acontece. Campanha arquivada também recusa — quem saiu da
 * lista não volta a receber empresa escondida.
 *
 * ## O que este arquivo prova
 *
 * Sem banco: o `Pool` é um dublê que responde por SQL. Prova o formato aceito
 * pela rota (campo a mais é 422), as três recusas com a frase LITERAL que a
 * tela mostra, o `insert` no `campaign_id` existente, a contagem que soma em
 * vez de sobrescrever e o controle de que nada é apagado.
 */
import { describe, expect, it, vi } from "vitest";

import type { CandidatoNaPlanilha } from "./importacao-previa";
import type { Prospect } from "./schema";
import { ProspectingError } from "./provider";
import {
  adicionarEmpresasDaPlanilha,
  MSG_ADICIONAR_EMPRESAS_ARQUIVADA,
  MSG_ADICIONAR_EMPRESAS_NAO_ENCONTRADA,
  MSG_ADICIONAR_EMPRESAS_PAUSADA,
} from "./store";
import { adicionarEmpresasCamposSchema } from "./schema";

const ORG = "11111111-1111-4111-8111-111111111111";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const OUTRA = "44444444-4444-4444-8444-444444444444";
const FONE_ENTRA = "+5511900001001";
const FONE_CONTATO = "+5511900001002";
const FONE_SUPRIMIDO = "+5511900001003";
/** Já é candidato de uma campanha da organização: o `unique` de telefone barra o insert. */
const FONE_EM_CAMPANHA = "+5511900001004";

function prospect(phone: string): Prospect {
  return {
    key: `planilha:${phone}`,
    name: "Empresa Exemplo",
    phone,
    website: null,
    category: null,
    address: null,
    maps_url: null,
    rating: null,
    reviews: null,
    emails: [],
    socials: [],
  };
}

const PLANILHA = {
  candidatos: [
    { linha: 2, prospect: prospect(FONE_ENTRA) },
    { linha: 3, prospect: prospect(FONE_CONTATO) },
    { linha: 4, prospect: prospect(FONE_SUPRIMIDO) },
  ] as CandidatoNaPlanilha[],
  erros: [],
};

type Linha = {
  id: string;
  status: string;
  config: Record<string, unknown> | null;
  result_count: number;
  skipped_count: number;
};
type Chamada = { sql: string; params: unknown[] };

/**
 * Banco de mentira do lock: guarda a LINHA de verdade e aplica o `update` pelo
 * que o SQL diz — é o que permite perguntar, no fim, "a contagem somou?".
 */
function banco(
  linhas: Linha[] = [
    { id: CAMPANHA, status: "paused", config: {}, result_count: 2, skipped_count: 0 },
  ],
  jaCandidatos: ReadonlySet<string> = new Set(),
) {
  const estado = new Map(linhas.map((l) => [l.id, { ...l }]));
  const chamadas: Chamada[] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    chamadas.push({ sql, params });
    if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }], rowCount: 1 };
    if (sql.startsWith("select pg_advisory_unlock")) return { rows: [], rowCount: 0 };
    if (sql === "begin" || sql === "commit" || sql === "rollback") return { rows: [], rowCount: 0 };
    if (sql.includes("from prospecting_campaigns where organization_id=$1 and id=$2")) {
      const linha = estado.get(params[1] as string);
      return { rows: linha ? [{ ...linha }] : [], rowCount: linha ? 1 : 0 };
    }
    // A ficha com o telefone: uma das três linhas já é contato do CRM.
    if (sql.includes("select c.phone_number as phone"))
      return { rows: [{ phone: FONE_CONTATO }], rowCount: 1 };
    // A supressão da LGPD: uma das três linhas foi apagada a pedido do titular.
    if (sql.includes("from unnest($2::text[])"))
      return { rows: [{ phone: FONE_SUPRIMIDO }], rowCount: 1 };
    // `on conflict do nothing`: o telefone que já é candidato volta com rowCount 0.
    if (sql.startsWith("insert into prospecting_candidates"))
      return { rows: [], rowCount: jaCandidatos.has(params[3] as string) ? 0 : 1 };
    if (sql.startsWith("update prospecting_campaigns")) {
      const linha = estado.get(params[1] as string);
      if (linha) {
        linha.result_count += params[2] as number;
        linha.skipped_count += params[3] as number;
      }
      return { rows: linha ? [{ id: linha.id }] : [], rowCount: linha ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  const client = { query, release: vi.fn() };
  return { pool: { connect: async () => client, query } as never, estado, chamadas };
}

describe("o schema da rota de adicionar empresas", () => {
  it("aceita só a campanha de destino — o resto vem do arquivo", () => {
    expect(adicionarEmpresasCamposSchema.safeParse({ campanha_id: CAMPANHA }).success).toBe(true);
  });

  it("recusa campo a mais: organização vem da sessão, não do formulário", () => {
    expect(
      adicionarEmpresasCamposSchema.safeParse({ campanha_id: CAMPANHA, organization_id: ORG })
        .success,
    ).toBe(false);
    expect(adicionarEmpresasCamposSchema.safeParse({ campanha_id: "nao-e-uuid" }).success).toBe(
      false,
    );
  });
});

describe("adicionarEmpresasDaPlanilha: a campanha que recebe", () => {
  it("campanha de outra organização (ou inexistente) é 404 com a frase da tela", async () => {
    const { pool } = banco([
      { id: OUTRA, status: "paused", config: {}, result_count: 0, skipped_count: 0 },
    ]);
    const erro = await adicionarEmpresasDaPlanilha(pool, ORG, CAMPANHA, PLANILHA).catch((e) => e);
    expect(erro).toBeInstanceOf(ProspectingError);
    expect(erro.message).toBe(MSG_ADICIONAR_EMPRESAS_NAO_ENCONTRADA);
    expect(erro.status).toBe(404);
  });

  it("campanha arquivada recusa, mandando desarquivar antes", async () => {
    const { pool } = banco([
      {
        id: CAMPANHA,
        status: "paused",
        config: { arquivada_em: "2026-11-11T12:00:00.000Z" },
        result_count: 2,
        skipped_count: 0,
      },
    ]);
    const erro = await adicionarEmpresasDaPlanilha(pool, ORG, CAMPANHA, PLANILHA).catch((e) => e);
    expect(erro).toBeInstanceOf(ProspectingError);
    expect(erro.message).toBe(MSG_ADICIONAR_EMPRESAS_ARQUIVADA);
    expect(erro.status).toBe(409);
  });

  it("campanha que NÃO está pausada recusa, mandando pausar antes", async () => {
    for (const status of ["running", "draft", "completed"]) {
      const { pool } = banco([
        { id: CAMPANHA, status, config: {}, result_count: 2, skipped_count: 0 },
      ]);
      const erro = await adicionarEmpresasDaPlanilha(pool, ORG, CAMPANHA, PLANILHA).catch((e) => e);
      expect(erro, status).toBeInstanceOf(ProspectingError);
      expect(erro.message, status).toBe(MSG_ADICIONAR_EMPRESAS_PAUSADA);
      expect(erro.status, status).toBe(409);
    }
  });

  it("grava só a linha que passou e SOMA a contagem em vez de sobrescrever", async () => {
    const { pool, estado, chamadas } = banco();
    const r = await adicionarEmpresasDaPlanilha(pool, ORG, CAMPANHA, PLANILHA);

    expect(r).toMatchObject({
      campaign_id: CAMPANHA,
      inseridos: 1,
      ja_na_base: 2,
      total_linhas: 3,
    });
    // A mesma triagem da campanha nova: contato do CRM e LGPD ficam de fora com motivo.
    expect(r.fora.map((f) => f.codigo)).toEqual(["contato_do_crm", "suprimido_lgpd"]);

    const inserts = chamadas.filter((c) => c.sql.startsWith("insert into prospecting_candidates"));
    expect(inserts).toHaveLength(1);
    // O candidato entra na campanha EXISTENTE — nunca numa campanha nova.
    expect(inserts[0]!.params[1]).toBe(CAMPANHA);
    expect(inserts[0]!.params[2]).toBe(`planilha:${FONE_ENTRA}`);

    const update = chamadas.find((c) => c.sql.startsWith("update prospecting_campaigns"));
    expect(update!.params).toEqual([ORG, CAMPANHA, 1, 2]);
    // 2 + 1 entra; 0 + 2 fica de fora — somou, não zerou o histórico.
    expect(estado.get(CAMPANHA)).toMatchObject({ result_count: 3, skipped_count: 2 });
  });

  it("a linha que o unique de telefone barra (já candidata de uma campanha) entra nas recusadas com motivo", async () => {
    // Prova de tela do #5730: a linha repetida de outra lista sumia do recibo —
    // contava em `ja_na_base`, mas não em `fora`, que é de onde sai a tela.
    const planilha = {
      candidatos: [
        ...PLANILHA.candidatos,
        { linha: 5, prospect: prospect(FONE_EM_CAMPANHA) },
      ] as CandidatoNaPlanilha[],
      erros: [],
    };
    const { pool } = banco(undefined, new Set([FONE_EM_CAMPANHA]));
    const r = await adicionarEmpresasDaPlanilha(pool, ORG, CAMPANHA, planilha);
    expect(r).toMatchObject({ inseridos: 1, ja_na_base: 3, total_linhas: 4 });
    expect(r.fora.map((f) => [f.linha, f.codigo])).toEqual([
      [3, "contato_do_crm"],
      [4, "suprimido_lgpd"],
      [5, "ja_em_campanha"],
    ]);
    expect(r.fora[2]).toMatchObject({ telefone: FONE_EM_CAMPANHA, motivo: "Já está numa campanha." });
    expect(r.resumo.ja_em_campanha).toBe(1);
    // Toda linha que não entrou tem motivo: o recibo e o cartão contam o mesmo número.
    expect(r.fora).toHaveLength(r.ja_na_base);
  });

  it("planilha de 1 linha só, já candidata: 0 entram e a linha volta com o motivo", async () => {
    const { pool } = banco(undefined, new Set([FONE_EM_CAMPANHA]));
    const r = await adicionarEmpresasDaPlanilha(pool, ORG, CAMPANHA, {
      candidatos: [{ linha: 2, prospect: prospect(FONE_EM_CAMPANHA) }] as CandidatoNaPlanilha[],
      erros: [],
    });
    expect(r).toMatchObject({ inseridos: 0, ja_na_base: 1 });
    expect(r.fora.map((f) => f.codigo)).toEqual(["ja_em_campanha"]);
  });

  it("campanha pausada pela JANELA vira pausa da pessoa: só o Retomar, que enfileira, a reativa", async () => {
    // A volta automática da janela (`retomarCampanhasNaJanela`) só muda o status;
    // as empresas `new` ficariam fora da fila para sempre se a marca sobrevivesse.
    const { pool, chamadas } = banco();
    await adicionarEmpresasDaPlanilha(pool, ORG, CAMPANHA, PLANILHA);
    const update = chamadas.find((c) => c.sql.startsWith("update prospecting_campaigns"));
    expect(update!.sql).toContain("pausada_pela_janela=false");
    // O aviso "volta sozinha na próxima abertura" sai junto, como na ação `pause`.
    expect(update!.sql).toContain("error=case when pausada_pela_janela then null else error end");
  });

  it("CONTROLE: adicionar não apaga nem toca negócio, conversa ou candidato já gravado", async () => {
    const { pool, chamadas } = banco();
    await adicionarEmpresasDaPlanilha(pool, ORG, CAMPANHA, PLANILHA);
    for (const chamada of chamadas) {
      expect(chamada.sql).not.toMatch(/\bdelete\b|\btruncate\b/i);
      expect(chamada.sql).not.toContain("crm_leads");
      expect(chamada.sql).not.toContain("conversations");
      // A organização vem da sessão em TODA leitura/escrita da campanha.
      if (chamada.sql.includes("prospecting_campaigns")) expect(chamada.params[0]).toBe(ORG);
    }
  });
});
