// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { POST as conversar } from "@/app/api/v1/assistente-gerencial/conversa/route";
import { responderComIaDaEmpresa } from "../modelo";
import type { ContextoPlano } from "./preparar-plano";
import { consultaModulo, consultarModulo } from "./modulos-do-operador";
import type { ReferenciasExternas } from "./fonte-do-operador";
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 7).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("../modelo", () => ({ responderComIaDaEmpresa: vi.fn() }));
vi.mock("../limite", () => ({ limiteDeMensagens: async () => ({ allowed: true }) }));
vi.mock("../habilitado", () => ({ assistenteHabilitado: async () => true }));

vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<object>()),
  modulosLigados: async (_: unknown, id?: string) => (id ? ativos : instalados),
}));
vi.mock("@/lib/organizacao/capacidades", async (original) => ({
  ...(await original<object>()),
  capacidadesDaOrganizacao: async () => ativos,
  moduloDaEmpresaLigado: async () => ligado,
}));
vi.mock("@/lib/navigation/interface", async (original) => ({
  ...(await original<object>()),
  destinosDaInterface: () => telas.map((href) => ({ href })),
}));
vi.mock("@/lib/hotelaria/modulo", () => ({
  hotelariaLigada: async () => ligado && ativos.includes("hotelaria"),
}));
vi.mock("@/lib/hotelaria/adaptadores", () => ({
  adaptadorDe: () => (automatico ? { id: "teste", disponibilidade } : null),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: liberado }),
}));
vi.mock("@/lib/external-db/acesso", () => ({
  abrirAcesso: (_: unknown, o: string, id: string) => abrir(o, id),
}));

const org = randomUUID(),
  usuario = randomUUID(),
  contato = randomUUID(),
  hotel = randomUUID(),
  negocio = randomUUID(),
  contrato = randomUUID(),
  conexao = randomUUID();
const telas = [
  "/app/hotelaria",
  "/app/contacts",
  "/app/honorarios",
  "/app/kanban",
  "/app/settings/recursos",
  "/app/integracao-dados",
];
const instalados = ["hotelaria", "honorarios", "banco_externo"];
let ativos: string[], ligado: boolean, automatico: boolean, liberado: boolean;
const disponibilidade = vi.fn(async () => [{ tipo_de_quarto: "Duplo", disponiveis: 2 }]);
const dialeto = {
  listarTabelas: vi.fn(async () => [
    {
      schema: "loja",
      nome: "produtos",
      colunas: ["item", "saldo", "senha", "api_key", "telefone"].map((nome) => ({ nome })),
    },
  ]),
  colunasDaTabela: vi.fn(async () => new Set(["item", "saldo"])),
  lerTabela: vi.fn(async () => ({ linhas: [{ item: "Café", saldo: 7, senha: "nao-expor" }] })),
  executarReceita: vi.fn(async () => ({
    colunas: ["item", "token"],
    linhas: [{ item: "Café", token: "nao-expor" }],
  })),
};
const abrir = vi.fn(async (o: string, id: string) => ({
  ok: o === org && id === conexao,
  conexao: { versao: "v1", maxRows: 4, maxFilters: 1, maxResponseBytes: 2000 },
  dialeto,
}));
type Linha = Record<string, unknown>;
let banco: Record<string, Linha[]>;
function from(nome: string) {
  const tabela = banco[nome];
  if (!tabela) throw Error("Tabela inesperada: " + nome);
  let rows = tabela.slice(),
    unico = false;
  function ler() {
    if (unico && rows.length > 1) throw Error("Múltiplas linhas.");
    return { data: structuredClone(unico ? (rows[0] ?? null) : rows), error: null };
  }
  const q = {
    select: () => q,
    order: () => q,
    in: (k: string, ids: string[]) => {
      rows = rows.filter((x) => ids.includes(String(x[k])));
      return q;
    },
    eq: (k: string, v: unknown) => {
      rows = rows.filter((x) => x[k] === v);
      return q;
    },
    is: (k: string, v: unknown) => q.eq(k, v),
    ilike: (k: string, v: string) => q.eq(k, v),
    limit: (n: number) => {
      rows = rows.slice(0, n);
      return q;
    },
    match: (m: Linha) => {
      for (const [k, v] of Object.entries(m)) q.eq(k, v);
      return q;
    },
    maybeSingle: () => {
      unico = true;
      return q;
    },
    single: () => {
      unico = true;
      return ler();
    },
    throwOnError: ler,
    then: (ok: (x: ReturnType<typeof ler>) => unknown) => ok(ler()),
  };
  return q;
}
const db = { from } as unknown as ContextoPlano["db"];
const c = { db, org, usuario, requestId: randomUUID() };
const refs: ReferenciasExternas = new Map();
const ler = (p: unknown, visiveis = telas) =>
  consultarModulo(c, consultaModulo.parse(p), visiveis, refs);
