// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import type * as Preparacao from "./preparar-plano";
import { rastrearTarefa } from "./diagnostico-da-tarefa";
import {
  prepararCorrecao,
  atribuirVendedor,
  conferirVendedor,
  pedidoDeCorrecao,
} from "./correcao-da-tarefa";
import { resolverResponsavel } from "./operacao-entre-areas";
import {
  acesso,
  selecionar,
  conferirRegra,
  semDisparo,
  type ContextoPlano,
} from "./preparar-plano";
import { fail } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { reciboDaOperacao } from "./recibo-do-operador";
import { updateLeadHandler } from "@/app/api/v1/leads/_handler";
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 1).toString("base64") } }));
vi.mock("./preparar-plano", async (original) => ({
  ...(await original<typeof Preparacao>()),
  acesso: vi.fn(),
  selecionar: vi.fn(),
  conferirRegra: vi.fn(),
  semDisparo: vi.fn(),
}));
vi.mock("./recibo-do-operador", () => ({ reciboDaOperacao: vi.fn() }));
vi.mock("./operacao-entre-areas", () => ({ resolverResponsavel: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/app/api/v1/leads/_handler", () => ({ updateLeadHandler: vi.fn() }));
const org = randomUUID(),
  usuario = randomUUID(),
  regra = randomUUID(),
  negocio = randomUUID(),
  etapa = randomUUID(),
  funil = randomUUID(),
  vendedor = randomUUID(),
  id = randomUUID(),
  evento = randomUUID();
const alvo = { regra: "Ao visitar", contato: "Clara" };
const versao = "2026-01-01T00:00:00Z",
  em = "2026-01-02T00:00:00Z";
const omitida = {
  type: "create_task",
  status: "skipped",
  detail: { reason: "sem_dono", body: "privado" },
};
const run = { id: randomUUID(), event_id: evento, created_at: em, actions_result: [omitida] };
const entrada = {
  entity_id: negocio,
  created_at: em,
  consumed_by: ["automation-rules"],
  payload: { lead_id: negocio, to_stage_id: etapa, contact_id: id, secret: "privado" },
};
const ficha = {
  id: negocio,
  title: "Cozinha",
  status: "open",
  stage_id: etapa,
  updated_at: versao,
  owner_user_id: null,
  owner_agent_id: null,
};
const pedido = { ...alvo, acao: "atribuir" as const, responsavel: "Vera", dia: null, hora: null };
function consulta(data: unknown) {
  const q = {
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockReturnThis(),
    throwOnError: vi.fn(async (): Promise<{ data: unknown }> => ({ data })),
  };
  return q;
}
function ambiente() {
  const t = {
    automation_rule_runs: consulta([run]),
    event_log: consulta(entrada),
    crm_leads: consulta(ficha),
    crm_tasks: consulta([]),
  };
  const c: ContextoPlano = {
    org,
    usuario,
    requestId: randomUUID(),
    db: { from: (k: keyof typeof t) => t[k] } as unknown as ContextoPlano["db"],
  };
  return { c, t, ler: () => rastrearTarefa(c, alvo, "UTC") };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(acesso).mockResolvedValue({
    user: { id: usuario },
    org: { orgId: org, role: "manager" },
  } as never);
  vi.mocked(selecionar).mockResolvedValue([{ id, nome: "Clara", versao }]);
  vi.mocked(conferirRegra).mockResolvedValue({
    atual: true,
    passo: {
      tipo: "regra",
      id: regra,
      nome: alvo.regra,
      ativa: false,
      versao,
      entrada: null,
      saida: null,
      tarefa_da_etapa: {
        etapa: { id: etapa, name: "Visita" },
        funil: { id: funil, name: "Reformas" },
        titulo: "Telefonar",
        vence_em_dias: 1,
      },
    },
  });
  vi.mocked(resolverResponsavel).mockResolvedValue({ id: vendedor, nome: "Vera" });
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
});
it("liga o recibo ao evento, ao contato e ao negócio, sem expor o conteúdo bruto ao modelo", async () => {
  const { ler, t } = ambiente();
  const { leitura, caso } = await ler();
  expect(leitura.estado).toBe("tarefa_ignorada_por_falta_de_vendedor");
  expect(caso?.prova.negocio).toBe(negocio);
  for (const q of Object.values(t)) expect(q.eq).toHaveBeenCalledWith("organization_id", org);
  expect(t.automation_rule_runs.eq).toHaveBeenCalledWith("contact_id", id);
  expect(t.automation_rule_runs.eq).toHaveBeenCalledWith("rule_id", regra);
  expect(t.event_log.eq).toHaveBeenCalledWith("id", evento);
  expect(t.crm_leads.eq).toHaveBeenCalledWith("id", negocio);
  for (const s of ["privado", id, evento, negocio, usuario])
    expect(JSON.stringify(leitura)).not.toContain(s);
  expect(updateLeadHandler).not.toHaveBeenCalled();
});
it.each([
  ["evento ausente", null],
  ["outro funil", { ...entrada, payload: { ...entrada.payload, pipeline_id: randomUUID() } }],
  ["outra etapa", { ...entrada, payload: { ...entrada.payload, to_stage_id: randomUUID() } }],
  ["contato divergente", { ...entrada, payload: { ...entrada.payload, contact_id: randomUUID() } }],
  ["leitura pendente", { ...entrada, consumed_by: [] }],
  ["regra editada depois", { ...entrada, created_at: "2025-01-01T00:00:00Z" }],
])("não autoriza correção com %s", async (_, ev) => {
  const { t, c } = ambiente();
  t.event_log.throwOnError.mockResolvedValue({ data: ev });
  await expect(prepararCorrecao(c, pedido, "UTC")).rejects.toThrow();
  expect(updateLeadHandler).not.toHaveBeenCalled();
});
it("sem prova, em empate ou com falha técnica nunca inventa ausência de vendedor", async () => {
  const { t, ler } = ambiente();
  for (const data of [
    [],
    [run, run],
    [{ ...run, actions_result: [{ type: "create_task", status: "failed", error: "privado" }] }],
    [{ ...run, actions_result: [omitida, omitida] }],
  ]) {
    t.automation_rule_runs.throwOnError.mockResolvedValue({ data });
    const r = await ler();
    expect(r.caso).toBeUndefined();
    expect(JSON.stringify(r.leitura)).not.toContain("privado");
  }
});
it("recusa efeito extra, troca de dono, membro diferente ou suporte somente leitura", async () => {
  const { c, t } = ambiente();
  expect(pedidoDeCorrecao.safeParse({ ...pedido, organization_id: org }).success).toBe(false);
  const p = (await prepararCorrecao(c, pedido, "UTC")).dados.passos[0]!;
  if (p.tipo !== "corrigir_vendedor") throw Error();
  const antes = vi.fn();
  vi.mocked(requireSupportWrite).mockResolvedValueOnce(fail("forbidden", "Acesso de leitura", 403));
  await expect(atribuirVendedor(c, p, antes)).rejects.toThrow();
  vi.mocked(resolverResponsavel).mockResolvedValueOnce({ id: randomUUID(), nome: "Vera" });
  await expect(atribuirVendedor(c, p, antes)).rejects.toThrow();
  vi.mocked(semDisparo).mockRejectedValueOnce(new Error("outra regra"));
  await expect(atribuirVendedor(c, p, antes)).rejects.toThrow();
  for (const alteracao of [
    { owner_user_id: vendedor },
    { owner_agent_id: randomUUID() },
    { status: "won" },
    { stage_id: randomUUID() },
  ]) {
    t.crm_leads.throwOnError.mockResolvedValueOnce({ data: { ...ficha, ...alteracao } });
    await expect(atribuirVendedor(c, p, antes)).rejects.toThrow();
  }
  expect(antes).not.toHaveBeenCalled();
  expect(updateLeadHandler).not.toHaveBeenCalled();
});
it("usa a versão revisada no serviço nativo e exige o comprovante da mesma operação", async () => {
  const { c, t } = ambiente();
  const p = (await prepararCorrecao(c, pedido, "UTC")).dados.passos[0]!;
  if (p.tipo !== "corrigir_vendedor") throw Error();
  expect(updateLeadHandler).not.toHaveBeenCalled();
  await atribuirVendedor(c, p, vi.fn());
  expect(updateLeadHandler).toHaveBeenCalledWith(
    c.db,
    expect.objectContaining({ organization_id: org, requestId: p.operacao }),
    negocio,
    { owner_user_id: vendedor },
    { revisaoSemDono: { versao, contato: id, etapa, funil } },
  );
  t.crm_leads.throwOnError.mockResolvedValue({
    data: {
      updated_at: em,
      contato: { is_personal: false, is_anonymized: false, is_merged_into: null },
    },
  });
  vi.mocked(reciboDaOperacao).mockResolvedValue({ id: negocio, versao: em });
  await expect(conferirVendedor(c, p)).resolves.toEqual({ id: negocio, versao: em });
  expect(reciboDaOperacao).toHaveBeenCalledWith(c, p.operacao, "crm_lead", "lead.updated", negocio);
  expect(t.crm_leads.eq).toHaveBeenCalledWith("owner_user_id", vendedor);
});
it("só repõe para o vendedor atual, com novo prazo e sem tarefa posterior", async () => {
  const { c, t } = ambiente(),
    q = { ...pedido, acao: "repor" as const, dia: "2099-11-12", hora: "10:00" };
  await expect(prepararCorrecao(c, q, "UTC")).rejects.toThrow();
  t.crm_leads.throwOnError.mockResolvedValue({ data: { ...ficha, owner_user_id: vendedor } });
  await expect(prepararCorrecao(c, pedido, "UTC")).rejects.toThrow();
  const p = await prepararCorrecao(c, q, "UTC");
  expect(p.dados.passos).toMatchObject([
    { tipo: "tarefa", reposicao: { negocio }, responsavel: { id: vendedor } },
  ]);
  t.crm_tasks.throwOnError.mockResolvedValue({ data: [{ id: randomUUID() }] });
  await expect(prepararCorrecao(c, q, "UTC")).rejects.toThrow();
});
it("só confirma a nova execução quando relê a tarefa vinculada ao negócio e à pessoa", async () => {
  const { t, ler } = ambiente(),
    task = randomUUID();
  t.automation_rule_runs.throwOnError.mockResolvedValue({
    data: [
      {
        ...run,
        actions_result: [
          {
            type: "create_task",
            status: "success",
            detail: { task_id: task, assigned_to: vendedor },
          },
        ],
      },
    ],
  });
  t.crm_leads.throwOnError.mockResolvedValue({ data: { ...ficha, owner_user_id: vendedor } });
  t.crm_tasks.throwOnError
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: { id: task, status: "pending", due_date: em } });
  expect((await ler()).leitura.estado).toMatch(/sem_tarefa/);
  expect((await ler()).leitura).toMatchObject({
    estado: "tarefa_conferida_no_negocio",
    atribuida_ao_vendedor_atual: true,
  });
  for (const [campo, valor] of [
    ["lead_id", negocio],
    ["assigned_to", vendedor],
    ["contact_id", id],
    ["id", task],
  ])
    expect(t.crm_tasks.eq).toHaveBeenCalledWith(campo, valor);
});

