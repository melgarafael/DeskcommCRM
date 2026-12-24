import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as HandlerDaAgenda from "@/app/api/v1/agenda/agendamentos/_handler";
import type * as HandlerDeContatos from "@/app/api/v1/contacts/_handler";
import type * as HandlerDeTarefas from "@/app/api/v1/tasks/_handler";
import type { McpContext } from "@/lib/mcp/types";

/**
 * A FERRAMENTA QUE RESPONDE AO ERRO DO HANDLER COM `{ <verbo>: false, motivo, mensagem }`.
 *
 * As escritas de agenda, as de contato e a exclusão de tarefa chamam o handler
 * da rota e respondem ao `ApiError` dele com um objeto, sem lançar. Este arquivo
 * chama o `handler` de cada ferramenta com o handler da rota de verdade, e o
 * banco responde o que cada caso pede:
 *
 *   - `ApiError` de status 500 ou maior: a `mensagem` é o texto da ferramenta
 *     para o erro seguido do `request_id`, e a mensagem do erro está no log,
 *     numa linha só, com o nome da ferramenta;
 *   - `ApiError` de status abaixo de 500: a resposta inteira, texto por texto;
 *   - `FalhaExplicada`, nas escritas de agenda: a mensagem dela em `mensagem`,
 *     e nenhuma linha no log;
 *   - o que não é `ApiError`: sobe.
 */
// Sem aspas nem barra: o texto tem de ser achável igual dentro de um JSON.
const DETALHE = "detalhe tecnico do teste 3c9e, linha 17";
const REQUEST_ID = "req-captura-1";
const ORG = "00000000-0000-4000-8000-000000000001";
const UUID = "00000000-0000-4000-8000-000000000009";
const INICIO = "2027-01-10T13:00:00-03:00";

const logSpy = vi.fn();
vi.mock("@/lib/logger", () => ({
  logger: { error: (...a: unknown[]) => logSpy(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: vi.fn(async () => undefined) }));

type Resposta = { data: unknown; error: unknown };

/** O que cada tabela responde, em ordem; a última resposta vale para as leituras seguintes. */
const banco = vi.hoisted(() => ({ respostas: {} as Record<string, Array<{ data: unknown; error: unknown }>> }));

/** Cadeia do cliente do banco: qualquer método devolve a cadeia, e o `await` entrega a resposta da tabela. */
function cadeia(tabela: string): unknown {
  const alvo = {
    then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) => {
      const fila = banco.respostas[tabela] ?? [];
      const resposta: Resposta = (fila.length > 1 ? fila.shift() : fila[0]) ?? { data: null, error: null };
      return Promise.resolve(resposta).then(ok, falha);
    },
  };
  const p: unknown = new Proxy(alvo, {
    get: (t, prop) => (prop === "then" ? t.then : () => p),
  });
  return p;
}
const supabase = { from: (tabela: string) => cadeia(tabela), rpc: (nome: string) => cadeia(nome) };
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => supabase }));

/**
 * O handler da rota é o de verdade. Com `erro` preenchido, a chamada lança esse
 * erro no lugar de rodar.
 */
const troca = vi.hoisted(() => {
  const estado = { erro: null as unknown };
  return {
    estado,
    ouReal:
      <A extends unknown[], R>(real: (...a: A) => Promise<R>) =>
      async (...a: A): Promise<R> => {
        if (estado.erro !== null) throw estado.erro;
        return real(...a);
      },
  };
});
vi.mock("@/app/api/v1/tasks/_handler", async (original) => {
  const real = await original<typeof HandlerDeTarefas>();
  return { ...real, excluirTarefaHandler: troca.ouReal(real.excluirTarefaHandler) };
});
vi.mock("@/app/api/v1/contacts/_handler", async (original) => {
  const real = await original<typeof HandlerDeContatos>();
  return {
    ...real,
    createContactHandler: troca.ouReal(real.createContactHandler),
    patchContactHandler: troca.ouReal(real.patchContactHandler),
  };
});
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", async (original) => {
  const real = await original<typeof HandlerDaAgenda>();
  return {
    ...real,
    marcarAgendamentoHandler: troca.ouReal(real.marcarAgendamentoHandler),
    alterarAgendamentoHandler: troca.ouReal(real.alterarAgendamentoHandler),
    cancelarAgendamentoHandler: troca.ouReal(real.cancelarAgendamentoHandler),
  };
});

