import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A16, parte 2 — o consumidor de `lead.created` do cliente que volta.
 * Cobre o que a decisão pura não cobre: a ordem das leituras, a opção por funil,
 * a organização em toda consulta, a devolução com `expectedAssignee: null` e a
 * passagem ao agente da etapa depois dela.
 */

const ORG = "a1600000-0000-4000-8000-000000000001";
const LEAD = "a1600000-0000-4000-8000-0000000000a1";
const FUNIL = "a1600000-0000-4000-8000-0000000000f1";
const ETAPA = "a1600000-0000-4000-8000-0000000000e1";
const CONTATO = "a1600000-0000-4000-8000-0000000000c1";
const CONVERSA = "a1600000-0000-4000-8000-0000000000d1";

const estado = vi.hoisted(() => ({
  lead: null as Record<string, unknown> | null,
  funil: null as Record<string, unknown> | null,
  contato: null as Record<string, unknown> | null,
  conversas: [] as Array<Record<string, unknown>>,
  filtros: [] as Array<{ tabela: string; filtros: Array<[string, unknown]> }>,
}));

const devolver = vi.hoisted(() => vi.fn());
const passarAgente = vi.hoisted(() => vi.fn());

vi.mock("@/lib/escalacao/retomada", () => ({ devolverAtendimentoAoAgente: devolver }));
vi.mock("@/lib/leads/agente-da-etapa.handler", () => ({ passarConversaParaOAgenteDaEtapa: passarAgente }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      estado.filtros.push({ tabela, filtros });
      const porTabela: Record<string, Record<string, unknown> | null> = {
        crm_leads: estado.lead,
        crm_pipelines: estado.funil,
        contacts: estado.contato,
      };
      const dados = () => porTabela[tabela] ?? null;
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = (col: string, v: unknown) => (filtros.push([col, v]), q);
      q.in = () => q;
      q.maybeSingle = async () => ({ data: dados(), error: null });
      q.then = (resolve: (v: unknown) => unknown) => resolve({ data: estado.conversas, error: null });
      return q;
    },
  }),
}));

import { clienteQueVoltaHandler } from "@/lib/leads/cliente-que-volta.handler";
import type { EventRow } from "@/lib/event-log/dispatcher";

const linha = (): EventRow =>
  ({
    id: "ev-1",
    organization_id: ORG,
    event_type: "lead.created",
    entity_kind: "crm_lead",
    entity_id: LEAD,
    payload: { pipeline_id: FUNIL, stage_id: ETAPA },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  }) as EventRow;

const conversaCalada = (extra: Record<string, unknown> = {}) => ({
  id: CONVERSA,
  status: "open",
  assignee_kind: null,
  assigned_to_user_id: null,
  bot_silenced_until: "infinity",
  ...extra,
});

beforeEach(() => {
  devolver.mockReset().mockResolvedValue({ ok: true, conversationId: CONVERSA, jaEstavaComOAgente: false });
  passarAgente.mockReset().mockResolvedValue({ consumer_key: "leads.agente-da-etapa", status: "ok", detail: "conversas_passadas:1" });
  estado.lead = { contact_id: CONTATO, status: "open", source: "retomada", stage_id: ETAPA, pipeline_id: FUNIL };
  estado.funil = { settings: { retomada: { devolver_conversa: true } } };
  estado.contato = { ai_opt_out: false, force_human: false };
  estado.conversas = [conversaCalada()];
  estado.filtros = [];
});

describe("cliente que volta — consumidor de lead.created", () => {
  it("escuta só lead.created", () => {
    expect(clienteQueVoltaHandler.events).toEqual(["lead.created"]);
  });

  it("retomada com a opção ligada: devolve sem dono esperado e passa ao agente da etapa", async () => {
    const r = await clienteQueVoltaHandler.handle(linha());

    expect(r.status).toBe("ok");
    expect(devolver).toHaveBeenCalledTimes(1);
    const [deps, entrada] = devolver.mock.calls[0]!;
    expect(deps.organizationId).toBe(ORG);
    expect(deps.actor).toEqual({ type: "webhook_source", id: "retomada:cliente-que-volta" });
    expect(entrada).toEqual({ conversationId: CONVERSA, expectedAssignee: null });
    expect(passarAgente).toHaveBeenCalledTimes(1);
    expect(passarAgente.mock.calls[0]![0].payload).toMatchObject({ to_stage_id: ETAPA, from_stage_id: null });
  });

  it("toda consulta ao banco leva a organização", async () => {
    await clienteQueVoltaHandler.handle(linha());
    expect(estado.filtros.length).toBeGreaterThanOrEqual(4);
    for (const f of estado.filtros) {
      expect(f.filtros, f.tabela).toContainEqual(["organization_id", ORG]);
    }
  });

  it("opção desligada (ou ausente): não toca em conversa nenhuma", async () => {
    estado.funil = { settings: {} };
    const r = await clienteQueVoltaHandler.handle(linha());
    expect(r).toMatchObject({ status: "skipped", detail: "opcao_desligada" });
    expect(devolver).not.toHaveBeenCalled();
    expect(passarAgente).not.toHaveBeenCalled();
  });

  it("negócio que não nasceu por retomada: nem lê o funil", async () => {
    estado.lead = { ...estado.lead, source: "whatsapp" };
    const r = await clienteQueVoltaHandler.handle(linha());
    expect(r).toMatchObject({ status: "skipped", detail: "nao_e_retomada" });
    expect(estado.filtros.map((f) => f.tabela)).toEqual(["crm_leads"]);
  });

  it.each([
    ["contato sempre humano", () => { estado.contato = { ai_opt_out: true, force_human: false }; }],
    ["contato ilegível", () => { estado.contato = null; }],
    ["pessoa no comando", () => { estado.conversas = [conversaCalada({ assignee_kind: "user", assigned_to_user_id: "u-1" })]; }],
    ["sem conversa aberta", () => { estado.conversas = []; }],
  ])("%s: não devolve nem passa de agente", async (_nome, preparar) => {
    preparar();
    const r = await clienteQueVoltaHandler.handle(linha());
    expect(r.status).toBe("skipped");
    expect(devolver).not.toHaveBeenCalled();
    expect(passarAgente).not.toHaveBeenCalled();
  });

  it("conversa que já estava com a IA: não devolve, mas o agente da etapa assume", async () => {
    estado.conversas = [conversaCalada({ bot_silenced_until: null })];
    const r = await clienteQueVoltaHandler.handle(linha());
    expect(r.status).toBe("ok");
    expect(devolver).not.toHaveBeenCalled();
    expect(passarAgente).toHaveBeenCalledTimes(1);
  });

  it("devolução recusada (alguém assumiu no meio): não passa de agente", async () => {
    devolver.mockResolvedValue({ ok: false, erro: "assignment_conflict" });
    const r = await clienteQueVoltaHandler.handle(linha());
    expect(r.status).toBe("skipped");
    expect(passarAgente).not.toHaveBeenCalled();
  });

  it("turno do contato ainda rodando: devolve o retry do agente da etapa", async () => {
    passarAgente.mockResolvedValue({ consumer_key: "leads.agente-da-etapa", status: "retry", retry_at: "2026-12-16T12:00:30.000Z", detail: "turno_em_andamento" });
    const r = await clienteQueVoltaHandler.handle(linha());
    expect(r).toMatchObject({ status: "retry", retry_at: "2026-12-16T12:00:30.000Z", consumer_key: "leads.cliente-que-volta" });
  });
});
