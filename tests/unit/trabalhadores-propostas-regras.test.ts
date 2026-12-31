import { describe, expect, it, vi } from "vitest";

const chamada = vi.hoisted(() => vi.fn());
vi.mock("@/lib/agent-engine/edge/llm/run-model-call", () => ({ runModelCall: chamada }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({}) }));
vi.mock("@/lib/agent-engine/agent/request-deps", () => ({ requestTurnDeps: () => ({ llmCfg: {} }) }));

import { julgarComIa, vereditoCerto } from "@/lib/trabalhadores/ensaio/juiz";
import type { ItemVerificado, RespostaGuardada } from "@/lib/trabalhadores/ensaio/tipos";
import { OPERACOES } from "@/lib/trabalhadores/contratos";
import { operacaoDe } from "@/lib/trabalhadores/operacoes";
import type { EfeitoPrevisto } from "@/lib/trabalhadores/operacoes/tipos";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { efeitosDosPassos } from "@/lib/trabalhadores/operacoes/crm-comum";
import { efeitosNovos } from "@/lib/trabalhadores/propostas/aplicar";

const r = (x: Partial<RespostaGuardada> = {}): RespostaGuardada => ({
  situacao: "pronta", desde: "2099-01-01T00:00:00Z", texto: "Oi", acoes: [], bloqueada: false, passou: true, codigo: null, custo_microdolares: 1, tokens: 1, ...x,
});

it("toda operação do contrato está registrada com a própria chave", () => {
  for (const chave of OPERACOES) expect(operacaoDe(chave)?.chave).toBe(chave);
  expect(operacaoDe("toString")).toBeNull();
});

describe("efeitosNovos", () => {
  const e = (x: Partial<EfeitoPrevisto> = {}): EfeitoPrevisto => ({ classe: "envio_possivel", codigo: "c", quantidade: 3, ...x }) as EfeitoPrevisto;
  it("menor ou igual passa; maior, novo ou sem conta para", () => {
    expect(efeitosNovos([e()], [e(), e({ quantidade: 1 })])).toEqual([]);
    expect(efeitosNovos([e()], [e({ quantidade: 4 })])).toHaveLength(1);
    expect(efeitosNovos([e()], [e({ quantidade: null })])).toHaveLength(1);
    expect(efeitosNovos([e()], [e({ codigo: "outro" })])).toHaveLength(1);
    expect(efeitosNovos([e({ quantidade: null })], [e({ quantidade: 99 })])).toEqual([]);
  });
});

it("a sequência diz o que faz além de escrever: move, etiqueta, cria tarefa e chama outra", () => {
  const no = (id: string, type: string, config: object) => ({ id, type, label: id, position: { x: 0, y: 0 }, config });
  const grafo = (...nos: object[]) => flowGraphSchema.parse({ nodes: [no("t", "trigger", {}), ...nos], edges: [] });
  const codigos = (g: ReturnType<typeof grafo>) => efeitosDosPassos(g, 2, { origem: "Retomar" }).map((x) => [x.classe, x.codigo, x.quantidade]);
  expect(codigos(grafo(no("f", "end", { outcome: "exhausted" })))).toEqual([]);
  expect(
    codigos(grafo(
      no("m", "move_lead", { stage_id: "7a000000-0000-4000-8000-000000000001" }),
      no("m2", "move_lead", { stage_id: "7a000000-0000-4000-8000-000000000002" }),
      no("f", "end", { outcome: "converted", ao_finalizar: { tipo: "proximo_fluxo", fluxo: "outra" } }),
    )),
  ).toEqual([["dispara_automacao", "sequencia_move_o_negocio", 2], ["fala_com_cliente", "sequencia_chama_outra", 2]]);
});

describe("veredito", () => {
  it("o que é certo não gasta IA", () => {
    expect(vereditoCerto(r(), r())).toMatchObject({ resultado: "igual" });
    expect(vereditoCerto(r(), r({ texto: null }))).toMatchObject({ resultado: "pior" });
    expect(vereditoCerto(r({ bloqueada: true }), r())).toMatchObject({ resultado: "melhor" });
    expect(vereditoCerto(r(), r({ passou: false }))).toMatchObject({ resultado: "pior" });
    expect(vereditoCerto(r(), r({ situacao: "falhou" }))).toMatchObject({ resultado: null });
    expect(vereditoCerto(r(), r({ acoes: ["crm_move_lead"] }))).toBeNull();
  });

  const caso = (id: string): ItemVerificado => ({ orgId: "o", id, historico: [], pergunta: "?", esperado: null, materiais: [], atual: r({ texto: "ANTIGA" }), candidata: r({ texto: "NOVA" }) });
  it("a ordem das respostas varia e o resultado é o mesmo", async () => {
    const vistas = new Set<boolean>();
    for (const id of ["00000000", "01000000"]) {
      chamada.mockImplementationOnce(async (_p, _c, i: { messages: Array<{ content: string }> }) => {
        const texto = i.messages[0]!.content;
        const novaPrimeiro = texto.indexOf("NOVA") < texto.indexOf("ANTIGA");
        vistas.add(novaPrimeiro);
        return { result: { text: `{"melhor": "${novaPrimeiro ? "a" : "b"}", "motivo": "mais_clara"}` }, costCents: 0.5 };
      });
      expect(await julgarComIa(caso(id), (base) => base)).toEqual({ resultado: "melhor", motivo: "mais_clara", custo_microdolares: 5000 });
    }
    expect(vistas).toEqual(new Set([true, false]));
  });
  it("a IA que compara sabe de qual resposta o motivo fala, sem saber qual é a nova", async () => {
    chamada.mockResolvedValueOnce({ result: { text: '{"melhor": "a", "motivo": "mais_clara"}' }, costCents: null });
    await julgarComIa(caso("00"), (base) => base);
    const pedido = (chamada.mock.lastCall![2] as { messages: Array<{ content: string }> }).messages[0]!.content;
    expect(pedido).toContain("mais_completa, mais_correta e mais_clara falam da resposta MELHOR");
    expect(pedido).toContain("foge_do_esperado falam da PIOR");
    expect(pedido).not.toMatch(/de hoje|a nova/i);
  });
  it("o avaliador lê os documentos da empresa e, sem eles, não fala em invenção", async () => {
    const pedidoCom = async (materiais: string[] | null) => {
      chamada.mockResolvedValueOnce({ result: { text: '{"melhor": "igual", "motivo": "equivalente"}' }, costCents: null });
      await julgarComIa({ ...caso("00"), materiais }, (base) => base);
      return (chamada.mock.lastCall![2] as { messages: Array<{ content: string }> }).messages[0]!.content;
    };
    const com = await pedidoCom(["O corte custa R$ 80."]);
    expect(com).toContain('"documentos_da_empresa":["O corte custa R$ 80."]');
    expect(com).toContain("nem nos documentos da empresa conta como possível invenção");
    expect(await pedidoCom(null)).toContain("não use o motivo inventou");
  });
  it("resposta fora do formato ou falha vira sem veredito", async () => {
    chamada.mockResolvedValueOnce({ result: { text: "acho que a nova" }, costCents: null });
    expect(await julgarComIa(caso("00"), (base) => base)).toMatchObject({ resultado: null, motivo: "comparacao_ilegivel" });
    chamada.mockRejectedValueOnce(new Error("x"));
    expect(await julgarComIa(caso("00"), (base) => base)).toMatchObject({ resultado: null, motivo: "comparacao_falhou" });
  });
});
