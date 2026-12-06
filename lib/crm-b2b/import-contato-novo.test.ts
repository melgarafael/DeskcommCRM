/**
 * O contato novo da importação avisa as automações (A31): `contact.tag_added` só
 * para os contatos CRIADOS pelo lote e só quando a empresa ligou a etiqueta de
 * contato novo. Não cria tarefa, card nem conversa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { anunciarContatosNovosDoLote } from "./import-contato-novo";

const ORG = "22222222-2222-4222-8222-222222222222";
const LOTE = "33333333-3333-4333-8333-333333333333";
const MAX_ROWS = 1000;

function admin(opcoes: { settings?: unknown; ids?: string[]; erroDeLeitura?: boolean; recusas?: Set<string> } = {}) {
  const filtros: Array<[string, unknown]> = [];
  const rpcs: Array<{ nome: string; args: Record<string, unknown> }> = [];
  const lidas: string[] = [];
  const ids = opcoes.ids ?? [];
  let tabela = "";
  let contar = false;
  const consulta = {
    select: (_c?: string, op?: { count?: string }) => {
      contar = op?.count === "exact";
      return consulta;
    },
    eq: (c: string, v: unknown) => {
      filtros.push([c, v]);
      return consulta;
    },
    contains: (c: string, v: unknown) => {
      filtros.push([c, v]);
      return consulta;
    },
    order: () => consulta,
    maybeSingle: async () => ({ data: opcoes.settings === undefined ? null : { settings: opcoes.settings }, error: null }),
    range: (inicio: number, fim: number) => {
      lidas.push(tabela);
      return Promise.resolve(
        opcoes.erroDeLeitura
          ? { data: null, error: { message: "falhou" }, count: null }
          : {
              data: ids.slice(inicio, Math.min(fim + 1, inicio + MAX_ROWS)).map((id) => ({ id })),
              error: null,
              count: contar ? ids.length : null,
            },
      );
    },
  };
  const cliente = {
    from: (t: string) => {
      tabela = t;
      return consulta;
    },
    rpc: vi.fn(async (nome: string, args: Record<string, unknown>) => {
      rpcs.push({ nome, args });
      return { error: opcoes.recusas?.has(args.p_entity_id as string) ? { message: "recusado" } : null };
    }),
  } as unknown as SupabaseClient;
  return { cliente, filtros, rpcs, lidas };
}

const LIGADA = { crm: { tag_de_contato_novo: "Novo" } };

describe("anunciarContatosNovosDoLote", () => {
  it("opção desligada: não lê contato nenhum e não emite nada", async () => {
    for (const settings of [undefined, {}, { crm: {} }, { crm: { tag_de_contato_novo: "  " } }]) {
      const { cliente, rpcs, lidas } = admin({ settings, ids: ["c-1"] });
      expect(await anunciarContatosNovosDoLote(cliente, { organizationId: ORG, batchId: LOTE })).toEqual({ anunciados: 0, falhas: 0 });
      expect(rpcs).toHaveLength(0);
      expect(lidas).toHaveLength(0);
    }
  });

  it("lê só os contatos criados por este lote que levam a etiqueta, na organização do chamador", async () => {
    const { cliente, filtros } = admin({ settings: LIGADA, ids: [] });
    await anunciarContatosNovosDoLote(cliente, { organizationId: ORG, batchId: LOTE });
    expect(filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["source", "import_csv"],
        ["source_metadata->>import_batch_id", LOTE],
        ["tags", ["novo"]],
      ]),
    );
  });

  it("emite `contact.tag_added` por contato, com a tag, a org e o lote, sem service_origin de chamador", async () => {
    const { cliente, rpcs } = admin({ settings: LIGADA, ids: ["c-1", "c-2"] });
    const r = await anunciarContatosNovosDoLote(cliente, { organizationId: ORG, batchId: LOTE, requestId: "req-1" });
    expect(r).toEqual({ anunciados: 2, falhas: 0 });
    expect(rpcs.map((x) => x.nome)).toEqual(["emit_event", "emit_event"]);
    expect(rpcs[0]?.args).toEqual({
      p_event_type: "contact.tag_added",
      p_entity_kind: "contact",
      p_entity_id: "c-1",
      p_payload: { added_tags: ["novo"], tags: ["novo"], service_origin: null },
      p_metadata: { caused_by_rule: null, import_batch_id: LOTE, request_id: "req-1" },
      p_organization_id: ORG,
    });
  });

  it("pagina além do teto do PostgREST (1.500 contatos: nenhum fica sem aviso)", async () => {
    const ids = Array.from({ length: 1500 }, (_, i) => `c-${i}`);
    const { cliente, rpcs } = admin({ settings: LIGADA, ids });
    const r = await anunciarContatosNovosDoLote(cliente, { organizationId: ORG, batchId: LOTE });
    expect(r).toEqual({ anunciados: 1500, falhas: 0 });
    expect(new Set(rpcs.map((x) => x.args.p_entity_id)).size).toBe(1500);
  });

  it("evento recusado conta como falha e não derruba os outros; erro de leitura não emite nada", async () => {
    const { cliente } = admin({ settings: LIGADA, ids: ["c-1", "c-2", "c-3"], recusas: new Set(["c-2"]) });
    expect(await anunciarContatosNovosDoLote(cliente, { organizationId: ORG, batchId: LOTE })).toEqual({ anunciados: 2, falhas: 1 });

    const ruim = admin({ settings: LIGADA, ids: ["c-1"], erroDeLeitura: true });
    expect(await anunciarContatosNovosDoLote(ruim.cliente, { organizationId: ORG, batchId: LOTE })).toEqual({ anunciados: 0, falhas: -1 });
    expect(ruim.rpcs).toHaveLength(0);
  });
});
