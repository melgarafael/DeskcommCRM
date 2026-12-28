import { documento } from "./alertas-e-modelos";
import { randomUUID } from "node:crypto";
import { it, vi, expect, beforeEach } from "vitest";
import { documentoDaCadencia } from "./cadencia";
import { valorDoAjuste } from "./ajustes-de-tela";
import { novaMarca } from "./identidade";
import { gerarArquivo, conferirReversao } from "./lotes";
import { conferirLote, proporOperacoes, revisarOperacao } from "./operacoes";
import {
  tarefasNativas,
  pedidoNativo,
  type PassoNativo,
  type TarefaNativa,
} from "./operacoes-schema";

const { consultar, acesso } = vi.hoisted(() => ({ consultar: vi.fn(), acesso: vi.fn() }));
vi.mock("@/app/api/v1/team/route", () => ({ GET: consultar }));
vi.mock("./acesso", () => ({ contextoDaSessao: acesso }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("../assinatura-do-plano", () => ({ assinarPlano: (d: unknown) => d }));
const c = { org: randomUUID(), usuario: randomUUID(), requestId: randomUUID() };
const membro = {
  full_name: "Pessoa Teste",
  user_id: randomUUID(),
  role: "manager",
  accepted_at: "2026-01-01",
  revoked_at: null,
};
const papel = { acao: "alterar_papel", pessoa: membro.full_name, papel: "agent" } as const;
const etapa = { acao: "criar_etapa", horas: 4, nome: "Contato", funil: "Ativo" } as const;
const venda = {
  acao: "registrar_venda",
  negocio: "Loja",
  valor_centavos: 1250,
  moeda: "BRL",
  dia: "2026-01-06",
} as const;
const empresa = { nome: 'Casa "Sol", Sul', cnpj: "11222333000181" };
const lote = { acao: "importar_empresas" as const, lote: "Sul", empresas: [empresa] };
const etapaNoPlano = (pedido: TarefaNativa): PassoNativo => ({
  tipo: "operacao_empresa",
  pedido,
  alvo: c.org,
  id: randomUUID(),
  instante: new Date().toISOString(),
  anterior: null,
  base: "a".repeat(64),
});
beforeEach(() => {
  vi.resetAllMocks();
  acesso.mockResolvedValue({ telas: new Set(["/app/team"]) });
});
it.each([
  { ...etapa, organization_id: c.org },
  { ...papel, papel: "admin" },
  { ...venda, valor_centavos: 0 },
  { ...venda, dia: "2026-02-30" },
  { ...lote, empresas: [{ nome: "Teste" }] },
  { ...lote, empresas: Array(26).fill(empresa) },
])("rejeita entradas inválidas na operação $acao", (q) => {
  expect(tarefasNativas.safeParse(q).success).toBe(false);
});
it("aceita várias etapas e veda alvos repetidos antes da confirmação", () => {
  expect(pedidoNativo.safeParse({ operacoes: [etapa, venda, papel] }).success).toBe(true);
  expect(() =>
    conferirLote([etapaNoPlano(etapa), etapaNoPlano({ ...etapa, nome: "Ligar" })]),
  ).not.toThrow();
  expect(() =>
    conferirLote([etapaNoPlano(etapa), etapaNoPlano({ ...etapa, nome: " CONTATO " })]),
  ).toThrow();
  expect(() =>
    conferirLote([etapaNoPlano(venda), etapaNoPlano({ ...venda, valor_centavos: 1800 })]),
  ).toThrow();
});
it("escapa o CSV, recusa fórmulas, repetição e CNPJ inválido", () => {
  expect(gerarArquivo(lote)).toBe('Empresa,CNPJ\r\n"Casa ""Sol"", Sul",11222333000181');
  for (const empresas of [
    [empresa, empresa],
    [{ ...empresa, nome: " =1+1" }],
    [{ ...empresa, cnpj: "00000000000000" }],
  ])
    expect(() => gerarArquivo({ ...lote, empresas })).toThrow();
});
it("exige dados fornecidos na mensagem e uma revisão exclusiva do lote", async () => {
  for (const operacoes of [[lote], [lote, papel]])
    await expect(proporOperacoes(c, { operacoes }, 'Sul Casa "Sol", Sul')).rejects.toThrow();
  expect(acesso).not.toHaveBeenCalled();
});
it.each([
  [{ ...membro, user_id: c.usuario }],
  [{ ...membro, role: "admin" }],
  [{ ...membro, revoked_at: "2026-01-03" }],
  [membro, { ...membro, user_id: randomUUID() }],
])("recusa equipe ambígua, pessoal ou protegida", async (...pessoas) => {
  consultar.mockResolvedValueOnce(Response.json({ data: pessoas }));
  await expect(proporOperacoes(c, { operacoes: [papel] })).rejects.toThrow();
  expect(acesso).toHaveBeenCalledWith(c, true);
});
it("consulta novamente o papel e barra a confirmação obsoleta", async () => {
  consultar
    .mockResolvedValueOnce(Response.json({ data: [membro] }))
    .mockResolvedValueOnce(Response.json({ data: [{ ...membro, role: "viewer" }] }));
  const plano = (await proporOperacoes(c, { operacoes: [papel] })) as unknown as {
    passos: PassoNativo[];
  };
  const p = plano.passos[0]!;
  expect(p.anterior).toBe("manager");
  await expect(revisarOperacao(c, p)).rejects.toThrow();
  expect(consultar).toHaveBeenCalledTimes(2);
});
it("bloqueia serviço sem módulo disponível", async () => {
  await expect(
    proporOperacoes(c, {
      operacoes: [
        {
          acao: "cadastrar_servico",
          nome: "Pintura",
          codigo: "P01",
          moeda: "BRL",
          valor_centavos: 200,
          tipo: "projeto",
          unidade: "valor_fechado",
          prazo_dias_uteis: 3,
        },
      ],
    }),
  ).rejects.toThrow(/disponível/);
});

it("exige o recibo nativo com exclusão de exatamente as empresas revisadas", () => {
  const apagados = { contatos: 0, pessoas: 0, empresas: 2 };
  expect(() => conferirReversao({ apagados, mantidos: [] }, 2)).not.toThrow();
  for (const resposta of [
    { apagados, mantidos: [{}] },
    { apagados: { ...apagados, pessoas: 1 }, mantidos: [] },
    { apagados: { ...apagados, empresas: 1 }, mantidos: [] },
    { empresas: [1, 2] },
    { apagaria: apagados, mantidos: [] },
  ]) {
    expect(() => conferirReversao(resposta, 2)).toThrow();
  }
});

const acessoMembro = {
  acao: "acesso_da_equipe",
  operacao: "reativar",
  pessoa: "Pessoa Teste",
} as const;
it("reativar exige acesso revogado, nome explícito e revisão individual", async () => {
  for (const ops of [[acessoMembro, etapa], [acessoMembro]])
    await expect(
      proporOperacoes(c, { operacoes: ops }, ops.length === 1 ? "reative" : "Pessoa Teste"),
    ).rejects.toThrow();
  expect(consultar).not.toHaveBeenCalled();
  consultar.mockResolvedValueOnce(Response.json({ data: [membro] }));
  await expect(
    proporOperacoes(c, { operacoes: [acessoMembro] }, "Reative Pessoa Teste"),
  ).rejects.toThrow();
  consultar.mockResolvedValueOnce(
    Response.json({ data: [{ ...membro, revoked_at: "2026-12-18" }] }),
  );
  await expect(
    proporOperacoes(c, { operacoes: [acessoMembro] }, "Reative Pessoa Teste"),
  ).resolves.toBeDefined();
  expect(acesso).toHaveBeenCalledWith(c, true);
});
it("impede confundir homônimos ativos e removidos", async () => {
  consultar.mockResolvedValueOnce(
    Response.json({
      data: [membro, { ...membro, user_id: randomUUID(), revoked_at: "2026-12-18" }],
    }),
  );
  await expect(proporOperacoes(c, { operacoes: [papel] })).rejects.toThrow();
});
it.each([
  { acao: "meus_lembretes", minutos: 42 },
  { acao: "tipos_de_link", tipos: ["site", "site"] },
  { acao: "tipos_de_link", tipos: [] },
  { acao: "densidade_da_tela", densidade: "invalida" },
  { acao: "prazo_de_etapa_parada", regra: "Fluxo", dias: 0 },
  { acao: "criar_cadencia", nome: "Lista", passos: [], ativa: true },
  { ...acessoMembro, user_id: c.usuario },
])("recusa entrada inválida em $acao", (q) => {
  expect(tarefasNativas.safeParse(q).success).toBe(false);
});
it("preserva a identidade e o remetente ao mudar só uma cor", () => {
  const original = {
    app_name: "Loja",
    accent_hex: "#2277bb",
    accent_dark_hex: "#558822",
    email_from_name: "Equipe",
    email_reply_to: null,
  };
  expect(
    novaMarca(original, { acao: "ajustar_marca", campo: "accent_dark_hex", valor: null }),
  ).toEqual({ ...original, accent_dark_hex: null });
});
it("respeita a ordem do catálogo de tipos", () => {
  expect(valorDoAjuste({ acao: "tipos_de_link", tipos: ["linkedin", "site"] })).toBe(
    "site, linkedin",
  );
});
it("preserva a ordem, os textos e os prazos da cadência sem inscrever pessoas", () => {
  const email = {
    tipo: "email",
    assunto: "Visita",
    corpo: "Que dia?",
    mesma_conversa: false,
  } as const;
  const espera = { tipo: "espera", dias_uteis: 2 } as const;
  const base = { acao: "criar_cadencia", nome: "Visita" } as const;
  expect(
    documentoDaCadencia(
      { ...base, passos: [email, espera, { tipo: "tarefa", titulo: "Ligar", prazo_dias: 1 }] },
      "op",
    ),
  ).toEqual([
    { tipo: "email", assunto: "Visita", corpo: "Que dia?", mesmaConversa: false, id: "op-1" },
    { id: "op-2", tipo: "espera", diasUteis: 2 },
    { tipo: "tarefa", titulo: "Ligar", prazoDias: 1, id: "op-3" },
  ]);
  expect(() => documentoDaCadencia({ ...base, passos: [espera] }, "op")).toThrow();
  expect(() =>
    documentoDaCadencia({ ...base, passos: [{ ...email, mesma_conversa: true }] }, "op"),
  ).toThrow();
});
it("não cria pessoas repetidas em empresas distintas sem resolver a identidade", () => {
  const pessoa = {
    acao: "cadastrar_pessoa",
    nome: "Lia Ramos",
    empresa: "Empresa A",
    cargo: null,
    departamento: null,
    decide: false,
  } as const;
  expect(() =>
    conferirLote([
      etapaNoPlano(pessoa),
      etapaNoPlano({ ...pessoa, empresa: "Empresa B", nome: "LIA RAMOS" }),
    ]),
  ).toThrow();
});

it("mantém a ordem dos blocos obrigatórios no modelo e recusa variáveis incompletas", () => {
  const modelo = {
    acao: "criar_modelo_proposta" as const,
    nome: "Serviço",
    secoes: [
      { titulo: "Escopo", texto: "Revisão" },
      { titulo: "Valor", texto: "Sob consulta" },
    ],
  };
  expect(documento(modelo)).toMatchObject({
    mostrar_itens: true,
    mostrar_condicoes: true,
    section_order: ["secao_1", "secao_2"],
    sections: [
      { required: true, title: "Escopo" },
      { required: true, title: "Valor" },
    ],
  });
  expect(() =>
    documento({ ...modelo, secoes: [{ titulo: "Cliente", texto: "Olá {{nome" }] }),
  ).toThrow();
  expect(() =>
    conferirLote([etapaNoPlano(modelo), etapaNoPlano({ ...modelo, nome: "SERVICO" })]),
  ).toThrow();
});
it("não permite marcar alertas por id, em massa ou de outra pessoa", async () => {
  const a = {
    acao: "estado_alerta" as const,
    operacao: "resolver" as const,
    titulo: "Atendimento",
  };
  for (const extra of [{ id: c.usuario }, { para_user_id: c.usuario }, { operacao: "todos" }])
    expect(tarefasNativas.safeParse({ ...a, ...extra }).success).toBe(false);
  await expect(proporOperacoes(c, { operacoes: [a] }, "Resolva todos")).rejects.toThrow(/título/);
  expect(() =>
    conferirLote([etapaNoPlano(a), etapaNoPlano({ ...a, operacao: "ciente" })]),
  ).toThrow();
});
