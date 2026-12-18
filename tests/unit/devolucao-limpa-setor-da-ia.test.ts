/**
 * A DEVOLUÇÃO AO AUTOMÁTICO ENCERRA A CLASSIFICAÇÃO QUE A PRÓPRIA IA FEZ — E SÓ ELA.
 *
 * Medido numa instalação de teste (D6, 2026-11-20): a IA classificou a conversa como
 * "Departamento Técnico" por um defeito; no dia seguinte, depois de o técnico
 * atender e devolver, o mesmo cliente pediu orçamento e a conversa caiu na fila
 * técnica. `limparSetorDaIaNaDevolucao` prova, por efeito observável:
 *
 *   - setor da IA ou de automação ⇒ limpo, com a marca de origem junto, e auditado;
 *   - setor de PESSOA, ou sem marca (conta como pessoa) ⇒ fica;
 *   - a escrita é condicional ao setor lido (reclassificação concorrente ganha);
 *   - a organização filtra a leitura E a escrita (cliente de serviço não tem RLS);
 *   - módulo desligado ⇒ nada.
 *
 * ─── A escrita por CHAVE (#6122) ────────────────────────────────────────────
 *
 * A limpeza não manda mais o `metadata` inteiro: ela chama
 * `fn_conversation_patch` removendo SÓ `setor_origem`, com `sector_id: null` e a
 * condição `p_expect.sector_id = setor lido` na MESMA instrução. O que este
 * arquivo mede é o PEDIDO; o "as outras chaves continuam lá" e o
 * compare-and-set de verdade são provados contra o Postgres em
 * `tests/invariants/conversa-metadata-escrita-por-chave.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const auditar = vi.fn();
const moduloLigado = vi.fn();
vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => auditar(...a) }));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: (...a: unknown[]) => moduloLigado(...a),
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { limparSetorDaIaNaDevolucao } from "@/lib/atendimento/setor-da-conversa";

const ORG = "22222222-2222-4222-8222-222222222222";
const CONV = "44444444-4444-4444-8444-444444444444";
const SETOR = "523d5d92-3fe8-45c5-b4e2-357883021cfa";

interface Patch {
  fn: string;
  args: Record<string, unknown>;
}

/**
 * Banco falso com DUAS pernas: `from().select()` para a leitura e
 * `rpc("fn_conversation_patch")` para a escrita. Não há `update` — se a limpeza
 * voltar a regravar o objeto inteiro, o teste quebra.
 */
