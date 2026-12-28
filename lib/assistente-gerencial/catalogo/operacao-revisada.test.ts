import { randomUUID } from "node:crypto";
import { vi, expect, it, beforeEach } from "vitest";
import {
  proporOperacoes,
  revisarOperacao,
  gravarOperacao,
  conferirOperacao,
} from "./operacao-revisada";
import { pedidosDeOperacao, passoOperacaoRevisada } from "./operacao-revisada-schema";
import { incluirAjustesRevisados } from "./objetivo-do-operador";
import type { ContextoPlano } from "./preparar-plano";
const ctx = vi.hoisted(() => ({
  catalogo: vi.fn(),
  lead: vi.fn(),
  conferir: vi.fn(),
  gravar: vi.fn(),
  entrada: vi.fn(),
  criar: vi.fn(),
  redirecionar: vi.fn(),
  resolver: vi.fn(),
  suporte: vi.fn(),
  antes: vi.fn(),
  disparo: vi.fn(),
}));
vi.mock("./catalogo-do-operador", () => ({ catalogoDoOperador: ctx.catalogo }));
vi.mock("./rotina-do-negocio", () => ({ localizarNegocio: ctx.lead }));
vi.mock("@/app/api/v1/leads/_handler", () => ({ updateLeadHandler: ctx.gravar }));
vi.mock("./funil-da-rotina", () => ({ resolverRecorte: ctx.resolver }));
vi.mock("@/lib/operacao/entradas-automaticas", () => ({
  definirEntradaRevisada: ctx.entrada,
  criarEntradaPausada: ctx.criar,
  redirecionarEntradaPausada: ctx.redirecionar,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: ctx.suporte }));
