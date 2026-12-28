// @vitest-environment node
import { randomUUID } from "node:crypto";
import { it, expect, beforeEach, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { integrarRevisao } from "./integrar";
import { planoValido } from "../assinatura-do-plano";
import { assistenteHabilitado } from "../habilitado";
import { proporAgenda } from "./agenda-do-operador";
import { proporDesfecho } from "./desfecho-do-operador";
import { avancar, revisarPendentes } from "./executar-plano";
import { operacoes } from "./operacoes-revisaveis";
import type * as Catalogo from "./catalogo-do-operador";
import { operacaoDoPasso } from "./catalogo-do-operador";
import type { ContextoPlano } from "./preparar-plano";
import type { Plano } from "./plano";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 3).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from }) }));
vi.mock("./catalogo-do-operador", async (original) => ({
  ...(await original<typeof Catalogo>()),
  catalogoDoOperador: async () => operacoes,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => c.db }));
vi.mock("../habilitado", () => ({ assistenteHabilitado: vi.fn() }));
vi.mock("@/app/api/v1/agenda/pessoas/route", () => ({
  GET: async () => Response.json({ data: equipe }),
}));
vi.mock("@/lib/agenda/consulta", () => ({
  horariosLivresDaOrg: async (_: unknown, empresa: string, q: { ownerUserId: string }) => {
    expect(empresa).toBe(org);
    expect(q.ownerUserId).toBe(dono);
    return {
      ok: true,
      publicouHorarios: true,
      fontesDefasadas: [],
      fusoDaRegra: "America/Sao_Paulo",
      slots: livre ? [{ inicio: new Date(inicio), fim: new Date(fim) }] : [],
    };
  },
}));
type Linha = Record<string, unknown>;
type Ctx = {
  requestId: string;
  organization_id: string;
  actor: { id: string };
  idempotencyKey?: string;
};
const usuario = randomUUID(),
  org = randomUUID(),
  conversa = randomUUID(),
  caso = randomUUID(),
  dono = randomUUID(),
  contato = randomUUID(),
  evento = randomUUID();
const inicio = "2099-05-08T13:00:00.000Z",
  fim = "2099-05-08T13:30:00.000Z",
  versao = "2026-12-01T00:00:00.000Z";
const url = "http://localhost/api/v1/assistente-gerencial/plano";
const alvo = { titulo: "Avaliação", inicio_atual: inicio };
let livre: boolean,
  banco: Record<string, Linha[]>,
  equipe: { user_id: string; display_label: string }[];