function fazerBanco(linha: Record<string, unknown> | null, opts: { patchCasa?: boolean } = {}) {
  const filtrosDaLeitura: Array<[string, unknown]> = [];
  const patches: Patch[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chain: any = {
    select: () => chain,
    update: () => {
      throw new Error("a limpeza não escreve o objeto inteiro: use fn_conversation_patch");
    },
    eq: (coluna: string, valor: unknown) => {
      filtrosDaLeitura.push([coluna, valor]);
      return chain;
    },
    maybeSingle: () => Promise.resolve({ data: linha, error: null }),
  };
  const db = {
    from: (tabela: string) => {
      expect(tabela).toBe("conversations");
      return chain;
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      patches.push({ fn, args });
      if (fn !== "fn_conversation_patch") return { data: null, error: null };
      if (opts.patchCasa === false) return { data: null, error: null };
      return { data: { id: CONV }, error: null };
    },
  };
  return { db, patches, filtrosDaLeitura };
}

const ATOR = { tipo: "user" as const, userId: "11111111-1111-4111-8111-111111111111" };

async function limpar(linha: Record<string, unknown> | null, opts?: { patchCasa?: boolean }) {
  const banco = fazerBanco(linha, opts);
  const r = await limparSetorDaIaNaDevolucao({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: banco.db as any,
    organizationId: ORG,
    conversationId: CONV,
    ator: ATOR,
    requestId: "req-1",
  });
  return { r, patches: banco.patches, filtrosDaLeitura: banco.filtrosDaLeitura };
}

beforeEach(() => {
  auditar.mockReset();
  moduloLigado.mockReset();
  moduloLigado.mockResolvedValue(true);
});

describe("limparSetorDaIaNaDevolucao", () => {
  it.each([["ia"], ["automacao"]])(
    "⭐ setor gravado por `%s`: limpa a coluna E a marca, condicionado ao setor lido, e audita",
    async (origem) => {
      const { r, patches } = await limpar({
        sector_id: SETOR,
        metadata: {
          setor_origem: origem,
          ia_retomada: { em: "2026-11-20T20:30:19Z", por: "pessoa" },
        },
      });
      expect(r).toEqual({ limpou: true, de: SETOR });
      expect(patches).toHaveLength(1);
      const pedido = patches[0]!;
      expect(pedido.fn).toBe("fn_conversation_patch");
      expect(pedido.args).toMatchObject({
        p_organization_id: ORG,
        p_conversation_id: CONV,
        p_columns: { sector_id: null },
        // A marca de origem sai; o resto do metadata NÃO viaja no pedido — é o
        // que impede esta escrita de apagar a chave de outro módulo.
        p_metadata_remove: ["setor_origem"],
        p_metadata_set: {},
        p_expect: { sector_id: SETOR },
      });
      expect(JSON.stringify(pedido.args)).not.toContain("ia_retomada");
      expect(auditar).toHaveBeenCalledTimes(1);
      expect(auditar.mock.calls[0]![0]).toMatchObject({
        action: "conversation.sector_changed",
        organizationId: ORG,
        resourceId: CONV,
        metadata: {
          de: SETOR,
          para: null,
          motivo: "devolucao_ao_automatico",
          origem_do_setor_limpo: origem,
        },
      });
    },
  );

  it("setor escolhido por PESSOA fica: só uma pessoa desfaz a fila que uma pessoa escolheu", async () => {
    const { r, patches } = await limpar({
      sector_id: SETOR,
      metadata: { setor_origem: "manual" },
    });
    expect(r).toEqual({ limpou: false, motivo: "setor_de_pessoa" });
    expect(patches).toEqual([]);
    expect(auditar).not.toHaveBeenCalled();
  });

  it("setor SEM marca de origem conta como pessoa (regra 4) e fica", async () => {
    const { r, patches } = await limpar({ sector_id: SETOR, metadata: {} });
    expect(r).toEqual({ limpou: false, motivo: "setor_de_pessoa" });
    expect(patches).toEqual([]);
  });

  it("conversa sem setor: nada a limpar", async () => {
    const { r } = await limpar({ sector_id: null, metadata: { setor_origem: "ia" } });
    expect(r).toEqual({ limpou: false, motivo: "sem_setor" });
  });

  it("reclassificação entre a leitura e a escrita: a escrita casa 0 linhas e nada é auditado", async () => {
    const { r } = await limpar({ sector_id: SETOR, metadata: { setor_origem: "ia" } }, { patchCasa: false });
    expect(r).toEqual({ limpou: false, motivo: "corrida" });
    expect(auditar).not.toHaveBeenCalled();
  });

  it("a condição do setor vai na MESMA instrução da escrita (compare-and-set)", async () => {
    const { patches } = await limpar({ sector_id: SETOR, metadata: { setor_origem: "ia" } });
    // Não é `.eq("sector_id", ...)` numa chamada separada: o setor exigido entra
    // no pedido da escrita, então ninguém troca o setor entre a conferência e o
    // UPDATE — e a troca de setor de outro módulo não é desfeita por esta limpeza.
    expect(patches[0]!.args.p_expect).toEqual({ sector_id: SETOR });
  });

  it("a leitura também filtra a organização: conversa de outra org não é encontrada", async () => {
    const { r, filtrosDaLeitura } = await limpar(null);
    expect(r).toEqual({ limpou: false, motivo: "sem_setor" });
    expect(filtrosDaLeitura).toContainEqual(["organization_id", ORG]);
  });

  it("módulo de setores desligado: nem lê a conversa", async () => {
    moduloLigado.mockResolvedValue(false);
    const { r, patches, filtrosDaLeitura } = await limpar({
      sector_id: SETOR,
      metadata: { setor_origem: "ia" },
    });
    expect(r).toEqual({ limpou: false, motivo: "setores_desligados" });
    expect(filtrosDaLeitura).toHaveLength(0);
    expect(patches).toEqual([]);
  });
});