const {
  crmBookAppointment,
  crmRescheduleAppointment,
  crmCancelAppointment,
  crmConfirmAppointment,
  crmSetAppointmentOutcome,
} = await import("@/lib/mcp/tools/agendamento");
const { crmCreateContact, crmUpdateContact } = await import("@/lib/mcp/tools/contacts");
const { crmDeleteTask } = await import("@/lib/mcp/tools/tarefas-escrita");
const { ApiError, FalhaExplicada } = await import("@/lib/api/types");
const { montarAgendaDaVoz } = await import("@/workers/voice-agent/agenda-da-voz");

const ctx: McpContext = {
  organizationId: ORG,
  role: "manager",
  actor: { type: "user", id: UUID },
  apiTokenId: UUID,
  tokenScopes: ["mcp:write", "contacts:write"],
  requestId: REQUEST_ID,
  supabase: supabase as never,
};

/** O fim da `mensagem` de `crm_update_contact`, `crm_create_contact` e `crm_delete_task`. */
const SE_REPETIR =
  ` Se repetir, informe o request_id ${REQUEST_ID} a quem administra a instalação ` +
  `(o detalhe fica no log do servidor).`;

/** O ensino da agenda para `internal_error`: duas frases. */
const ENSINO_DA_AGENDA = "não consegui completar agora. Avise que alguém da equipe confirma, e não repita a tentativa.";
const DA_AGENDA =
  `${ENSINO_DA_AGENDA} Daqui não dá para saber se algo foi gravado. Para investigar, informe o request_id ` +
  `${REQUEST_ID} a quem administra a instalação (o detalhe fica no log do servidor).`;
const COMPROMISSO_NAO_ENCONTRADO =
  "não encontrei esse compromisso nesta empresa: ele não existe ou é de outra organização. " +
  "Confirme com `crm_list_appointments` antes de tentar de novo.";

const TIPO_DE_ATENDIMENTO: Resposta = { data: { id: "tipo-1", name: "Consulta", service_enabled: false }, error: null };

type Captura = {
  ferramenta: string;
  chave: string;
  /** A tabela que o handler da rota lê ou grava primeiro. */
  tabela: string;
  /** O que a tabela responde à ferramenta antes de o handler da rota a ler. */
  antes: Resposta[];
  chamar: () => Promise<unknown>;
  /** A mensagem do `ApiError` que o handler da rota lança quando a tabela responde com erro. */
  noLog: string;
  /** A `mensagem` da resposta para esse `ApiError`. */
  mensagem: string;
};

const CAPTURAS: Captura[] = [
  {
    ferramenta: "crm_book_appointment",
    chave: "marcado",
    tabela: "calendar_event_types",
    antes: [TIPO_DE_ATENDIMENTO],
    chamar: () => crmBookAppointment.handler({ event_type_slug: "consulta", starts_at: INICIO, contact_id: UUID }, ctx),
    noLog: DETALHE,
    mensagem: DA_AGENDA,
  },
  {
    ferramenta: "crm_reschedule_appointment",
    chave: "remarcado",
    tabela: "calendar_appointments",
    antes: [],
    chamar: () => crmRescheduleAppointment.handler({ appointment_id: UUID, new_starts_at: INICIO }, ctx),
    noLog: DETALHE,
    mensagem: DA_AGENDA,
  },
  {
    ferramenta: "crm_cancel_appointment",
    chave: "cancelado",
    tabela: "calendar_appointments",
    antes: [],
    chamar: () => crmCancelAppointment.handler({ appointment_id: UUID, reason: "cliente avisou" }, ctx),
    noLog: DETALHE,
    mensagem: DA_AGENDA,
  },
  {
    ferramenta: "crm_confirm_appointment",
    chave: "confirmado",
    tabela: "calendar_appointments",
    antes: [],
    chamar: () => crmConfirmAppointment.handler({ appointment_id: UUID }, ctx),
    noLog: DETALHE,
    mensagem: DA_AGENDA,
  },
  {
    ferramenta: "crm_set_appointment_outcome",
    chave: "registrado",
    tabela: "calendar_appointments",
    antes: [],
    chamar: () => crmSetAppointmentOutcome.handler({ appointment_id: UUID, outcome: "completed" }, ctx),
    noLog: DETALHE,
    mensagem: DA_AGENDA,
  },
  {
    ferramenta: "crm_update_contact",
    chave: "atualizado",
    tabela: "contacts",
    antes: [],
    chamar: () => crmUpdateContact.handler({ contact_id: UUID, name: "Ana" }, ctx),
    noLog: DETALHE,
    mensagem: `não consegui gravar agora; o cadastro ficou como estava.${SE_REPETIR}`,
  },
  {
    ferramenta: "crm_create_contact",
    chave: "criado",
    tabela: "contacts",
    antes: [],
    chamar: () => crmCreateContact.handler({ name: "Ana", phone_number: "+5511999997777" }, ctx),
    noLog: DETALHE,
    mensagem: `não consegui cadastrar agora; o cadastro ficou como estava.${SE_REPETIR}`,
  },
  {
    ferramenta: "crm_delete_task",
    chave: "deleted",
    tabela: "crm_tasks",
    antes: [],
    chamar: () => crmDeleteTask.handler({ task_id: UUID }, ctx),
    // O handler da rota lança com texto próprio, e é esse o texto que a ferramenta recebe.
    noLog: "Erro ao apagar a tarefa.",
    mensagem: `não consegui completar agora.${SE_REPETIR}`,
  },
];