const linha = (o: Linha) => ({ organization_id: org, updated_at: versao, ...o });
function from(tabela: string) {
  let rows = banco[tabela];
  if (!rows) throw Error(tabela);
  let unica = false;
  const q = {
    select: () => q,
    order: () => q,
    limit: () => q,
    eq: (k: string, v: unknown) => {
      rows = rows!.filter((x) => x[k] === v);
      return q;
    },
    is: (k: string, v: unknown) => q.eq(k, v),
    ilike: (k: string, v: unknown) => q.eq(k, v),
    gte: (k: string, v: string) => {
      rows = rows!.filter((x) => String(x[k]) >= v);
      return q;
    },
    lt: (k: string, v: string) => {
      rows = rows!.filter((x) => String(x[k]) < v);
      return q;
    },
    maybeSingle: () => {
      unica = true;
      return q;
    },
    throwOnError: async () => ({ data: unica ? (rows![0] ?? null) : rows }),
  };
  return q;
}
const c = { org, usuario, requestId: randomUUID(), db: { from } } as unknown as ContextoPlano;
const registrar = vi.fn((ctx: Ctx, recurso: string, id: string, action: string) => {
  expect(ctx.organization_id).toBe(org);
  expect(ctx.actor.id).toBe(usuario);
  banco.api_audit_log!.push(
    linha({
      actor_user_id: usuario,
      request_id: ctx.requestId,
      resource_id: id,
      resource_type: recurso,
      action,
      created_at: versao,
    }),
  );
});
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({
  alterarAgendamentoHandler: async (_: unknown, ctx: Ctx, dados: Linha) => {
    const x = banco.calendar_appointments![0]!;
    expect(dados.revision).toBe(x.revision);
    x.status = dados.status;
    x.revision = Number(x.revision) + 1;
    registrar(
      ctx,
      "calendar_appointment",
      String(x.id),
      dados.status === "confirmed"
        ? "agenda.appointment_updated"
        : "agenda.appointment_outcome_recorded",
    );
  },
  cancelarAgendamentoHandler: async (_: unknown, ctx: Ctx, dados: Linha) => {
    const x = banco.calendar_appointments![0]!;
    x.status = "cancelled";
    x.cancellation_reason = dados.reason;
    x.revision = Number(x.revision) + 1;
    registrar(ctx, "calendar_appointment", String(x.id), "agenda.appointment_cancelled");
    livre = true;
  },
}));
vi.mock("@/app/api/v1/conversations/[id]/_handler", () => ({
  fecharConversaHandler: async (_: unknown, ctx: Ctx, id: string, op: Linha) => {
    expect(op).toMatchObject({
      safeClose: true,
      semPesquisa: true,
      expectedRevision: 3,
      expectedLastInboundAt: inicio,
    });
    Object.assign(banco.conversations![0]!, { status: "closed", service_revision: 4 });
    registrar(ctx, "conversation", id, "conversation.closed");
  },
  reabrirConversaHandler: async (_: unknown, ctx: Ctx, id: string, op: Linha) => {
    expect(op.expectedRevision).toBe(4);
    Object.assign(banco.conversations![0]!, { status: "open", service_revision: 5 });
    registrar(ctx, "conversation", id, "conversation.reopened");
  },
}));
vi.mock("@/app/api/v1/ai/cases/[id]/close/route", () => ({
  POST: async (
    req: Request,
    { revisao: r }: { revisao: { org: string; usuario: string; operacao: string; versao: string } },
  ) => {
    expect(r.versao).toBe(versao);
    const { note } = await req.json();
    Object.assign(banco.agent_cases![0]!, { status: "cancelled", closed_at: versao });
    banco.agent_case_events!.push(
      linha({
        case_id: caso,
        actor_user_id: usuario,
        kind: "cancelled",
        actor_kind: "human",
        body: note,
      }),
    );
    registrar(
      { requestId: r.operacao, organization_id: r.org, actor: { id: r.usuario } },
      "agent_case",
      caso,
      "ai.case_closed_without_reply",
    );
    return Response.json({ data: { status: "cancelled" } });
  },
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: usuario },
    org: { orgId: org, role: "manager" },
  } as never);
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(assistenteHabilitado).mockResolvedValue(true);
  equipe = [
    { user_id: dono, display_label: "Carla" },
    { user_id: usuario, display_label: "Carlos" },
  ];
  livre = true;
  banco = {
    contacts: [
      linha({
        id: contato,
        name: "Joana",
        is_personal: false,
        is_anonymized: false,
        is_merged_into: null,
      }),
    ],
    calendar_event_types: [
      linha({
        id: evento,
        name: "Avaliação",
        default_owner_user_id: usuario,
        duration_minutes: 30,
        is_active: true,
        requires_confirmation: true,
      }),
    ],
    calendar_appointments: [
      linha({
        id: randomUUID(),
        title: alvo.titulo,
        owner_user_id: dono,
        contact_id: contato,
        event_type_id: evento,
        starts_at: inicio,
        ends_at: fim,
        status: "pending",
        revision: 1,
        time_zone: "America/Sao_Paulo",
        authority: "local",
        contato: bancoContato(),
      }),
    ],
    api_audit_log: [],
    conversations: [
      linha({
        id: conversa,
        contact_id: contato,
        contacts: bancoContato(),
        "contacts.organization_id": org,
        "contacts.is_personal": false,
        "contacts.is_anonymized": false,
        status: "open",
        channel: "instagram",
        assigned_to_user_id: null,
        sector_id: null,
        last_inbound_at: versao,
        service_revision: 3,
      }),
    ],
    agent_cases: [
      linha({
        id: caso,
        title: "Comprovante",
        status: "awaiting_human",
        conversation_id: conversa,
      }),
    ],
    agent_case_events: [],
  };
});
function bancoContato() {
  return { name: "Joana", is_personal: false, is_anonymized: false };
}
async function confirmar(p: Plano) {
  expect(planoValido(integrarRevisao(p), org, usuario)).toBe(true);
  expect(!!integrarRevisao(p).dados.catalogo).toBe(true);
  expect(operacaoDoPasso(p.dados.passos[0]!)).toBeTruthy();
  await revisarPendentes(c, p.dados, false);
  return avancar(c, p.dados, true, url);
}
it("confirma compromisso, impede falta antecipada e confere o cancelamento", async () => {
  await confirmar(await proporAgenda(c, { acao: "confirmar", ...alvo }));
  expect(banco.calendar_appointments![0]!.status).toBe("confirmed");
  await expect(proporAgenda(c, { acao: "faltou", ...alvo })).rejects.toThrow("ainda não começou");
  await confirmar(
    await proporAgenda(c, { acao: "cancelar", ...alvo, motivo: "Solicitado pela cliente" }),
  );
  expect(banco.calendar_appointments![0]!.status).toBe("cancelled");
});
it.each(["compareceu", "faltou"] as const)(
  "registra %s apenas em compromisso iniciado",
  async (acao) => {
    const x = banco.calendar_appointments![0]!;
    x.starts_at = "2020-01-01T10:00:00Z";
    x.ends_at = "2020-01-01T10:30:00Z";
    await confirmar(await proporAgenda(c, { acao, titulo: alvo.titulo, inicio_atual: null }));
    expect(x.status).toBe(acao === "compareceu" ? "completed" : "no_show");
  },
);
it("encerra só o caso autorizado, confere a nota e preserva a conversa", async () => {
  const q = { acao: "encerrar_caso", caso, conversa, nota: "Resolvido na loja." } as const;
  const p = await proporDesfecho(c, q);
  banco.agent_cases![0]!.status = "awaiting_lead";
  await expect(confirmar(p)).rejects.toThrow("aguarda a equipe");
  banco.agent_cases![0]!.status = "awaiting_human";
  expect(registrar).not.toHaveBeenCalled();
  const pronto = await confirmar(p);
  expect(pronto.dados.conferidos[0]?.id).toBe(caso);
  expect(banco.conversations![0]!.status).toBe("open");
  banco.agent_case_events![0]!.body = "outra nota";
  await expect(avancar(c, p.dados, false, url)).rejects.toThrow("nota");
  expect(registrar).toHaveBeenCalledOnce();
});
it("barra nova entrada, fecha e reabre apenas a conversa pela revisão atual", async () => {
  const q = { acao: "encerrar_conversa", conversa } as const;
  const p = await proporDesfecho(c, q);
  banco.conversations![0]!.last_inbound_at = inicio;
  await expect(confirmar(p)).rejects.toThrow("mudaram");
  expect(registrar).not.toHaveBeenCalled();
  banco.agent_cases = [];
  await confirmar(await proporDesfecho(c, q));
  await confirmar(await proporDesfecho(c, { acao: "reabrir_conversa", conversa }));
  expect(banco.conversations![0]).toMatchObject({ status: "open", service_revision: 5 });
  expect(registrar).toHaveBeenCalledTimes(2);
});
