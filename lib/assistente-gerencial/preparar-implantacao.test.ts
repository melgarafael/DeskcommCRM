// @vitest-environment node
import { resultadoDoPlano } from "./resultado-do-pedido";
import { guardaProgresso, relerEmJanelas } from "./janelas-do-plano";
import { impactoDaRotina } from "./impacto-da-rotina";
import { randomUUID } from "node:crypto";
import { beforeEach, it, vi, expect } from "vitest";
import { evaluateConditions } from "@/lib/automation/conditions";
import { assinarPlano, planoValido } from "./assinatura-do-plano";
import { montarRegra, desenharFluxo } from "./desenho-da-implantacao";
import { validarFerramentasDoRascunho } from "./implantacao";
import { pedidoDeImplantacao, type Recurso } from "./implantacao-schema";
import { prepararImplantacao, etapasNovas, ordenarRecursos } from "./preparar-implantacao";
import type { ContextoPlano } from "./preparar-plano";
import { localizar, estadoDoRecurso } from "./reler-implantacao";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 7).toString("base64") } }));
vi.mock("./implantacao", () => ({
  dependencias: async () => ({ canal: false, credencial: false }),
  validarFerramentasDoRascunho: vi.fn(),
}));
vi.mock("./reler-implantacao", () => ({ localizar: vi.fn(), estadoDoRecurso: vi.fn() }));

const c = {
  org: randomUUID(),
  usuario: randomUUID(),
  db: {},
  requestId: randomUUID(),
} as ContextoPlano;
const agente = (nome: string): Extract<Recurso, { recurso: "agente" }> => ({
  recurso: "agente",
  nome,
  instrucoes: "Entenda a necessidade do cliente antes de sugerir o próximo passo.",
  funil: "Projetos",
  fluxo: "Retorno",
  materiais: ["Montagem"],
});
const funil: Recurso = {
  recurso: "funil",
  nome: "Projetos",
  etapas_abertas: ["Entrada", "Orçamento"],
};
const fluxo: Recurso = {
  recurso: "fluxo",
  nome: "Retorno",
  etapas: [{ acao: "lembrete", texto: "Ver orçamento", espera_minutos: 60, vence_em_dias: 1 }],
};
const material: Recurso = {
  recurso: "material",
  nome: "Montagem",
  itens: [{ pergunta: "Montam?", resposta: "Sim." }],
};
const regra: Extract<Recurso, { recurso: "automacao" }> = {
  recurso: "automacao",
  nome: "Ligar",
  evento: "lead.stage_changed",
  etiqueta: "Loja",
  recorte: { funil: "Projetos", etapa: "Orçamento" },
  efeito: { acao: "tarefa", titulo: "Ligar amanhã", vence_em_dias: 1 },
};
const pedido = { recursos: [regra, agente("Triagem"), agente("Projeto"), material, funil, fluxo] };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(localizar).mockResolvedValue(null);
});

it("ordena e vincula um pedido completo sem criar, publicar ou enviar", async () => {
  const plano = await prepararImplantacao(c, pedido);
  const ps = plano.dados.passos.filter((p) => p.tipo === "implantacao");
  expect(ps.map((p) => p.conteudo.recurso)).toEqual([
    "funil",
    "material",
    "fluxo",
    "agente",
    "agente",
    "automacao",
  ]);
  expect(ps[0]!.etapas.map((e) => e.name)).toEqual(["Entrada", "Orçamento", "Ganho", "Perdido"]);
  for (const p of ps.slice(3, 5)) {
    expect(p.destino?.funil.id).toBe(ps[0]!.id);
    expect(p.materiais).toEqual([ps[1]!.id]);
    expect(p.fluxo_id).toBe(ps[2]!.id);
  }
  expect(ps[5]?.destino?.etapa?.id).toBe(ps[0]?.etapas[1]?.id);
  expect(plano.dados.dependencias).toEqual({ canal: false, credencial: false });
  expect(plano.dados.conferidos).toEqual([]);
  expect(planoValido(plano, c.org, c.usuario)).toBe(true);
  expect(planoValido(plano, randomUUID(), c.usuario)).toBe(false);
  expect(planoValido(plano, c.org, randomUUID())).toBe(false);
  expect(assinarPlano({ ...plano.dados, passos: ps.slice(1) }).assinatura).not.toEqual(
    plano.assinatura,
  );
  const repetido = await prepararImplantacao(c, pedido);
  expect(repetido.dados.passos.map((p) => p.tipo === "implantacao" && p.id)).toEqual(
    ps.map((p) => p.id),
  );
});