const pessoa = {
  organization_id: org,
  id: contato,
  name: "Joana",
  is_personal: false,
  is_anonymized: false,
  is_merged_into: null,
};
const propriedade = {
  organization_id: org,
  id: hotel,
  nome: "Pousada Sol",
  ativa: true,
  adaptador: "teste",
  mapeamento: {},
  etapa_por_status: {},
};
const reserva = {
  organization_id: org,
  contact_id: contato,
  propriedade_id: hotel,
  status: "confirmada",
  chegada: "2099-06-10",
  saida: "2099-06-11",
  quarto: "12",
  tipo_de_quarto: "Duplo",
  adultos: 2,
  criancas: 0,
  valor_em_aberto_cents: -3000,
  currency: "BRL",
  observacoes: "nao-expor",
};
const caso = {
  organization_id: org,
  id: negocio,
  title: "Inventário",
  contact_id: contato,
  contacts: { name: "Joana" },
  "contacts.organization_id": org,
  "contacts.is_personal": false,
  "contacts.is_anonymized": false,
  "contacts.is_merged_into": null,
  "contacts.name": "Joana",
};
const fonte = {
  organization_id: org,
  id: conexao,
  label: "Estoque",
  enabled: true,
  updated_at: "v1",
  last_test_ok: false,
  last_tested_at: "2026-12-01",
  max_rows: 4,
  max_filters: 1,
  max_response_bytes: 2000,
  host: "nao-expor",
  last_test_error: "nao-expor",
};
beforeEach(() => {
  vi.clearAllMocks();
  refs.clear();
  ativos = instalados;
  ligado = automatico = liberado = true;
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org, role: "admin" },
    user: { id: usuario, idioma: "pt-BR" },
  } as never);
  vi.mocked(requireSupportWrite).mockResolvedValue(null);

  banco = {
    contacts: [
      pessoa,
      { ...pessoa, is_personal: true },
      { ...pessoa, organization_id: randomUUID() },
    ],
    hotelaria_propriedades: [propriedade],
    hotelaria_reservas: [
      reserva,
      { ...reserva, organization_id: randomUUID(), quarto: "nao-expor" },
    ],
    crm_leads: [caso, { ...caso, "contacts.is_personal": true }],
    honorarios_contratos: [
      {
        organization_id: org,
        lead_id: negocio,
        id: contrato,
        modelo: "misto",
        valor_fixo_cents: 45000,
        percentual_exito: 8,
        repasse_advogado_pct: null,
      },
    ],
    honorarios_parcelas: [
      {
        organization_id: org,
        contrato_id: contrato,
        numero: 1,
        vencimento: "2099-06-10",
        valor_cents: 22500,
        currency: "USD",
        status: "pendente",
      },
      { organization_id: randomUUID(), contrato_id: contrato, numero: 2 },
    ],
    external_db_connections_safe: [
      { ...fonte },
      { ...fonte, organization_id: randomUUID(), label: "nao-expor" },
    ],
    external_db_connections: [
      {
        ...fonte,
        db_type: "mysql",
        receitas: [
          {
            id: randomUUID(),
            receita: "woocommerce-produtos",
            rotulo: "Loja",
            descricao: "",
            ativa: true,
            fixos: { prefixo: "wp_" },
          },
        ],
      },
    ],
  };
});