const AGENDA = CAPTURAS.filter((c) => c.mensagem === DA_AGENDA);

/** As linhas que `falhaInterna` escreve no log, só com os campos. */
const linhasDaFalha = () =>
  logSpy.mock.calls.filter((c) => c[0] === "[mcp] a ferramenta não concluiu").map((c) => c[1] as Record<string, unknown>);

beforeEach(() => {
  logSpy.mockClear();
  banco.respostas = {};
  troca.estado.erro = null;
});

describe.each(CAPTURAS)("$ferramenta", ({ ferramenta, chave, tabela, antes, chamar, noLog, mensagem }) => {
  it("`ApiError` de status 500 ou maior: a mensagem traz o request_id, e a mensagem do erro vai ao log uma vez", async () => {
    banco.respostas[tabela] = [...antes, { data: null, error: { message: DETALHE, code: "57014" } }];

    const resposta = await chamar();

    expect(resposta).toEqual({ [chave]: false, motivo: "internal_error", mensagem });
    expect(JSON.stringify(resposta)).not.toContain(DETALHE);
    expect(linhasDaFalha()).toEqual([
      { onde: ferramenta, organization_id: ORG, request_id: REQUEST_ID, error: noLog, code: "internal_error" },
    ]);
  });

  it("o que não é `ApiError` sobe como foi lançado, e nada vai ao log", async () => {
    const erro = new Error("conexão caiu");
    banco.respostas[tabela] = [...antes];
    troca.estado.erro = erro;

    await expect(chamar()).rejects.toBe(erro);
    expect(linhasDaFalha()).toEqual([]);
  });
});

describe("`FalhaExplicada` nas escritas de agenda", () => {
  it.each(AGENDA)("$ferramenta: a mensagem dela sai inteira, e nada vai ao log", async ({ chave, tabela, antes, chamar }) => {
    const FRASE = "A alteração foi salva, mas a releitura não concluiu. Consulte o registro.";
    banco.respostas[tabela] = [...antes];
    troca.estado.erro = new FalhaExplicada(500, "internal_error", undefined, REQUEST_ID, FRASE);

    expect(await chamar()).toEqual({ [chave]: false, motivo: "internal_error", mensagem: FRASE });
    expect(linhasDaFalha()).toEqual([]);
  });
});

