// @vitest-environment node
import { POST as conversar } from "@/app/api/v1/assistente-gerencial/conversa/route";
import { responderComIaDaEmpresa } from "../modelo";

import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { carregaRadarDeRisco } from "@/lib/leads/radar-de-risco";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";
import { consultarGestao } from "./gestao-da-empresa";
import { leituraDeGestao } from "./gestao-da-empresa-schema";
import type { ContextoPlano } from "./preparar-plano";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/users/nome-do-atendente", () => ({ nomesDosAtendentesCom: vi.fn() }));
vi.mock("@/lib/leads/radar-de-risco", () => ({ carregaRadarDeRisco: vi.fn() }));

const sessao = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: sessao }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("../modelo", () => ({ responderComIaDaEmpresa: vi.fn() }));
vi.mock("../limite", () => ({ limiteDeMensagens: async () => ({ allowed: true }) }));
vi.mock("../habilitado", () => ({ assistenteHabilitado: async () => true }));
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  modulosLigados: async () => [],
}));
vi.mock("@/lib/organizacao/capacidades", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  capacidadesDaOrganizacao: async () => [],
}));
vi.mock("@/lib/navigation/interface", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  destinosDaInterface: () => telas.map((href) => ({ href })),
}));

const org = randomUUID(),
  usuario = randomUUID(),
  funil = randomUUID(),
  etapa = randomUUID(),
  contato = randomUUID();
const telas = ["/app/kanban", "/app/radar", "/app/team", "/app/lgpd/requests", "/app/contacts"];
type Linha = Record<string, unknown>;
let tamanhoDePagina = 2;
let banco: Record<string, Linha[]>;
const daEmpresa = (l: Linha) => ({ organization_id: org, ...l });
const from = vi.fn((t: string) => {
  let rows = banco[t]!.slice(),
    inicio = 0,
    fim = Infinity,
    unica = false;
  const executar = () => ({
    data: unica ? rows[0] : rows.slice(inicio, fim),
    count: rows.length,
    error: null,
  });
  const q = {
    select: () => q,
    order: () => q,
    eq: (k: string, v: unknown) => {
      rows = rows.filter((r) => r[k] === v);
      return q;
    },
    is: (k: string, v: unknown) => q.eq(k, v),
    ilike: (k: string, v: string) => q.eq(k, v),
    not: (k: string, op: string, v: string) => {
      expect(op).toBe("in");
      rows = rows.filter((r) => !v.slice(1, -1).split(",").includes(String(r[k])));
      return q;
    },
    limit: (n: number) => {
      fim = n;
      return q;
    },
    // O servidor pode entregar menos linhas que o intervalo solicitado.
    range: (i: number, f: number) => {
      inicio = i;
      fim = Math.min(i + tamanhoDePagina, f + 1);
      return q;
    },
    maybeSingle: () => {
      unica = true;
      return q;
    },
    throwOnError: () => q,
    then: (cb: (r: ReturnType<typeof executar>) => unknown) => Promise.resolve(executar()).then(cb),
  };
  return q;
});
const db = { from } as unknown as ContextoPlano["db"];
const c = { org, usuario, requestId: randomUUID(), db };
const consultar = (p: unknown, visiveis = telas) =>
  consultarGestao(c, leituraDeGestao.parse(p), visiveis);
const contar = {
  area: "contagem_de_negocios",
  funil: "Vendas",
  etapa: null,
  por_etapa: true,
  situacao: null,
};
const projecao = { area: "previsao", funil: "Vendas", mes: "2099-04" };
const risco = { area: "risco", horas_minimas: 48 };
const equipe = { area: "equipe", nome: null };
const privacidade = { area: "privacidade", pessoa: null };
const autorizado = {
  ok: true,
  org: { orgId: org, role: "admin" },
  user: { id: usuario, idioma: "pt-BR" },
};
beforeEach(() => {
  vi.resetAllMocks();
  sessao.mockResolvedValue({ id: usuario, support: null });
  tamanhoDePagina = 2;
  vi.mocked(requireRole).mockResolvedValue(autorizado as never);
  const negocio = daEmpresa({
    pipeline_id: funil,
    stage_id: etapa,
    contato_pessoal: false,
    status: "open",
    value_cents: 10000,
    recurring_value_cents: 2000,
    currency: "BRL",
    expected_close_date: "2099-04-01",
  });
  const pedido = daEmpresa({
    request_type: "redact",
    contact_id: contato,
    status: "received",
    received_at: "2020-01-01T12:00:00Z",
    due_at: "2020-01-05T12:00:00Z",
    emergency: false,
  });
  banco = {
    organizations: [{ id: org, timezone: "America/Sao_Paulo" }],
    crm_pipelines: [daEmpresa({ id: funil, name: "Vendas", is_archived: false, settings: {} })],
    crm_stages: [
      daEmpresa({
        id: etapa,
        pipeline_id: funil,
        name: "Orçamento",
        is_archived: false,
        is_won: false,
        is_lost: false,
        win_probability: 50,
      }),
    ],
    crm_leads: [
      negocio,
      { ...negocio, status: "won" },
      { ...negocio, organization_id: randomUUID() },
    ],
    user_organizations: [
      daEmpresa({ user_id: usuario, role: "manager", accepted_at: "2026-01-01", revoked_at: null }),
      daEmpresa({ user_id: "pendente", role: "agent", accepted_at: null, revoked_at: null }),
      daEmpresa({ user_id: "revogado", role: "admin", revoked_at: "2025-01-07" }),
    ],
    contacts: [
      daEmpresa({
        id: contato,
        name: "Lia",
        is_personal: false,
        is_anonymized: false,
        is_merged_into: null,
      }),
    ],
    lgpd_requests: [
      pedido,
      { ...pedido, organization_id: randomUUID() },
      { ...pedido, contact_id: randomUUID(), request_type: "data_request", due_at: null },
      ...["completed", "failed", "refused"].map((status) => ({ ...pedido, status })),
    ],
  };
  vi.mocked(nomesDosAtendentesCom).mockResolvedValue(
    new Map([
      [usuario, "Lia"],
      ["pendente", "Leo"],
    ]),
  );
});