it("prepara uma reprodução sem dados pessoais quando o motor registra falha técnica", async () => {
  const { t, ler } = ambiente();
  t.automation_rule_runs.throwOnError.mockResolvedValue({
    data: [
      { ...run, actions_result: [{ type: "create_task", status: "failed", error: "privado" }] },
    ],
  });
  const { leitura, caso } = await ler();
  expect(caso).toBeUndefined();
  if (!("relato" in leitura) || !leitura.relato) throw Error("Faltou o relato");
  expect(leitura.relato.reproducao).toContain("teste");
  expect(leitura.relato.observado).toContain("falha");
  for (const dado of ["privado", alvo.contato, alvo.regra, ficha.title, id, usuario])
    expect(JSON.stringify(leitura.relato)).not.toContain(dado);
  expect(updateLeadHandler).not.toHaveBeenCalled();
});

it("confere a tarefa de uma entrada mesmo se o evento foi retomado, sem oferecer reposição", async () => {
  const { ler, t } = ambiente();
  vi.mocked(conferirRegra).mockResolvedValue({
    atual: true,
    passo: {
      tipo: "regra",
      id: regra,
      nome: alvo.regra,
      ativa: false,
      versao,
      entrada: null,
      saida: null,
      tarefa_da_entrada: {
        entrada: { id: randomUUID(), nome: "Loja", ativa: true },
        funil: { id: funil, name: "Reformas" },
        titulo: "Telefonar",
        vence_em_dias: 1,
        etiqueta: null,
        responsavel: { id: vendedor, nome: "Vera" },
      },
    },
  });
  const recibo = {
    type: "create_task",
    status: "success",
    detail: { task_id: randomUUID(), assigned_to: vendedor, recuperada: true },
  };
  t.automation_rule_runs.throwOnError.mockResolvedValueOnce({
    data: [{ ...run, actions_result: [recibo] }],
  });
  t.event_log.throwOnError.mockResolvedValue({
    data: { ...entrada, payload: { lead_id: negocio } },
  });
  t.crm_tasks.throwOnError.mockResolvedValueOnce({ data: { status: "pending", due_date: null } });
  const r = await ler();
  expect(r.leitura).toMatchObject({
    estado: "tarefa_conferida_no_negocio",
    situacao: "pending",
    atribuida_a_pessoa_configurada_agora: true,
  });
  expect(t.event_log.eq).toHaveBeenCalledWith("event_type", "lead.created");
  expect(t.crm_tasks.eq).toHaveBeenCalledWith("id", recibo.detail.task_id);
  expect(t.crm_tasks.eq).toHaveBeenCalledWith("contact_id", id);
  expect(t.crm_tasks.eq).toHaveBeenCalledWith("lead_id", negocio);
  expect((await ler()).caso).toBeUndefined();
});