it("reaproveita o funil e as etapas reais e só acrescenta vínculos solicitados", async () => {
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const etapas = etapasNovas(c.org, ids[0]!, ["Entrada", "Orçamento"]);
  for (const [i, id] of ids.entries()) {
    vi.mocked(localizar).mockResolvedValueOnce(id);
    vi.mocked(estadoDoRecurso).mockResolvedValueOnce({
      estado: "revisão",
      versao: new Date().toISOString(),
      etapas: i === 0 ? etapas : undefined,
      vincular: i === 3,
    });
  }
  const plano = await prepararImplantacao(c, {
    recursos: [{ ...agente("Projeto"), instrucoes: null }],
  });
  const ps = plano.dados.passos.filter((p) => p.tipo === "implantacao");
  expect(ps.map((p) => p.id)).toEqual(ids);
  expect(ps.map((p) => p.modo)).toEqual(["usar", "usar", "usar", "vincular"]);
  expect(ps[3]!.fluxo_id).toBe(ids[2]);
  expect(ps[3]!.materiais).toEqual([ids[1]]);
});

it("uma referência ausente não autoriza criar nem escolher um funil por aproximação", async () => {
  await expect(prepararImplantacao(c, { recursos: [agente("Projeto")] })).rejects.toThrow(/funil/);
  await expect(
    prepararImplantacao(c, {
      recursos: [funil, { ...regra, recorte: { funil: "Projetos", etapa: "Outra" } }],
    }),
  ).rejects.toThrow(/etapa/);
  expect(() => ordenarRecursos([funil, { ...funil, nome: "projetos" }])).toThrow(/repetidos/);
  expect(() => etapasNovas(c.org, "funil", ["Ganho"])).toThrow(/distintas/);
});
it("o servidor recusa escolher autonomia, destino, IDs e ações fora do catálogo", async () => {
  for (const extra of [
    { id: randomUUID() },
    { ativo: true },
    { channel_session_id: randomUUID() },
    { organization_id: randomUUID() },
  ])
    expect(
      pedidoDeImplantacao.safeParse({ recursos: [{ ...agente("Loja"), ...extra }] }).success,
    ).toBe(false);
  vi.mocked(validarFerramentasDoRascunho).mockRejectedValueOnce(Error("indisponível"));
  await expect(
    prepararImplantacao(c, {
      recursos: [
        { ...agente("Loja"), funil: null, fluxo: null, materiais: [], ferramentas: ["fora"] },
      ],
    }),
  ).rejects.toThrow(/indisponível/);
});

it("o motor aplica os três filtros e o responsável é o vendedor do negócio", () => {
  const destino = {
    funil: { nome: "Projetos", id: randomUUID() },
    etapa: { nome: "Orçamento", id: randomUUID() },
  };
  const config = montarRegra(regra, null, destino);
  const fatos = {
    contact: { tags: ["Loja"] },
    lead: { pipeline_id: destino.funil.id },
    event: { to_stage_id: destino.etapa.id },
  };
  expect(evaluateConditions(config.conditions, fatos)).toBe(true);
  for (const fora of [
    { contact: { tags: [] } },
    { lead: { pipeline_id: randomUUID() } },
    { event: { to_stage_id: randomUUID() } },
  ])
    expect(evaluateConditions(config.conditions, { ...fatos, ...fora })).toBe(false);
  expect(config.actions).toMatchObject([
    { type: "create_task", config: { atribuir_a: "dono_do_lead", vence_em_dias: 1 } },
  ]);
  expect(() => montarRegra(regra, null, null)).toThrow();
  expect(() =>
    montarRegra({ ...regra, efeito: { acao: "iniciar", fluxo: "Retorno" } }, null, destino),
  ).toThrow();
});
it("respeita a ordem das esperas, ações internas e mensagens", () => {
  const g = desenharFluxo({
    recurso: "fluxo",
    nome: "Teste",
    etapas: [
      { acao: "lembrete", espera_minutos: 60, vence_em_dias: 1, texto: "Ligar" },
      { acao: "mensagem", espera_minutos: 1440, texto: "Tem alguma dúvida?" },
    ],
  });
  expect(g.nodes.map((n) => n.type)).toEqual([
    "trigger",
    "wait",
    "internal_task",
    "wait",
    "action",
    "end",
  ]);
  expect(g.edges).toHaveLength(5);
  expect(g.nodes[3]!.config).toMatchObject({ duration_ms: 86400000 });
});