it("usa o contador do CRM, inclui etapas vazias e exclui negócios pessoais e de outra empresa", async () => {
  banco.crm_leads!.push({ ...banco.crm_leads![0], contato_pessoal: true });
  banco.crm_stages!.push({ ...banco.crm_stages![0], id: randomUUID(), name: "Visita" });
  const dados = await consultar(contar);
  expect(dados).toMatchObject({
    total_de_negocios: 2,
    por_situacao: { open: 1, won: 1, lost: 0 },
    por_etapa: [
      { etapa: "Orçamento", total: 2 },
      { etapa: "Visita", total: 0 },
    ],
  });
  expect(JSON.stringify(dados)).not.toContain(etapa);
  await expect(
    consultar({ ...contar, por_etapa: false, etapa: "Orçamento", situacao: "open" }),
  ).resolves.toMatchObject({ total_de_negocios: 1 });
});
it("não alarga o escopo se faltou funil ou há homônimos", async () => {
  await expect(consultar({ ...contar, funil: null })).rejects.toThrow(/funil/);
  banco.crm_pipelines!.push({ ...banco.crm_pipelines![0], id: randomUUID() });
  await expect(consultar(projecao)).rejects.toThrow(/funil/);
  expect(from).not.toHaveBeenCalledWith("crm_leads");
});
it("calcula pela previsão nativa, sem misturar mês, moeda, mensalidade, ganho ou vencido", async () => {
  const n = banco.crm_leads![0];
  banco.crm_leads!.push(
    { ...n, currency: "USD" },
    { ...n, expected_close_date: null },
    { ...n, expected_close_date: "2000-01-01" },
    { ...n, stage_id: null },
  );
  const dados = await consultar(projecao);
  expect(dados).toMatchObject({
    parcial: false,
    fechamento_previsto: [
      {
        moeda: "BRL",
        negocios: 1,
        unico: { bruto_cents: 10000, ponderado_cents: 5000 },
        recorrente_mensal: { ponderado_cents: 1000 },
      },
      { moeda: "USD", negocios: 1 },
    ],
    funil_inteiro: {
      totais_com_probabilidade: [
        { moeda: "BRL", negocios: 3 },
        { moeda: "USD", negocios: 1 },
      ],
      sem_data_ja_incluidos: [{ negocios: 1 }],
      vencidos_ja_incluidos: [{ negocios: 1 }],
      fora_da_previsao_sem_probabilidade: [{ negocios: 1 }],
    },
  });
  expect(JSON.stringify(dados)).not.toContain(funil);
});
it("separa limites de exibição e de leitura", async () => {
  for (let ano = 2100; ano < 2125; ano++)
    banco.crm_leads!.push({ ...banco.crm_leads![0], expected_close_date: ano + "-04-01" });
  await expect(consultar({ ...projecao, mes: null })).resolves.toMatchObject({
    linhas_mensais_omitidas: 0,
    parcial: true,
  });
  tamanhoDePagina = 10;
  await expect(consultar({ ...projecao, mes: null })).resolves.toMatchObject({
    linhas_mensais_omitidas: 2,
    parcial: false,
  });
});
it("usa totais antes do corte do Radar, sem transportar pessoas ou propostas", async () => {
  vi.mocked(carregaRadarDeRisco).mockResolvedValue({
    total: 45,
    counts: { critico: 5, em_risco: 30, em_voo: 10 },
    items: [{ title: "Privado" }],
    total_sem_proximo_passo: 7,
    propostas_vencidas_sem_retomada: [{ id: "Privado" }],
    propostas_esperando_revisao: [],
  } as never);
  const dados = await consultar(risco);
  expect(carregaRadarDeRisco).toHaveBeenCalledWith(db, {
    organizationId: org,
    humanRole: "admin",
    minHours: 48,
    limit: 1,
  });
  expect(dados).toMatchObject({
    negocios_no_radar: 45,
    por_risco: { em_voo: 10 },
    demandas_sem_proximo_passo: 7,
    propostas_vencidas_sem_retomada: 1,
  });
  expect(JSON.stringify(dados)).not.toContain("Privado");
});
it("separa convite de vínculo aceito e só busca nomes de membros não revogados", async () => {
  const dados = await consultar(equipe);
  expect(nomesDosAtendentesCom).toHaveBeenCalledWith({}, org, [usuario, "pendente"]);
  expect(dados).toMatchObject({
    por_papel: { manager: { aceitos: 1 }, agent: { pendentes: 1 } },
    pessoas: [{ nome: "Lia" }, { nome: "Leo", convite_pendente: true }],
  });
  expect(JSON.stringify(dados)).not.toContain(usuario);
  await expect(consultar({ ...equipe, nome: "leo" })).resolves.toMatchObject({
    pessoas: [{ nome: "Leo" }],
  });
});
it("mantém exclusão em aberto visível mesmo depois da primeira página e usa os encerramentos da tela", async () => {
  const p = { ...banco.lgpd_requests![0], request_type: "data_request" };
  banco.lgpd_requests!.unshift(p, p);
  const dados = await consultar({ ...privacidade, pessoa: "Lia" });
  expect(requireRole).toHaveBeenCalledWith("admin", {
    resource: "lgpd_requests",
    requestId: c.requestId,
  });
  expect(dados).toMatchObject({
    abertos: 3,
    por_tipo: { redact: 1, data_request: 2 },
    prazos: { overdue: 3 },
    atencao: expect.stringContaining("Exclusão"),
  });
  expect(JSON.stringify(dados)).not.toContain(contato);
  await expect(consultar(privacidade)).resolves.toMatchObject({
    abertos: 4,
    prazos: { sem_prazo: 1 },
  });
});
it("não troca uma ficha pessoal por consulta da empresa", async () => {
  banco.contacts![0]!.is_personal = true;
  await expect(consultar({ ...privacidade, pessoa: "Lia" })).rejects.toThrow(/contato/);
  expect(from).not.toHaveBeenCalledWith("lgpd_requests");
});
it.each([contar, projecao, risco, equipe, privacidade])(
  "recusa tela oculta, papel insuficiente, troca de empresa e de pessoa em $area",
  async (p) => {
    await expect(consultar(p, [])).rejects.toThrow(/permissão/);
    for (const a of [
      { ok: false },
      { ...autorizado, org: { orgId: randomUUID() } },
      { ...autorizado, user: { id: randomUUID() } },
    ]) {
      vi.mocked(requireRole).mockResolvedValueOnce(a as never);
      await expect(consultar(p)).rejects.toThrow(/permissão/);
    }
    expect(from).not.toHaveBeenCalled();
    expect(carregaRadarDeRisco).not.toHaveBeenCalled();
  },
);
it("recusa mês, janela e empresa forjados", () => {
  for (const p of [
    { ...projecao, mes: "2027-13" },
    { ...risco, horas_minimas: -1 },
    { ...privacidade, organization_id: org },
  ])
    expect(leituraDeGestao.safeParse(p).success).toBe(false);
});

