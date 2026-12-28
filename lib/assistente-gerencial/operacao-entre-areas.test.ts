// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, describe, it, vi, expect } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { proporPlano, type ContextoPlano, parede } from "./preparar-plano";
import { pedidoDePlano, type PedidoDePlano } from "./plano";
import {
  conferirDaEquipe,
  executarDaEquipe,
  ordenarOperacoes,
  prepararDaEquipe,
  resolverResponsavel,
  revisarDaEquipe,
} from "./operacao-entre-areas";
import { conversaDoContato, membrosDaEquipe, setoresAtivos } from "./fila-do-operador";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { assistenteHabilitado } from "./habilitado";
import { avancar, revisarPendentes } from "./executar-plano";
import { PATCH } from "@/app/api/v1/automation-rules/[id]/route";
import { POST as anotar } from "@/app/api/v1/conversations/[id]/notes/route";
import { POST as criar } from "@/app/api/v1/tasks/route";
import { montarRegra } from "./desenho-da-implantacao";
import { recusaDeConfiguracao, donoDoPedido } from "@/lib/tarefas/criar-tarefa";
import { definirSetorDaConversa } from "@/lib/atendimento/setor-da-conversa";
import { reciboDaOperacao } from "./recibo-do-operador";
import { evaluateConditions } from "@/lib/automation/conditions";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 1).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/atendimento/setor-da-conversa", () => ({ definirSetorDaConversa: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("./recibo-do-operador", () => ({ reciboDaOperacao: vi.fn() }));
vi.mock("./habilitado", () => ({ assistenteHabilitado: vi.fn() }));
vi.mock("./fila-do-operador", () => ({
  conversaDoContato: vi.fn(),
  membrosDaEquipe: vi.fn(),
  setoresAtivos: vi.fn(),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/app/api/v1/automation-rules/[id]/route", () => ({ PATCH: vi.fn() }));
vi.mock("@/app/api/v1/leads/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/conversations/[id]/notes/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/tasks/route", () => ({ POST: vi.fn() }));

const org = randomUUID(),
  usuario = randomUUID(),
  requestId = randomUUID(),
  url = "http://localhost",
  versao = "2026-12-01T10:00:00Z";
const contato = { id: randomUUID(), nome: "Dora", versao },
  f = { id: randomUUID(), name: "Móveis" },
  e = { id: randomUUID(), name: "Visita" };
const conv = {
  id: randomUUID(),
  status: "open",
  updated_at: versao,
  contact_id: contato.id,
  sector_id: null,
  assigned_to_user_id: null,
};
const setor = { id: randomUUID(), name: "Instalação" },
  destino = { user_id: randomUUID(), full_name: "Rita Lima" };
const publico = { por: "nomes" as const, nomes: [contato.nome] };
const tarefa = {
  tipo: "tarefa" as const,
  titulo: "Ligar",
  dia: "2099-03-12",
  hora: "10:00",
  responsavel: destino.full_name,
};
const nota = { tipo: "nota_interna" as const, texto: "Quer a equipe da manhã" };
const reserva = {
  tipo: "reservar" as const,
  agendamento: "Visita",
  dia: "2099-03-12",
  hora: "11:00",
  responsavel: null,
};
const encaminhar = { tipo: "setor_da_conversa" as const, setor: setor.name };
const negocio = { tipo: "negocio" as const, funil: f.name, etapa: e.name, titulo: "Casa" };
const registro = montarRegra(
  {
    recurso: "automacao",
    nome: "Ligar para cliente",
    evento: "lead.stage_changed",
    recorte: { funil: f.name, etapa: e.name },
    etiqueta: null,
    efeito: { acao: "tarefa", titulo: "Ligar", vence_em_dias: 1 },
  },
  null,
  { funil: { id: f.id, nome: f.name }, etapa: { id: e.id, nome: e.name } },
);
const regra = { ...registro, id: randomUUID(), updated_at: versao, is_active: false };
function consulta(data: unknown, count = 0) {
  return {
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    not: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    ilike: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockReturnThis(),
    gt: vi.fn().mockReturnThis(),
    throwOnError: vi.fn(async (): Promise<{ data: unknown; count?: number }> => ({ data, count })),
  };
}
function ambiente() {
  const tabelas = {
    contacts: consulta([{ id: contato.id, name: contato.nome, updated_at: versao }]),
    crm_leads: consulta([]),
    automation_rules: consulta([regra]),
    crm_pipelines: consulta(f),
    crm_stages: consulta(e),
    event_log: consulta([], 0),
    conversation_notes: consulta(null),
    idempotency_keys: consulta(null),
    crm_tasks: consulta([]),
  };
  const db = { from: (t: keyof typeof tabelas) => tabelas[t] } as unknown as ContextoPlano["db"];
  vi.mocked(createClient).mockResolvedValue(db);
  return { c: { org, usuario, requestId, db }, tabelas };
}
const propor = (passos: PedidoDePlano["passos"], unica = false) =>
  proporPlano(org, usuario, requestId, "/app/tasks", "America/Sao_Paulo", {
    publico: unica ? null : publico,
    passos,
  });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: usuario },
    org: { orgId: org },
  } as never);
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(assistenteHabilitado).mockResolvedValue(true);
  vi.mocked(conversaDoContato).mockResolvedValue(conv as never);
  vi.mocked(setoresAtivos).mockResolvedValue([setor]);
  vi.mocked(membrosDaEquipe).mockResolvedValue([destino]);
});
describe("operações vinculadas", () => {
  it("aceita ordens diferentes sem perder os vínculos ou mover o atendimento antes da nota", () => {
    for (const lista of [
      [encaminhar, reserva, tarefa, nota, negocio],
      [negocio, tarefa, nota, reserva, encaminhar],
    ]) {
      const passos = ordenarOperacoes(lista, 1);
      expect(passos.indexOf(negocio)).toBeLessThan(passos.indexOf(tarefa));
      expect(passos.at(-1)).toBe(encaminhar);
      expect(passos).toHaveLength(5);
    }
    expect(() => ordenarOperacoes([reserva], 2)).toThrow(/contato/);
    expect(() => ordenarOperacoes([nota, nota], 1)).toThrow(/repetidos/);
    expect(() => ordenarOperacoes([tarefa, negocio, negocio], 1)).toThrow(/funil/);
    expect(() => parede("2099-03-08", "02:30", "America/New_York")).toThrow();
  });
  it("recusa parâmetros externos que injetem destino, autor ou menção", () => {
    for (const p of [
      { ...nota, texto: "@equipe" },
      { ...encaminhar, id: setor.id },
      { ...tarefa, assigned_to: usuario },
      { ...reserva, org },
    ]) {
      expect(pedidoDePlano.safeParse({ publico, passos: [p] }).success).toBe(false);
    }
  });
  it("o nome do membro precisa continuar único até a execução", async () => {
    const { c } = ambiente();
    const plano = (await propor([nota, tarefa])).plano!;
    expect(plano.dados.passos[1]).toMatchObject({
      responsavel: { id: destino.user_id, nome: destino.full_name },
      prazo: "2099-03-12T13:00:00.000Z",
    });
    vi.mocked(membrosDaEquipe).mockResolvedValue([{ ...destino, user_id: randomUUID() }]);
    await expect(revisarPendentes(c, plano.dados, false)).rejects.toThrow();
    vi.mocked(membrosDaEquipe).mockResolvedValue([destino, { ...destino, user_id: randomUUID() }]);
    await expect(resolverResponsavel(c, destino.full_name)).rejects.toThrow(/único/);
    expect(criar).not.toHaveBeenCalled();
  });
  it("cria tarefa para a pessoa escolhida e relê pelo responsável e pelo contato", async () => {
    const { c, tabelas } = ambiente(),
      id = randomUUID();
    const plano = (await propor([tarefa])).plano!;
    tabelas.crm_tasks.throwOnError.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({
      data: {
        updated_at: versao,
        title: "Ligar",
        status: "pending",
        lead_id: null,
        due_date: "2099-03-12T13:00:00Z",
      },
    });
    vi.mocked(criar).mockResolvedValueOnce(
      Response.json({ data: { task: { id } } }, { status: 201 }),
    );
    const r = await avancar(c, plano.dados, true, url);
    expect((await vi.mocked(criar).mock.calls[0]![0].json()).assigned_to).toBe(destino.user_id);
    expect(tabelas.crm_tasks.eq).toHaveBeenCalledWith("assigned_to", destino.user_id);
    expect(tabelas.crm_tasks.eq).toHaveBeenCalledWith("contact_id", contato.id);
    expect(r.dados.conferidos[0]?.id).toBe(id);
  });
  it("nota idêntica é conferida sem repetir e não vale em outra conversa", async () => {
    const { c, tabelas } = ambiente(),
      antes = vi.fn();
    const p = await prepararDaEquipe(c, contato, nota, "UTC");
    tabelas.conversation_notes.throwOnError.mockResolvedValue({
      data: { body: nota.texto, created_at: versao },
    });
    expect(await executarDaEquipe(c, p, true, url, antes)).toBe(p.operacao);
    expect(await executarDaEquipe(c, p, false, url, antes)).toBe(p.operacao);
    expect(await conferirDaEquipe(c, p, p.operacao)).toEqual({ id: p.operacao, versao });
    expect(anotar).not.toHaveBeenCalled();
    expect(antes).not.toHaveBeenCalled();
    vi.mocked(conversaDoContato).mockResolvedValue({ ...conv, id: randomUUID() } as never);
    await expect(conferirDaEquipe(c, p, p.operacao)).rejects.toThrow();
  });
  it("só confirma o setor pelo destino relido e pelo recibo da mesma operação", async () => {
    const { c } = ambiente();
    const p = await prepararDaEquipe(c, contato, encaminhar, "UTC");
    const antes = vi.fn();
    vi.mocked(definirSetorDaConversa).mockResolvedValueOnce({
      ok: true,
      de: null,
      para: setor.id,
      mudou: true,
      redistribuiu: true,
    });
    const id = await executarDaEquipe(c, p, true, url, antes);
    expect(antes).toHaveBeenCalledOnce();
    expect(definirSetorDaConversa).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: conv.id,
        sectorId: setor.id,
        organizationId: org,
        ator: { tipo: "user", userId: usuario },
        requestId: id,
        revisao: { ficha: contato.id, dono: null, setor: null, versao },
      }),
    );
    await expect(conferirDaEquipe(c, p, id)).rejects.toThrow();
    expect(reciboDaOperacao).not.toHaveBeenCalled();
    vi.mocked(conversaDoContato).mockResolvedValue({ ...conv, sector_id: setor.id } as never);
    vi.mocked(reciboDaOperacao).mockResolvedValueOnce({ id: conv.id, versao });
    expect(await conferirDaEquipe(c, p, id)).toEqual({ id, versao });
    expect(reciboDaOperacao).toHaveBeenCalledWith(
      c,
      id,
      "conversation",
      "conversation.sector_changed",
      conv.id,
    );
    await executarDaEquipe(c, p, false, url, antes);
    expect(definirSetorDaConversa).toHaveBeenCalledOnce();
  });
  it("o setor não pode mudar nem perder visibilidade durante a revisão", async () => {
    const { c } = ambiente();
    const p = await prepararDaEquipe(c, contato, encaminhar, "UTC");
    vi.mocked(conversaDoContato).mockResolvedValueOnce({
      ...conv,
      assigned_to_user_id: usuario,
    } as never);
    await expect(revisarDaEquipe(c, p, false)).rejects.toThrow();
    vi.mocked(setoresAtivos).mockResolvedValue([]);
    await expect(revisarDaEquipe(c, p, true)).rejects.toThrow();
  });
});
describe("revisão da rotina permanente", () => {
  it("não inventa vendedor para um negócio sem responsável", () => {
    const atribuicao = (registro.actions[0]!.config as { atribuir_a?: string }).atribuir_a;
    expect(atribuicao).toBe("dono_do_lead");
    const sem = { id: randomUUID(), owner_user_id: null };
    const com = { ...sem, owner_user_id: usuario };
    expect(recusaDeConfiguracao("dono_do_lead", "Ligar", { lead: sem })).toBe("sem_dono");
    expect(recusaDeConfiguracao("dono_do_lead", "Ligar", { lead: com })).toBeNull();
    expect(donoDoPedido("dono_do_lead", com)).toBe(usuario);
  });
  const pedido = { tipo: "regra" as const, nome: regra.name, ativa: true };
  it("contrato entre a criação e a ativação separada da regra, sem tarefa imediata", async () => {
    const { c, tabelas } = ambiente();
    const plano = (await propor([pedido], true)).plano!;
    expect(plano.dados.passos[0]).toMatchObject({
      tarefa_da_etapa: { funil: f, etapa: e, vence_em_dias: 1 },
    });
    expect(PATCH).not.toHaveBeenCalled();
    vi.mocked(PATCH).mockImplementationOnce(async () => {
      tabelas.automation_rules.throwOnError.mockResolvedValue({
        data: [{ ...regra, is_active: true }],
      });
      return Response.json({});
    });
    await avancar(c, plano.dados, true, url);
    expect(PATCH).toHaveBeenCalledOnce();
    expect(criar).not.toHaveBeenCalled();
    for (const [funil, etapa, esperado] of [
      [f.id, e.id, true],
      [randomUUID(), e.id, false],
      [f.id, randomUUID(), false],
    ] as const)
      expect(
        evaluateConditions(regra.conditions, {
          lead: { pipeline_id: funil },
          event: { to_stage_id: etapa },
        }),
      ).toBe(esperado);
  });
  it("bloqueia efeitos adicionais, eventos na fila e ativação misturada ao atendimento", async () => {
    const { tabelas } = ambiente();
    expect((await propor([nota, pedido])).plano).toBeUndefined();
    tabelas.automation_rules.throwOnError.mockResolvedValueOnce({
      data: [{ ...regra, actions: [...regra.actions, { type: "send_message" }] }],
    });
    expect((await propor([pedido], true)).plano).toBeUndefined();
    tabelas.event_log.throwOnError.mockResolvedValue({ data: null, count: 1 });
    expect((await propor([pedido], true)).erro).toMatch(/fila/);
    expect(PATCH).not.toHaveBeenCalled();
  });
});