const estadia = { acao: "reservas", hospede: "Joana" };
const quartos = {
  acao: "quartos",
  hotel: null,
  chegada: reserva.chegada,
  saida: reserva.saida,
  adultos: 2,
  criancas: 0,
};
const parcelas = { acao: "parcelas", negocio: "Inventário", pessoa: "Joana" };
it("separa instalação, empresa e acesso e confere novamente após o retorno", async () => {
  const p = { acao: "situacao", modulo: "hotelaria" };
  ativos = [];
  await expect(ler(p)).resolves.toMatchObject({ instalado: true, ligado: false, acessivel: false });
  await expect(ler(estadia)).rejects.toThrow(/indisponível/);
  ativos = instalados;
  ligado = false;
  await expect(ler(estadia)).rejects.toThrow();
  ligado = true;
  await expect(ler(p, ["/app/settings/recursos"])).resolves.toMatchObject({
    ligado: true,
    acessivel: false,
  });
  await expect(ler(p)).resolves.toMatchObject({ acessivel: true });
});
it("consulta apenas o hóspede comercial visível e preserva o crédito", async () => {
  const r = await ler(estadia);
  expect(r).toMatchObject({
    reservas: [{ hotel: "Pousada Sol", valor_em_aberto_cents: -3000, currency: "BRL" }],
  });
  expect(JSON.stringify(r)).not.toContain("nao-expor");
  banco.contacts!.push({ ...pessoa, id: randomUUID() });
  await expect(ler(estadia)).rejects.toThrow(/homônimos/);
});
it("recusa outra sessão, outra empresa e tela oculta", async () => {
  await expect(ler(estadia, ["/app/hotelaria"])).rejects.toThrow(/perfil/);
  await expect(
    consultarModulo({ ...c, usuario: randomUUID() }, consultaModulo.parse(quartos), telas, refs),
  ).rejects.toThrow(/permissão/);
  await expect(
    consultarModulo({ ...c, org: randomUUID() }, consultaModulo.parse(parcelas), telas, refs),
  ).rejects.toThrow(/permissão/);
});
it("consulta o hotel escolhido e nunca adivinha entre nomes iguais", async () => {
  banco.hotelaria_propriedades!.push({ ...propriedade, id: randomUUID(), nome: "Lua" });
  const r = await ler(quartos);
  expect(r).toMatchObject({
    motivo: "escolha_o_hotel",
    hoteis: [{ nome: "Pousada Sol" }, { nome: "Lua" }],
  });
  expect(JSON.stringify(r)).not.toContain(hotel);
  await expect(ler({ ...quartos, hotel: "Lua" })).resolves.toMatchObject({
    disponivel: true,
    ofertas: [{ disponiveis: 2 }],
  });
  banco.hotelaria_propriedades!.push({ ...propriedade, id: randomUUID() });
  await expect(ler({ ...quartos, hotel: "Pousada Sol" })).rejects.toThrow(/único hotel/);
  expect(disponibilidade).toHaveBeenCalledTimes(1);
});
it("distingue falta de vagas, erro de integração e sistema sem consulta", async () => {
  disponibilidade.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("indisponível"));
  await expect(ler(quartos)).resolves.toMatchObject({ disponivel: false, ofertas: [] });
  const r = await ler(quartos);
  expect(r).toMatchObject({ motivo: "consulta_falhou" });
  expect(r).not.toHaveProperty("disponivel");
  automatico = false;
  await expect(ler(quartos)).resolves.toMatchObject({ motivo: "sem_consulta_automatica" });
  await expect(ler({ ...quartos, saida: quartos.chegada })).rejects.toThrow(/saída/);
});
it("preserva moedas e separa contrato ausente de nenhuma parcela", async () => {
  const res = await ler({ ...parcelas, acao: "contrato" });
  expect(res).toMatchObject({
    contrato: { modelo: "misto", valor_fixo_cents: 45000, percentual_exito: 8 },
  });
  expect(JSON.stringify(res)).not.toContain(contrato);
  await expect(ler(parcelas)).resolves.toMatchObject({
    parcelas: [{ valor_cents: 22500, currency: "USD", status: "pendente" }],
  });
  expect(requireRole).toHaveBeenCalledWith(
    "manager",
    expect.objectContaining({ resource: "honorarios_parcelas" }),
  );
  banco.honorarios_parcelas = [];
  await expect(ler(parcelas)).resolves.toMatchObject({ parcelas: [] });
  banco.honorarios_contratos = [];
  await expect(ler(parcelas)).resolves.toMatchObject({ contrato: null });
  banco.crm_leads!.push(caso);
  await expect(ler(parcelas)).rejects.toThrow(/único negócio/);
});