function perguntar(modo: string) {
  return conversar(
    new Request("http://localhost/api/v1/assistente-gerencial/conversa", {
      method: "POST",
      body: JSON.stringify({
        modo,
        organizacao_da_aba: org,
        usuario_da_aba: usuario,
        caminho: "/app/kanban",
        conversa_id: null,
        mensagens: [
          {
            role: "user",
            content:
              "Quantos negócios temos e quanto podemos fechar em abril de 2099 no funil Vendas?",
          },
        ],
      }),
    }),
  );
}
it.each(["orientar", "preparar"])(
  "combina as consultas em %s sem propor gravação ou repetir o link",
  async (modo) => {
    vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
      const ler = tools!.consultar_gestao_da_empresa!.execute!;
      const op = { messages: [], context: {}, toolCallId: "contar" };
      expect(await ler({ pedido: contar }, op)).toMatchObject({ total_de_negocios: 2 });
      expect(await ler({ pedido: projecao }, { ...op, toolCallId: "prever" })).toMatchObject({
        fechamento_previsto: [{ negocios: 1 }],
      });
      return { result: { text: "Dois negócios, um aberto." } } as never;
    });
    const resposta = await perguntar(modo);
    expect(resposta.status).toBe(200);
    const { data } = await resposta.json();
    expect(data.plano).toBeUndefined();
    expect(data.referencias).toEqual([{ nome: "Abrir funil", href: "/app/kanban" }]);
  },
);
it("recusa acompanhamento de leitura e sessão indisponível antes do modelo", async () => {
  sessao.mockResolvedValueOnce({
    id: usuario,
    support: { status: "active", access_mode: "support_readonly" },
  });
  expect((await perguntar("preparar")).status).toBe(403);
  sessao.mockRejectedValueOnce(new Error("Sessão indisponível"));
  expect((await perguntar("orientar")).status).toBe(503);
  expect(responderComIaDaEmpresa).not.toHaveBeenCalled();
  expect(from).not.toHaveBeenCalled();
});