vi.mock("../recibo-do-operador", () => ({ reciboDaOperacao: ctx.conferir }));
vi.mock("./preparar-plano", () => ({
  acesso: async () => ({ org: { role: "manager" }, user: { idioma: "pt" } }),
  semDisparo: ctx.disparo,
  termo: (v: string) => v,
  Impedimento: class extends Error {},
  mudou: "mudou",
  unico: (xs: unknown[], msg: string) => {
    if (xs.length !== 1) throw new Error(msg);
    return xs[0];
  },
}));
const lead = {
  id: randomUUID(),
  contact_id: randomUUID(),
  stage_id: randomUUID(),
  pipeline_id: randomUUID(),
  owner_user_id: randomUUID(),
  owner_agent_id: null,
  status: "open",
  updated_at: "v1",
  pessoa: "Lia",
  title: "Curso",
  value_cents: 500,
  currency: "BRL",
  expected_close_date: null,
};
const idDaEntrada: string = randomUUID();
const fonte = {
  id: idDaEntrada,
  name: "Feira",
  kind: "form",
  updated_at: "v1",
  is_active: true,
  authorize_ai_on_capture: true,
  default_pipeline_id: lead.pipeline_id,
  default_stage_id: lead.stage_id,
};
const editar = {
  acao: "editar_negocio" as const,
  negocio: "Curso",
  pessoa: "Lia",
  novo_titulo: null,
  valor_centavos: 0,
  moeda: "BRL",
  fechamento: "2027-03-05",
};
const pausar = {
  acao: "estado_entrada" as const,
  nome: "Feira",
  entrada: randomUUID(),
  ativa: false,
};
const entradas = new Map([[pausar.entrada, { id: fonte.id, versao: "v1" }]]);
const negocios = new Map([
  [
    JSON.stringify({ negocio: "Curso", pessoa: "Lia", regra: null }),
    JSON.stringify([lead.id, "v1", null]),
  ],
]);
const banco = { fontes: [fonte], derivado: false };
function from() {
  const q = {
    select: () => q,
    eq: () => q,
    ilike: () => q,
    maybeSingle: () => ({
      throwOnError: async () => ({ data: { name: "Anterior", is_archived: false } }),
    }),
    limit: () => q,
    throwOnError: async () => ({ data: banco.fontes }),
    single: async () => ({ data: { valor_pelas_vendas: banco.derivado } }),
  };
  return q;
}
const c = { org: randomUUID(), usuario: randomUUID(), db: { from } } as unknown as ContextoPlano;
const preparar = async () => {
  const planos = await proporOperacoes(c, [editar, pausar], entradas, negocios);
  return planos.map((p) => passoOperacaoRevisada.parse(p.dados.passos[0]));
};
beforeEach(() => {
  vi.resetAllMocks();
  ctx.catalogo.mockResolvedValue([{ id: editar.acao }, { id: pausar.acao }]);
  ctx.lead.mockResolvedValue(lead);
  banco.fontes = [fonte];
  banco.derivado = false;
});
it("propõe dois alvos sem escrever nem carregar a referência temporária e recusa alvos repetidos", async () => {
  const planos = await proporOperacoes(c, [editar, pausar], entradas, negocios);
  expect(incluirAjustesRevisados([], planos)).toHaveLength(2);
  expect(() => incluirAjustesRevisados([], [...planos, ...planos])).toThrow();
  expect(JSON.stringify(planos)).not.toContain(pausar.entrada);
  expect(ctx.entrada).not.toHaveBeenCalled();
  expect(ctx.gravar).not.toHaveBeenCalled();
});
it("conserva zero e as colunas não solicitadas, amarra a escrita ao dono e exige recibo", async () => {
  const [p] = await preparar();
  if (!p) throw Error();
  await gravarOperacao(c, p, ctx.antes);
  expect(ctx.gravar).toHaveBeenCalledWith(
    c.db,
    expect.objectContaining({ organization_id: c.org }),
    lead.id,
    { value_cents: 0, expected_close_date: editar.fechamento },
    {
      revisaoSemDono: {
        versao: "v1",
        contato: lead.contact_id,
        etapa: lead.stage_id,
        funil: lead.pipeline_id,
        vendedorAnterior: lead.owner_user_id,
      },
    },
  );
  await expect(conferirOperacao(c, p)).rejects.toThrow("mudou");
  ctx.lead.mockResolvedValue({
    ...lead,
    value_cents: 0,
    expected_close_date: editar.fechamento,
    updated_at: "v2",
  });
  await conferirOperacao(c, p);
  expect(ctx.conferir).toHaveBeenCalledWith(c, p.operacao, "crm_lead", "lead.updated", lead.id);
});
it("recusa moeda diferente, valor calculado por vendas, versão alterada e suporte somente leitura", async () => {
  await expect(
    proporOperacoes(c, [{ ...editar, moeda: "EUR" }], entradas, negocios),
  ).rejects.toThrow(/moeda/);
  const [p] = await preparar();
  if (!p) throw Error();
  banco.derivado = true;
  await expect(revisarOperacao(c, p)).rejects.toThrow(/vendas/);
  banco.derivado = false;
  ctx.lead.mockResolvedValue({ ...lead, updated_at: "v2" });
  await expect(gravarOperacao(c, p, ctx.antes)).rejects.toThrow("mudou");
  ctx.suporte.mockResolvedValue({});
  await expect(gravarOperacao(c, p, ctx.antes)).rejects.toThrow(/permissão/);
  expect(ctx.antes).not.toHaveBeenCalled();
  expect(ctx.gravar).not.toHaveBeenCalled();
});
it("exige consulta recente, autorização e nome único antes de pausar", async () => {
  await expect(proporOperacoes(c, [pausar], new Map(), negocios)).rejects.toThrow(/Consulte/);
  banco.fontes = [fonte, fonte];
  await expect(preparar()).rejects.toThrow(/única/);
  ctx.catalogo.mockResolvedValue([]);
  await expect(preparar()).rejects.toThrow(/permissão/);
  expect(ctx.entrada).not.toHaveBeenCalled();
});
it("bloqueia alterações de autorização da IA e confere a pausa com recibo próprio", async () => {
  const [, p] = await preparar();
  if (!p) throw Error();
  banco.fontes = [{ ...fonte, authorize_ai_on_capture: false }];
  await expect(gravarOperacao(c, p, ctx.antes)).rejects.toThrow("mudou");
  expect(ctx.entrada).not.toHaveBeenCalled();
  banco.fontes = [fonte];
  await gravarOperacao(c, p, ctx.antes);
  expect(ctx.entrada).toHaveBeenCalledWith(expect.objectContaining({ organizationId: c.org }), {
    id: fonte.id,
    ativa: false,
    versao: "v1",
  });
  banco.fontes = [{ ...fonte, updated_at: "v2", is_active: false }];
  await conferirOperacao(c, p);
  expect(ctx.conferir).toHaveBeenCalledWith(
    c,
    p.operacao,
    "webhook_source",
    "webhook.source_updated",
    fonte.id,
  );
});
it("recusa campos estranhos, data inexistente e lote acima do limite", () => {
  for (const acoes of [
    [{ ...pausar, path_token: "indevido" }],
    [{ ...editar, fechamento: "2027-02-30" }],
    Array(9).fill(editar),
  ])
    expect(pedidosDeOperacao.safeParse({ acoes }).success).toBe(false);
});