type Ler = (p: unknown) => Promise<unknown>;
async function selecionar(executar: Ler, acao: "tabelas" | "receitas") {
  const lista = (await executar({ acao: "conexoes" })) as { conexoes: { referencia: string }[] };
  expect(lista.conexoes).toHaveLength(1);
  expect(JSON.stringify(lista)).not.toMatch(/nao-expor/);
  const catalogo = (await executar({ acao, referencia: lista.conexoes[0]!.referencia })) as Record<
    string,
    { referencia: string }[]
  >;
  expect(JSON.stringify(catalogo)).not.toMatch(/senha|api_key|telefone/);
  return catalogo[acao]![0]!.referencia;
}
const tabela = (referencia: string) => ({
  acao: "ler_tabela",
  referencia,
  colunas: ["item", "saldo"],
  filtros: [{ coluna: "item", operador: "eq", valor: "Café" }],
});
it("consulta só as colunas liberadas e audita sem valores", async () => {
  const p = tabela(await selecionar(ler, "tabelas"));
  const r = await ler(p);
  expect(r).toMatchObject({ linhas: [{ item: "Café", saldo: 7 }], campos_omitidos: true });
  expect(dialeto.lerTabela).toHaveBeenCalledWith(
    expect.objectContaining({ tabela: "produtos", schema: "loja", filtros: p.filtros, limite: 4 }),
    expect.any(Set),
    { limiteMax: 4 },
  );
  expect(JSON.stringify(r)).not.toContain("nao-expor");
  expect(audit).toHaveBeenCalledWith(
    expect.objectContaining({ organizationId: org, actorUserId: usuario, resourceId: conexao }),
  );
  expect(JSON.stringify(vi.mocked(audit).mock.calls)).not.toContain("Café");
});
it("revalida coluna, tela, habilitação, limite e referência em cada consulta", async () => {
  const p = tabela(await selecionar(ler, "tabelas"));
  await expect(ler({ ...p, colunas: ["senha"] })).rejects.toThrow();
  await expect(ler({ ...p, filtros: [...p.filtros, ...p.filtros] })).rejects.toThrow();
  await expect(ler(p, [])).rejects.toThrow();
  dialeto.colunasDaTabela.mockResolvedValueOnce(new Set(["item"]));
  await expect(ler(p)).rejects.toThrow();
  liberado = false;
  await expect(ler(p)).rejects.toThrow(/Limite/);
  liberado = true;
  await expect(consultarModulo(c, consultaModulo.parse(p), telas, new Map())).rejects.toThrow(
    /expirou/,
  );
  banco.external_db_connections_safe![0]!.updated_at = "v2";
  await expect(ler(p)).rejects.toThrow(/mudou/);
  expect(dialeto.lerTabela).not.toHaveBeenCalled();
});
it("não seleciona outra conexão se a escolhida sumiu e rejeita SQL ou identificadores livres", async () => {
  const p = tabela(await selecionar(ler, "tabelas"));
  banco.external_db_connections_safe![0]!.enabled = false;
  banco.external_db_connections_safe!.push({ ...fonte, id: randomUUID() });
  await expect(ler(p)).rejects.toThrow(/mudou/);
  for (const extra of [
    { sql: "select 1" },
    { id: conexao },
    { colunas: [] },
    { organization_id: org },
  ])
    expect(consultaModulo.safeParse({ ...p, ...extra }).success).toBe(false);
  expect(dialeto.lerTabela).not.toHaveBeenCalled();
});
it("executa a receita ativa com busca validada e recusa parâmetro estranho ou acesso revogado", async () => {
  const p = {
    acao: "usar_receita",
    referencia: await selecionar(ler, "receitas"),
    parametros: [{ campo: "termos", valor: ["café"] }],
    filtros: [],
  };
  await expect(ler({ ...p, parametros: [{ campo: "desconhecido", valor: 5 }] })).rejects.toThrow();
  const r = await ler(p);
  expect(r).toMatchObject({ linhas: [{ item: "Café" }] });
  expect(JSON.stringify(r)).not.toContain("nao-expor");
  vi.mocked(requireRole)
    .mockResolvedValueOnce({
      ok: true,
      org: { orgId: org, role: "manager" },
      user: { id: usuario },
    } as never)
    .mockResolvedValueOnce({ ok: false } as never);
  await expect(ler(p)).rejects.toThrow(/administrador/);
  expect(dialeto.executarReceita).toHaveBeenCalledTimes(1);
});
it("distingue configuração visível de permissão de leitura e instalação ausente", async () => {
  const p = { acao: "situacao", modulo: "honorarios" };
  vi.mocked(requireRole)
    .mockResolvedValueOnce({
      ok: true,
      org: { orgId: org, role: "manager" },
      user: { id: usuario },
    } as never)
    .mockResolvedValueOnce({ ok: false } as never);
  await expect(ler(p)).resolves.toMatchObject({ instalado: true, ligado: true, acessivel: false });
  ativos = [];
  const pos = instalados.indexOf("honorarios");
  const [removido] = instalados.splice(pos, 1);
  try {
    await expect(ler(p)).resolves.toMatchObject({
      instalado: false,
      ligado: false,
      acessivel: false,
    });
  } finally {
    instalados.splice(pos, 0, removido!);
  }
});
it("sinaliza consulta vazia, limite e falha da fonte separadamente", async () => {
  const p = tabela(await selecionar(ler, "tabelas"));
  dialeto.lerTabela.mockResolvedValueOnce({ linhas: [] });
  await expect(ler(p)).resolves.toMatchObject({ linhas: [], possivelmente_parcial: false });
  dialeto.lerTabela.mockResolvedValueOnce({
    linhas: Array.from({ length: 4 }, () => ({ item: "Café", saldo: 0, senha: "nao-expor" })),
  });
  await expect(ler(p)).resolves.toMatchObject({ possivelmente_parcial: true });
  abrir.mockResolvedValueOnce(await abrir(org, randomUUID()));
  await expect(ler(p)).rejects.toThrow(/administrador da empresa/);
});
const cenarios = [
  {
    texto: "A Joana ainda deve alguma coisa na pousada?",
    pedido: estadia,
    resposta: "A Joana tem R$ 30,00 de crédito na Pousada Sol.",
  },
  {
    texto: "O que falta pagar no Inventário da Joana?",
    pedido: parcelas,
    resposta: "A parcela 1 está pendente. O valor é US$ 225,00.",
  },
  {
    texto: "No Estoque, quantas unidades de Café aparecem?",
    pedido: null,
    resposta: "O Estoque mostra 7 unidades de Café.",
  },
];
async function janela(cenario: (typeof cenarios)[number], modo: string, corpo?: unknown) {
  const executar = (fn: Ler) =>
    cenario.pedido ? fn(cenario.pedido) : selecionar(fn, "tabelas").then((ref) => fn(tabela(ref)));
  const direto = await executar(ler);
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
    const r = await executar(async (p) =>
      tools!.consultar_modulo!.execute!(
        { pedido: consultaModulo.parse(p) },
        { toolCallId: randomUUID(), messages: [], context: {} },
      ),
    );
    expect(r).toEqual(direto);
    return { result: { text: cenario.resposta } } as never;
  });
  const r = await conversar(
    new Request("http://localhost/api/v1/assistente-gerencial/conversa", {
      method: "POST",
      body: JSON.stringify(
        corpo ?? {
          modo,
          organizacao_da_aba: org,
          usuario_da_aba: usuario,
          caminho: "/app/contacts",
          fuso_local: "America/Sao_Paulo",
          conversa_id: null,
          mensagens: [{ role: "user", content: cenario.texto }],
        },
      ),
    }),
  );
  expect(r.status).toBe(200);
  const { data } = await r.json();
  expect(data.plano).toBeFalsy();
  expect(JSON.stringify(data)).toContain(cenario.resposta);
  return data;
}
for (const cenario of cenarios)
  it.each(["orientar", "preparar"])(cenario.texto + " (%s)", async (modo) => {
    await janela(cenario, modo);
  });
