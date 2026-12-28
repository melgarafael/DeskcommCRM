import { expect, it, vi } from "vitest";
import { atribuicaoDasTarefas, conferirTarefasDaEtapa } from "./tarefas-da-etapa";

const id = "f10b2e69-1583-463b-8602-6ecffc8fbf1c";
const dono = "15c3813a-4171-458e-aa40-39fd50e72397";
it("informa a atribuição configurada sem expor a pessoa da regra", () => {
  expect(
    atribuicaoDasTarefas([
      { type: "add_tag" },
      ...["dono_do_lead", "dono_da_carteira", { usuario_id: dono }].map((atribuir_a) => ({
        type: "create_task",
        config: { atribuir_a },
      })),
    ]),
  ).toEqual([
    { ordem: 2, responsavel: "dono_do_lead" },
    { ordem: 3, responsavel: "dono_da_carteira" },
    { ordem: 4, responsavel: "pessoa_definida" },
  ]);
});
const recibo = {
  type: "create_task",
  status: "success",
  detail: { task_id: id, assigned_to: dono },
};
function tabela(data: unknown) {
  return {
    data,
    error: null as unknown,
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockReturnThis(),
  };
}
function cenario() {
  const tabelas = {
    event_log: tabela({ entity_id: "negocio" }),
    crm_leads: tabela({ id: "negocio", owner_user_id: dono }),
    crm_tasks: tabela([{ id, assigned_to: dono, status: "pending" }]),
  };
  const from = vi.fn((nome: keyof typeof tabelas) => tabelas[nome]);
  const ler = (resultados: unknown[] = [recibo]) =>
    conferirTarefasDaEtapa({ from } as never, "org", "evento", "contato", resultados);
  return { ...tabelas, from, ler };
}
it("liga evento, negócio e tarefa pelo recibo, sem devolver identificadores pessoais", async () => {
  const c = cenario();
  expect(await c.ler()).toEqual({
    origem: "mudanca_de_etapa_do_negocio",
    tarefas: [
      {
        ordem: 1,
        estado: "tarefa_conferida",
        situacao: "pending",
        mesmo_responsavel_do_recibo: true,
        atribuida_ao_dono_atual_do_negocio: true,
      },
    ],
  });
  for (const t of [c.event_log, c.crm_leads, c.crm_tasks])
    expect(t.eq).toHaveBeenCalledWith("organization_id", "org");
  expect(c.event_log.eq).toHaveBeenCalledWith("id", "evento");
  expect(c.event_log.eq).toHaveBeenCalledWith("event_type", "lead.stage_changed");
  expect(c.crm_leads.eq).toHaveBeenCalledWith("id", "negocio");
  expect(c.crm_tasks.in).toHaveBeenCalledWith("id", [id]);
  expect(c.crm_tasks.eq).toHaveBeenCalledWith("lead_id", "negocio");
  for (const t of [c.crm_tasks, c.crm_leads])
    expect(t.eq).toHaveBeenCalledWith("contact_id", "contato");
});
it("distingue o anexo a uma pendência de uma nova tarefa", async () => {
  const c = cenario();
  expect(await c.ler([{ ...recibo, detail: { ...recibo.detail, anexada: true } }])).toMatchObject({
    tarefas: [{ estado: "tarefa_conferida", anexada_a_pendente: true }],
  });
});
it("distingue responsável atual do registrado na criação", async () => {
  const c = cenario();
  c.crm_leads.data = { id: "negocio", owner_user_id: null };
  expect(await c.ler()).toMatchObject({
    tarefas: [{ mesmo_responsavel_do_recibo: true, atribuida_ao_dono_atual_do_negocio: false }],
  });
});
it("não procura tarefas por título se a ação pulou ou perdeu o identificador", async () => {
  const c = cenario();
  expect(
    await c.ler([
      { ...recibo, status: "skipped" },
      { ...recibo, detail: { task_id: "invalido" } },
    ]),
  ).toMatchObject({ estado: "sem_recibo_de_criacao_verificavel" });
  expect(c.crm_tasks.select).not.toHaveBeenCalled();
});
it("distingue ausência de vínculo, tarefa invisível e erro de consulta", async () => {
  const c = cenario();
  c.crm_tasks.data = [];
  expect(await c.ler()).toMatchObject({
    tarefas: [{ estado: "tarefa_do_recibo_sem_vinculo_visivel" }],
  });
  c.crm_tasks.error = { message: "privado" };
  expect(await c.ler()).toMatchObject({ estado: "consulta_indisponivel" });
  c.crm_leads.data = null;
  expect(await c.ler()).toEqual({ estado: "negocio_do_evento_sem_vinculo_visivel" });
  c.event_log.data = null;
  expect(await c.ler()).toEqual({ estado: "sem_evento_visivel_de_mudanca_de_etapa" });
});

it("confere uma tarefa de captação pelo evento de criação, sem pressupor mudança de etapa", async () => {
  const c = cenario();
  const resultado = await conferirTarefasDaEtapa(
    { from: c.from } as never,
    "org",
    "evento",
    "contato",
    [recibo],
    "lead.created",
  );
  expect(resultado).toMatchObject({
    origem: "criacao_do_negocio",
    tarefas: [{ estado: "tarefa_conferida", mesmo_responsavel_do_recibo: true }],
  });
  expect(c.event_log.eq).toHaveBeenCalledWith("event_type", "lead.created");
  expect(c.crm_tasks.eq).toHaveBeenCalledWith("lead_id", "negocio");
  expect(c.crm_tasks.eq).toHaveBeenCalledWith("contact_id", "contato");
});