describe("`ApiError` de status abaixo de 500: a resposta é a de sempre, e nada vai ao log", () => {
  it.each(AGENDA)("$ferramenta: o que o handler da rota não encontra", async ({ chave, tabela, antes, chamar }) => {
    banco.respostas[tabela] = [...antes, { data: null, error: null }];

    expect(await chamar()).toEqual({ [chave]: false, motivo: "not_found", mensagem: COMPROMISSO_NAO_ENCONTRADO });
    expect(linhasDaFalha()).toEqual([]);
  });

  it.each(AGENDA)("$ferramenta: código com ensino, código sem ensino e desfecho incerto", async ({ chave, tabela, antes, chamar }) => {
    banco.respostas[tabela] = [...antes];

    troca.estado.erro = new ApiError(409, "agenda_horario_indisponivel", undefined, REQUEST_ID, "slot tomado");
    expect(await chamar()).toEqual({
      [chave]: false,
      motivo: "agenda_horario_indisponivel",
      mensagem:
        "esse horário acabou de ficar indisponível. Chame `crm_find_free_slots` de novo e ofereça um dos horários que voltarem.",
    });

    troca.estado.erro = new ApiError(403, "forbidden", undefined, REQUEST_ID, "frase do handler da rota");
    expect(await chamar()).toEqual({
      [chave]: false,
      motivo: "forbidden",
      mensagem: "não consegui completar agora. Avise que alguém da equipe confirma o horário.",
    });

    troca.estado.erro = new ApiError(409, "agenda_amigo_unconfirmed", { operation_id: "op-1" }, REQUEST_ID, "frase do handler da rota");
    expect(await chamar()).toEqual({
      [chave]: false,
      motivo: "agenda_amigo_unconfirmed",
      resultado_incerto: true,
      operation_id: "op-1",
      provider: "amigo",
      mensagem:
        "A operação no Amigo precisa de conferência humana. Não confirme a marcação ao paciente nem repita: avise que a equipe confere.",
    });
    expect(linhasDaFalha()).toEqual([]);
  });

  it("crm_update_contact: contato que não existe, contato anonimizado e outra recusa", async () => {
    banco.respostas.contacts = [{ data: null, error: null }];
    expect(await crmUpdateContact.handler({ contact_id: UUID, name: "Ana" }, ctx)).toEqual({
      atualizado: false,
      motivo: "not_found",
      mensagem: "não encontrei esse contato nesta conta — o id sozinho não atravessa organização.",
    });

    banco.respostas.contacts = [{ data: { id: UUID, organization_id: ORG, is_anonymized: true }, error: null }];
    expect(await crmUpdateContact.handler({ contact_id: UUID, name: "Ana" }, ctx)).toEqual({
      atualizado: false,
      motivo: "lgpd_anonymization_irreversible",
      mensagem: "esse contato foi anonimizado; a edição é bloqueada por decisão do titular.",
    });

    troca.estado.erro = new ApiError(409, "state_conflict", undefined, REQUEST_ID, "frase do handler da rota");
    expect(await crmUpdateContact.handler({ contact_id: UUID, name: "Ana" }, ctx)).toEqual({
      atualizado: false,
      motivo: "state_conflict",
      mensagem: "não consegui gravar agora; o cadastro ficou como estava.",
    });
    expect(linhasDaFalha()).toEqual([]);
  });

  it("crm_create_contact: a gravação que o banco recusa por permissão", async () => {
    banco.respostas.contacts = [{ data: null, error: { message: DETALHE, code: "42501" } }];

    expect(await crmCreateContact.handler({ name: "Ana", phone_number: "+5511999997777" }, ctx)).toEqual({
      criado: false,
      motivo: "forbidden",
      mensagem: "não consegui cadastrar agora; o cadastro ficou como estava.",
    });
    expect(linhasDaFalha()).toEqual([]);
  });

  it("crm_delete_task: tarefa que não existe, e código sem ensino", async () => {
    banco.respostas.crm_tasks = [{ data: [], error: null }];
    expect(await crmDeleteTask.handler({ task_id: UUID }, ctx)).toEqual({
      deleted: false,
      motivo: "not_found",
      mensagem: "não achei essa tarefa nesta organização. Confira o id com `crm_list_tasks`.",
    });

    troca.estado.erro = new ApiError(403, "forbidden", undefined, REQUEST_ID, "frase do handler da rota");
    expect(await crmDeleteTask.handler({ task_id: UUID }, ctx)).toEqual({
      deleted: false,
      motivo: "forbidden",
      mensagem: "não consegui completar agora.",
    });
    expect(linhasDaFalha()).toEqual([]);
  });
});

describe("o agente de voz chama os mesmos handlers e repassa as duas primeiras frases da mensagem", () => {
  it("remarcação com `ApiError` de status 500 ou maior: as duas frases são as do ensino de `internal_error`", async () => {
    banco.respostas.calendar_appointments = [{ data: null, error: { message: DETALHE, code: "57014" } }];
    const agenda = montarAgendaDaVoz({
      supabase: supabase as never,
      organizationId: ORG,
      callId: REQUEST_ID,
      agentId: UUID,
      contactId: UUID,
    });

    expect(await agenda.executar("remarcar", { appointment_id: UUID, new_starts_at: INICIO })).toBe(ENSINO_DA_AGENDA);
  });
});
