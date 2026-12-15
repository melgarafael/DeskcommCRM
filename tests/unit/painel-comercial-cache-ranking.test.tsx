/**
 * O CACHE DO PAINEL COMERCIAL NÃO VAZA E-MAIL PARA O LINK PÚBLICO.
 *
 * O ranking "quem moveu o lead" mostra o e-mail de quem não tem nome na tela
 * logada e nunca no link público (`semEmail`). Com o cache por organização,
 * a tela logada lendo PRIMEIRO não pode deixar guardado um resultado que a
 * versão pública da mesma organização reaproveite: o modo sem e-mail está na
 * chave. Pelo miolo de verdade (`montarConteudoDoPainel`), com um banco em
 * memória que só entende as frases do painel.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Db } from "@/lib/db";
import { zerarCacheDoPainel } from "@/lib/painel-comercial/cache";
import { configPadrao } from "@/lib/painel-comercial/config";

vi.mock("@/app/app/analise/comercial/_components/GraficoDiario", () => ({ GraficoDiario: () => <div data-grafico /> }));

import { filtrosDoPainel, montarConteudoDoPainel } from "@/app/app/analise/comercial/_components/ConteudoDoPainel";

const ORG = "11111111-1111-4111-8111-111111111111";
const FUNIL = "a0000000-0000-4000-8000-000000000001";
const ETAPA = "a0000000-0000-4000-8000-000000000002";
const LEAD = "a0000000-0000-4000-8000-000000000003";
const QUEM_MOVEU = "00000000-0000-4000-8000-0000000000bb";
const EMAIL = "pessoa-sem-nome@exemplo.test";
const AGORA = new Date("2026-12-15T15:00:00Z");

const consultas: { sql: string; params: readonly unknown[] }[] = [];

const db: Db = {
  async query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
    consultas.push({ sql, params });
    if (params[0] !== ORG) return [];
    if (sql.includes("from public.crm_pipelines")) return [{ id: FUNIL, nome: "Funil", posicao: 0 }] as T[];
    if (sql.includes("from public.crm_stages")) {
      return [{ id: ETAPA, pipeline_id: FUNIL, nome: "Visita Agendada", posicao: 0, is_won: false, is_lost: false }] as T[];
    }
    if (sql.includes("from public.crm_leads") && sql.includes("as campos")) {
      return [
        {
          id: LEAD,
          pipeline_id: FUNIL,
          stage_id: ETAPA,
          status: "open",
          tags: [],
          source: null,
          lost_reason: null,
          lost_from_stage_id: null,
          created_at: "2026-11-01T12:00:00Z",
          closed_at: null,
          stage_changed_at: "2026-12-10T12:00:00Z",
          campos: {},
        },
      ] as T[];
    }
    if (sql.includes("type = 'stage_changed'") && sql.includes("performed_by_user_id")) {
      return [{ lead_id: LEAD, stage_id: ETAPA, em: "2026-12-10T12:00:00Z", por: QUEM_MOVEU }] as T[];
    }
    if (sql.includes("fn_nomes_dos_membros")) {
      // Sem nome cadastrado: o modo logado cai para o e-mail, o público não.
      return [{ user_id: QUEM_MOVEU, nome: params[2] === true ? null : EMAIL }] as T[];
    }
    return [];
  },
  async queryOne<T>(): Promise<T | null> {
    return null;
  },
};

async function ranking(publico: boolean): Promise<string> {
  const filtros = filtrosDoPainel({ aba: "ranking" }, { timezone: "America/Sao_Paulo", agora: AGORA, abas: ["ranking"] });
  const { conteudo } = await montarConteudoDoPainel({
    db,
    organizationId: ORG,
    config: configPadrao(),
    filtros,
    agora: AGORA,
    idioma: "pt-BR",
    publico,
  });
  return renderToStaticMarkup(<>{conteudo}</>);
}

beforeEach(() => {
  zerarCacheDoPainel();
  consultas.length = 0;
});

describe("cache do painel × link público", () => {
  it("a tela logada lê o ranking primeiro; a pública da mesma organização vem depois sem e-mail", async () => {
    const logado = await ranking(false);
    expect(logado).toContain(EMAIL);

    const publico = await ranking(true);
    expect(publico).not.toContain(EMAIL);
    expect(publico).not.toContain("@");

    // A base foi aproveitada (uma leitura de leads só), os nomes não: um pedido por modo.
    expect(consultas.filter((c) => c.sql.includes("from public.crm_leads") && c.sql.includes("as campos"))).toHaveLength(1);
    const nomes = consultas.filter((c) => c.sql.includes("fn_nomes_dos_membros"));
    expect(nomes.map((c) => c.params[2])).toEqual([false, true]);
  });

  it("e na ordem inversa também: a pública primeiro não esconde o e-mail da logada", async () => {
    expect(await ranking(true)).not.toContain(EMAIL);
    expect(await ranking(false)).toContain(EMAIL);
  });
});