it("apresenta uma revisão só, inclusive para referências cruzando a primeira janela", async () => {
  const agentes = Array.from({ length: 13 }, (_, i) => agente("Atendimento " + i));
  const plano = await prepararImplantacao(c, {
    recursos: [...agentes, material, funil, fluxo, regra],
  });
  expect(plano.dados.passos).toHaveLength(17);
  expect(plano.dados.passos.at(-2)).toMatchObject({
    fluxo_id: plano.dados.passos[2]?.tipo === "implantacao" ? plano.dados.passos[2].id : "ausente",
  });
  expect(guardaProgresso(plano.dados)).toBe(true);
  const primeiro = resultadoDoPlano(plano).resultado;
  expect(primeiro).toMatchObject({ estado: "revisao", janela: 1, janelas: 2, conferidos: 0 });
  expect(primeiro.itens.every((i) => i.efeito === "pendente")).toBe(true);
  const recibos = plano.dados.passos.map((p) => ({
    id: p.tipo === "implantacao" ? p.id : randomUUID(),
    versao: new Date().toISOString(),
  }));
  const parcial = assinarPlano({ ...plano.dados, conferidos: recibos.slice(0, 12) });
  expect(resultadoDoPlano(parcial, "conferido").resultado).toMatchObject({
    estado: "parcial",
    janela: 2,
  });
  expect(resultadoDoPlano(parcial, undefined, true).resultado.itens[12]?.efeito).toBe("incerto");
  const final = assinarPlano({ ...plano.dados, conferidos: recibos });
  expect(resultadoDoPlano(final, "conferido").resultado.itens.at(-1)?.efeito).toBe("pausada");
  expect(impactoDaRotina(final.dados.passos.at(-1)!)).toBe("interno");
  expect(resultadoDoPlano(final, "rever").resultado.estado).toBe("conferir");
  expect(JSON.stringify(resultadoDoPlano(final, "conferido"))).not.toContain(plano.dados.usuario);
  expect(() => assinarPlano({ ...plano.dados, conferidos: [...recibos, ...recibos] })).toThrow();
  expect(() =>
    assinarPlano({
      ...plano.dados,
      passos: [
        ...plano.dados.passos,
        {
          tipo: "tarefa",
          negocio: null,
          titulo: "Tarefa",
          contato: { id: randomUUID(), versao: new Date().toISOString(), nome: "Lia" },
          prazo: new Date().toISOString(),
        },
      ],
    }),
  ).toThrow();
});

it("não perde itens no limite nem aceita uma duplicata na outra janela", () => {
  const lista = Array.from({ length: 36 }, (_, i) => ({ ...fluxo, nome: "Rever " + i }));
  expect(ordenarRecursos(lista)).toHaveLength(36);
  expect(() => ordenarRecursos([...lista, agente("Outro")])).toThrow();
  expect(() => ordenarRecursos([...lista.slice(0, 13), { ...fluxo, nome: " REVER 0 " }])).toThrow();
});

it("interrompe as leituras antes da próxima janela quando uma dependência muda", async () => {
  const vistos: number[] = [];
  await expect(
    relerEmJanelas(
      Array.from({ length: 20 }, (_, i) => i),
      async (i) => {
        vistos.push(i);
        if (i === 11) throw Error("mudou");
      },
    ),
  ).rejects.toThrow("mudou");
  expect(vistos).toEqual(Array.from({ length: 12 }, (_, i) => i));
});

it("simula o evento compatível e recusa cada condição omitida antes de propor a rotina", async () => {
  const p = await prepararImplantacao(c, { recursos: [funil, regra] });
  const passo = p.dados.passos[1];
  if (passo?.tipo !== "implantacao") throw Error("faltou a automação");
  expect(passo.exclusoes_simuladas).toBe(3);
  const { ensaiarFiltros } = await import("./simular-filtros");
  const config = montarRegra(regra, null, passo.destino);
  expect(() => ensaiarFiltros(regra, passo.destino, config.conditions)).not.toThrow();
  if (!Array.isArray(config.conditions)) throw Error("esperava lista");
  const filtros = config.conditions;
  for (const i of filtros.keys()) {
    expect(() =>
      ensaiarFiltros(
        regra,
        passo.destino,
        filtros.filter((_, j) => i !== j),
      ),
    ).toThrow(/simulação/);
  }
  const porTag = {
    ...regra,
    recorte: null,
    evento: "contact.tag_added" as const,
    efeito: { acao: "etiquetar" as const, etiqueta: "recebido" },
  };
  const tag = montarRegra(porTag, null, null);
  expect(ensaiarFiltros(porTag, null, tag.conditions)).toBe(2);
});