const criar = {
  acao: "criar_entrada" as const,
  nome: "Feira",
  funil: "Vendas",
  etapa: "Propostas",
};
const destino = {
  funil: { id: lead.pipeline_id, nome: "Vendas", versao: "01" },
  etapa: { id: randomUUID(), nome: "Propostas", versao: "02" },
};
const trocar = { ...criar, acao: "redirecionar_entrada" as const, entrada: pausar.entrada };
const existente = { ...fonte, is_active: false, kind: "lead_capture" };
function captar() {
  ctx.catalogo.mockResolvedValue([{ id: criar.acao }, { id: trocar.acao }]);
  ctx.resolver.mockResolvedValue(destino);
  banco.fontes = [];
}
it("não aceita credenciais, URL, empresa, ativação ou identificador arbitrário na criação", () => {
  for (const extra of [
    { secret: "privado" },
    { path_token: "endereco" },
    { organization_id: c.org },
    { ativa: true },
    { id: fonte.id },
  ])
    expect(pedidosDeOperacao.safeParse({ acoes: [{ ...criar, ...extra }] }).success).toBe(false);
});
it("não grava a proposta, recusa nomes repetidos e exige a versão da etapa aprovada", async () => {
  captar();
  const planos = await proporOperacoes(c, [criar, criar], entradas, negocios);
  expect(() => incluirAjustesRevisados([], planos)).toThrow();
  const p = passoOperacaoRevisada.parse(planos[0]?.dados.passos[0]);
  expect(ctx.criar).not.toHaveBeenCalled();
  banco.fontes = [existente];
  await expect(gravarOperacao(c, p, ctx.antes)).rejects.toThrow(/existe/);
  banco.fontes = [];
  ctx.resolver.mockResolvedValue({ ...destino, etapa: { ...destino.etapa, versao: "03" } });
  await expect(gravarOperacao(c, p, ctx.antes)).rejects.toThrow("mudou");
  expect(ctx.antes).not.toHaveBeenCalled();
  expect(ctx.criar).not.toHaveBeenCalled();
});
it("cria com o id da revisão e só confere uma entrada pausada no destino aprovado com recibo", async () => {
  captar();
  const [plano] = await proporOperacoes(c, [criar], entradas, negocios);
  const p = passoOperacaoRevisada.parse(plano?.dados.passos[0]);
  await gravarOperacao(c, p, ctx.antes);
  expect(ctx.criar).toHaveBeenCalledWith(
    expect.objectContaining({ organizationId: c.org, requestId: p.operacao }),
    p.id,
    { name: criar.nome, default_pipeline_id: lead.pipeline_id, default_stage_id: destino.etapa.id },
  );
  const x = {
    ...existente,
    id: p.id,
    authorize_ai_on_capture: false,
    default_stage_id: destino.etapa.id,
  };
  banco.fontes = [{ ...x, is_active: true }];
  await expect(conferirOperacao(c, p)).rejects.toThrow(/ativa/);
  banco.fontes = [{ ...x, authorize_ai_on_capture: true }];
  await expect(conferirOperacao(c, p)).rejects.toThrow(/mudou/);
  expect(ctx.conferir).not.toHaveBeenCalled();
  banco.fontes = [x];
  await conferirOperacao(c, p);
  expect(ctx.conferir).toHaveBeenCalledWith(
    c,
    p.operacao,
    "webhook_source",
    "webhook.source_created",
    p.id,
  );
});
it("só redireciona uma entrada consultada, pausada e sem concorrência", async () => {
  captar();
  banco.fontes = [existente];
  await expect(proporOperacoes(c, [trocar], new Map(), negocios)).rejects.toThrow(/Consulte/);
  const [plano] = await proporOperacoes(c, [trocar], entradas, negocios);
  const p = passoOperacaoRevisada.parse(plano?.dados.passos[0]);
  for (const x of [
    { ...existente, is_active: true },
    { ...existente, kind: "outro" },
    { ...existente, updated_at: "v2" },
    { ...existente, authorize_ai_on_capture: false },
  ]) {
    banco.fontes = [x];
    await expect(gravarOperacao(c, p, ctx.antes)).rejects.toThrow();
  }
  expect(ctx.redirecionar).not.toHaveBeenCalled();
  expect(ctx.antes).not.toHaveBeenCalled();
  banco.fontes = [existente];
  await gravarOperacao(c, p, ctx.antes);
  expect(ctx.redirecionar).toHaveBeenCalledWith(
    expect.objectContaining({ organizationId: c.org }),
    {
      id: fonte.id,
      versao: fonte.updated_at,
      default_pipeline_id: lead.pipeline_id,
      default_stage_id: destino.etapa.id,
    },
  );
  banco.fontes = [{ ...existente, updated_at: "v2" }];
  await expect(conferirOperacao(c, p)).rejects.toThrow(/mudou/);
  banco.fontes = [{ ...existente, updated_at: "v2", default_stage_id: destino.etapa.id }];
  await conferirOperacao(c, p);
  expect(ctx.conferir).toHaveBeenCalledWith(
    c,
    p.operacao,
    "webhook_source",
    "webhook.source_updated",
    p.id,
  );
});
