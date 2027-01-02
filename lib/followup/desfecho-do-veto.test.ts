/**
 * #7434 — Cron (`enviarTextoFixoPendente`) e worker (`aplicarPessoaNoComandoAoTurno`
 * + `sendFixedOutbound`) decidem o MESMO desfecho para a mesma política (`allow`,
 * `pause`, `cancel`) e o mesmo motivo de bloqueio.
 *
 * Também trava explicitamente a escolha de `allow` em veto de pessoa (adiar, e
 * nunca cancelar) e a de `pause` em `ai_opt_out` / `contato_interno` (encerrar
 * com o motivo real, e nunca adiar para sempre).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobRow } from "@/lib/agent-engine/queue/queue";
import type * as InboundTurnModule from "@/lib/agent-engine/agent/inbound-turn";
import type { createFollowupTurnHandler as CreateFollowupTurnHandlerFn } from "@/lib/agent-engine/agent/followup-turn";
import type { enviarTextoFixoPendente as EnviarTextoFixoPendenteFn } from "./enviar-texto-fixo";
import {
  conversaDeHumanoNoFollowup,
  decidirDesfechoDoVeto,
  motivoDoHandoff,
  type PoliticaDeHandoff,
} from "./desfecho-do-veto";
import { aplicarPessoaNoComandoAoTurno } from "./pessoa-no-comando-no-turno";

const sendMessageHandler = vi.fn(async () => ({ id: "msg-1", status: "sent" }));
const decidirCron = vi.fn();
const completeCron = vi.fn(async (..._a: unknown[]) => undefined);

vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: () => sendMessageHandler(),
}));
vi.mock("@/lib/ai/elegibilidade/consulta-supabase", () => ({
  decidirElegibilidadeDaConversaViaSupabase: (...a: unknown[]) => decidirCron(...a),
}));
vi.mock("@/lib/followup/turn-bridge", () => ({
  completeTurnForEnrollment: (...a: unknown[]) => completeCron(...a),
}));
vi.mock("@/lib/followup/engine", () => ({ createSupabaseAdminClient: () => ({}) }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const runBeforeSend = vi.fn(async () => ({ status: "sent", outcome: { kind: "sent" }, trace: [] }));
vi.mock("@/lib/agent-engine/guardrails/before-send", () => ({ runBeforeSend }));
vi.mock("@/lib/agent-engine/edge/crm/get-lead-context", () => ({
  getLeadContext: vi.fn(async () => ({
    ok: true,
    context: { contact: { is_blocked: false } },
    lgpd: { isAnonymized: false, isProspecting: false, legalBasis: {} },
  })),
}));
vi.mock("@/lib/agent-engine/agent/inbound-turn", async (original) => ({
  ...(await original<typeof InboundTurnModule>()),
  runAgentTurn: vi.fn(async () => undefined),
}));
vi.mock("@/lib/agent-engine/edge/crm/send-ledger", () => ({
  resultadoDoEnvioDoFollowup: vi.fn(async () => ({ kind: "sent" })),
  sendWithLedger: vi.fn(async () => ({ kind: "sent" })),
  supabaseSendLedger: vi.fn(() => ({})),
}));

const ORG = "org-1";
const CONTACT = "contact-1";
const CONV = "conv-1";
const ENR = "11111111-1111-4111-8111-111111111111";
const NODE = "node-1";
const AGORA_ISO = "2026-12-30T12:00:00.000Z";
const AGORA = new Date(AGORA_ISO);
const TETO = new Date("2026-12-30T13:00:00.000Z");

const boundary = {
  organization_id: ORG,
  contact_id: CONTACT,
  conversation_id: CONV,
  service_revision: 1,
  demanda_id: null,
  demanda_revision: null,
};

const POLITICAS: readonly PoliticaDeHandoff[] = ["allow", "pause", "cancel"];

type LinhaDaTabela = {
  politica: PoliticaDeHandoff;
  motivo: string;
  esperado:
    | { estado: "adiada"; until: Date; reason: string }
    | { estado: "cancelada"; reason: string };
};

const TABELA_COMPLETA: readonly LinhaDaTabela[] = POLITICAS.flatMap((politica): LinhaDaTabela[] => [
  ...(["conversa_silenciada", "conversa_de_humano", "force_human"] as const).map(
    (motivo): LinhaDaTabela => ({
      politica,
      motivo,
      esperado:
        politica === "cancel"
          ? { estado: "cancelada", reason: "pessoa_no_comando" }
          : { estado: "adiada", until: TETO, reason: "pessoa_no_comando" },
    }),
  ),
  ...(["canal_desativado", "org_nao_operante"] as const).map(
    (motivo): LinhaDaTabela => ({
      politica,
      motivo,
      esperado: { estado: "adiada", until: TETO, reason: motivo },
    }),
  ),
  ...(["ai_opt_out", "contato_interno", "sem_autorizacao", "autorizacao_expirada"] as const).map(
    (motivo): LinhaDaTabela => ({
      politica,
      motivo,
      esperado: { estado: "cancelada", reason: motivo },
    }),
  ),
]);

type MotivoDeHandoff =
  | "conversa_silenciada"
  | "conversa_de_humano"
  | "force_human"
  | "ai_opt_out"
  | "contato_interno";
const MOTIVOS_COMPARTILHADOS: readonly MotivoDeHandoff[] = [
  "conversa_silenciada",
  "conversa_de_humano",
  "force_human",
  "ai_opt_out",
  "contato_interno",
];

const TABELA_PARIDADE = TABELA_COMPLETA.filter(
  (linha): linha is LinhaDaTabela & { motivo: MotivoDeHandoff } =>
    (MOTIVOS_COMPARTILHADOS as readonly string[]).includes(linha.motivo),
);

let enviarTextoFixoPendente: typeof EnviarTextoFixoPendenteFn;
let createFollowupTurnHandler: typeof CreateFollowupTurnHandlerFn;

beforeAll(async () => {
  ({ enviarTextoFixoPendente } = await import("./enviar-texto-fixo"));
  ({ createFollowupTurnHandler } = await import("@/lib/agent-engine/agent/followup-turn"));
}, 60_000);

beforeEach(() => {
  sendMessageHandler.mockClear();
  decidirCron.mockReset();
  completeCron.mockClear();
  runBeforeSend.mockClear();
});

async function rodarNoCron(
  politica: PoliticaDeHandoff,
  motivo: string,
  fimDoSilencioIso: string | null = null,
) {
  const job = {
    id: "job-1",
    organization_id: ORG,
    contact_id: CONTACT,
    payload: {
      service_boundary: boundary,
      fixed_body: "Oi, tudo bem?",
      followup_enrollment_id: ENR,
      node_id: NODE,
    },
  };
  const conversas = fimDoSilencioIso ? [{ bot_silenced_until: fimDoSilencioIso }] : [];
  decidirCron.mockResolvedValue({ permite: false, motivo, bloqueioPorAllowlist: false });

  const make = (table: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      _upd: null as Record<string, unknown> | null,
      select: () => chain,
      eq: () => chain,
      lt: () => chain,
      lte: () => chain,
      gte: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      update: (p: Record<string, unknown>) => {
        chain._upd = p;
        return chain;
      },
      maybeSingle: () => {
        if (table === "job_queue" && chain._upd) {
          return Promise.resolve({
            data: { id: job.id, locked_by: chain._upd.locked_by, locked_at: chain._upd.locked_at },
            error: null,
          });
        }
        if (table === "followup_enrollments") {
          return Promise.resolve({
            data: { current_node_id: NODE, status: "active", revision: 1, pointer_id: "ptr-1" },
            error: null,
          });
        }
        if (table === "followup_flow_pointers") {
          return Promise.resolve({
            data: { send_when_assigned: false, handoff_policy: politica },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      },
      then: (r: (v: unknown) => unknown) => {
        if (table === "job_queue" && !chain._upd) return Promise.resolve({ data: [job], error: null }).then(r);
        if (table === "conversations") return Promise.resolve({ data: conversas, error: null }).then(r);
        return Promise.resolve({ data: [], error: null }).then(r);
      },
    };
    return chain;
  };
  const admin = {
    from: make,
    rpc: vi.fn(async (name: string) => {
      if (
        name === "fn_followup_inline_settle" ||
        name === "fn_followup_job_current" ||
        name === "fn_followup_claim_current" ||
        name === "fn_appointment_enrollment_current"
      ) {
        return { data: true, error: null };
      }
      if (name === "fn_autonomous_turn_revoked") return { data: false, error: null };
      return { data: { ...boundary, status: "open", demanda_fechada_em: null }, error: null };
    }),
  } as never;

  vi.useFakeTimers({ now: AGORA, toFake: ["Date"] });
  try {
    await enviarTextoFixoPendente(admin);
  } finally {
    vi.useRealTimers();
  }

  const resultado = completeCron.mock.calls[0]?.[4] as
    | { kind: "deferred"; until: Date; reason: string }
    | { kind: "skipped"; reason: string }
    | undefined;
  expect(resultado, `cron não devolveu desfecho para ${politica}/${motivo}`).toBeDefined();
  return resultado!.kind === "deferred"
    ? { estado: "adiada" as const, until: resultado!.until, reason: resultado!.reason }
    : { estado: "cancelada" as const, reason: resultado!.reason };
}

async function rodarNoWorker(
  politica: PoliticaDeHandoff,
  motivo: MotivoDeHandoff,
  fimDoSilencioIso: string | null = null,
) {
  let enrollmentStatus = "active";
  let cancelReasonFromSql: string | null = null;
  const fimMs = fimDoSilencioIso ? Date.parse(fimDoSilencioIso) : null;

  const query = vi.fn(async (sql: string): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number }> => {
    // `isLeadInHandoff` — não enxerga `conversa_de_humano` sem silêncio.
    if (/as handoff/.test(sql)) {
      return { rows: [{ handoff: motivo !== "conversa_de_humano" }] };
    }
    // `conversaDeHumanoNoFollowup` — lê `assignee_kind` + `metadata` para `lerModoIaComDono`.
    if (/v\.assignee_kind,\s*v\.metadata/.test(sql)) {
      return {
        rows: [
          {
            assignee_kind: motivo === "conversa_de_humano" ? "user" : "ai",
            metadata: {},
          },
        ],
      };
    }
    // `lerOpcaoDaInscricao` (`send_when_assigned` sem `handoff_policy`)
    if (/select p\.send_when_assigned\s+from followup_enrollments/i.test(sql)) {
      return { rows: [{ send_when_assigned: false }] };
    }
    // `aplicarPessoaNoComandoAoTurno` e `desfechoDoVetoNoWorker`
    if (/handoff_policy/.test(sql) && /force_human/.test(sql)) {
      return {
        rows: [
          {
            status: enrollmentStatus,
            current_node_id: NODE,
            steps_taken: 1,
            handoff_policy: politica,
            send_when_assigned: false,
            force_human: motivo === "force_human",
            ai_opt_out: motivo === "ai_opt_out",
            contato_interno: motivo === "contato_interno",
            conversa_silenciada: motivo === "conversa_silenciada",
            fim_do_silencio_ms: fimMs,
          },
        ],
      };
    }
    // Cancelamento direto em `aplicarPessoaNoComandoAoTurno` (`politica === "cancel"`)
    if (/update followup_enrollments/.test(sql) && /cancel_reason = 'pessoa_no_comando'/.test(sql)) {
      enrollmentStatus = "cancelled";
      cancelReasonFromSql = "pessoa_no_comando";
      return { rows: [], rowCount: 1 };
    }
    if (/insert into cron_jobs/.test(sql)) {
      return { rows: [{ id: "cron-1" }] };
    }
    if (sql.includes("d.fechada_em::text")) {
      return { rows: [{ ...boundary, status: "open", demanda_fechada_em: null }] };
    }
    if (/from conversations/.test(sql)) {
      return { rows: [{ id: CONV, channel_session_id: "canal-1", archived_at: null }] };
    }
    if (/from followup_enrollments/.test(sql) && !/left join ai_agents/.test(sql)) {
      return { rows: [{ current_node_id: NODE, status: enrollmentStatus }] };
    }
    return { rows: [] };
  });

  const pool = { query } as never;
  const completeFollowupTurn = vi.fn(async (_pool: unknown, _input: unknown) => undefined);
  const send = vi.fn(async () => ({ ok: true }));
  const deps = {
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    crmCfg: {},
    llmCfg: {},
    knobs: {},
    clock: () => AGORA,
    channel: () => ({ send }),
    completeFollowupTurn,
  } as never;

  const job: JobRow = {
    id: "job-1",
    organization_id: ORG,
    contact_id: CONTACT,
    kind: "followup_turn",
    source_event_id: null,
    payload: {
      followup_enrollment_id: ENR,
      node_id: NODE,
      source_step_key: `${NODE}:1`,
      purpose: "send_message",
      fixed_body: "Oi, tudo bem?",
      service_boundary: boundary,
    },
    status: "running",
    priority: 0,
    run_after: AGORA,
    attempts: 1,
    max_attempts: 3,
    last_error: null,
    locked_by: "w1",
    locked_at: AGORA,
    created_at: AGORA,
  } as JobRow;

  await createFollowupTurnHandler(deps)(job, pool, { workerId: "w1" });

  expect(send).not.toHaveBeenCalled();

  if (cancelReasonFromSql !== null) {
    return { estado: "cancelada" as const, reason: cancelReasonFromSql };
  }
  const chamada = completeFollowupTurn.mock.calls[0]?.[1] as
    | { result: { kind: "deferred"; until: Date; reason: string } | { kind: "skipped"; reason: string } }
    | undefined;
  expect(chamada, `worker não devolveu desfecho para ${politica}/${motivo}`).toBeDefined();
  return chamada!.result.kind === "deferred"
    ? { estado: "adiada" as const, until: chamada!.result.until, reason: chamada!.result.reason }
    : { estado: "cancelada" as const, reason: chamada!.result.reason };
}

describe("decidirDesfechoDoVeto · regra pura única (#7434)", () => {
  it.each(TABELA_COMPLETA)(
    "política=$politica + motivo=$motivo → $esperado.estado ($esperado.reason)",
    ({ politica, motivo, esperado }) => {
      const res = decidirDesfechoDoVeto({ motivo, politica, agora: AGORA });
      const normalizado =
        res.kind === "deferred"
          ? { estado: "adiada" as const, until: res.until, reason: res.reason }
          : { estado: "cancelada" as const, reason: res.reason };
      expect(normalizado).toEqual(esperado);
    },
  );

  it("motivoDoHandoff segue a mesma precedência de decidirElegibilidade", () => {
    expect(
      motivoDoHandoff({ forceHuman: true, aiOptOut: true, conversaSilenciada: true, contatoInterno: true }),
    ).toBe("force_human");
    expect(
      motivoDoHandoff({ forceHuman: false, aiOptOut: true, conversaSilenciada: true, contatoInterno: true }),
    ).toBe("ai_opt_out");
    expect(
      motivoDoHandoff({ forceHuman: false, aiOptOut: false, conversaSilenciada: true, contatoInterno: true }),
    ).toBe("conversa_silenciada");
    expect(
      motivoDoHandoff({ forceHuman: false, aiOptOut: false, conversaSilenciada: false, contatoInterno: true }),
    ).toBe("contato_interno");
    expect(
      motivoDoHandoff({ forceHuman: false, aiOptOut: false, conversaSilenciada: false, contatoInterno: false }),
    ).toBeNull();
  });
});

describe("paridade cron × worker na mesma tabela de (política, motivo) (#7434)", () => {
  it.each(TABELA_PARIDADE)(
    "política=$politica + motivo=$motivo → cron e worker chegam ao mesmo estado da inscrição",
    async ({ politica, motivo, esperado }) => {
      const noCron = await rodarNoCron(politica, motivo);
      const noWorker = await rodarNoWorker(politica, motivo);

      expect(noCron).toEqual(esperado);
      expect(noWorker).toEqual(esperado);
      expect(noWorker).toEqual(noCron);
    },
  );

  it("trava a escolha de `allow`: com pessoa no comando adia até o fim do silêncio finito nos dois caminhos (nunca cancela)", async () => {
    const fim5Min = "2026-12-30T12:05:00.000Z";
    const noCron = await rodarNoCron("allow", "conversa_silenciada", fim5Min);
    const noWorker = await rodarNoWorker("allow", "conversa_silenciada", fim5Min);

    expect(noCron).toEqual({ estado: "adiada", until: new Date(fim5Min), reason: "pessoa_no_comando" });
    expect(noWorker).toEqual(noCron);
  });

  it("aplicarPessoaNoComandoAoTurno não adia `ai_opt_out` nem `contato_interno` sob `pause`", async () => {
    for (const flag of ["ai_opt_out", "contato_interno"] as const) {
      const pool = {
        query: vi.fn(async (sql: string) => {
          if (/as handoff/.test(sql)) return { rows: [{ handoff: true }] };
          if (/v\.assignee_kind,\s*v\.metadata/.test(sql)) {
            return { rows: [{ assignee_kind: "ai", metadata: {} }] };
          }
          return {
            rows: [
              {
                status: "active",
                current_node_id: NODE,
                steps_taken: 1,
                handoff_policy: "pause",
                send_when_assigned: false,
                force_human: false,
                ai_opt_out: flag === "ai_opt_out",
                contato_interno: flag === "contato_interno",
                conversa_silenciada: false,
                fim_do_silencio_ms: null,
              },
            ],
          };
        }),
      } as never;
      const res = await aplicarPessoaNoComandoAoTurno(
        pool,
        { organizationId: ORG, enrollmentId: ENR, nodeId: NODE, contactId: CONTACT, passoDeTexto: true },
        AGORA,
      );
      expect(res, `${flag} com pause não pode retornar adiada`).toBeNull();
    }
  });

  it("conversa_de_humano sem silêncio veta no turno e lê ai_com_dono com lerModoIaComDono (#7495)", async () => {
    for (const metadata of [{}, { ai_com_dono: "true" }, { ai_com_dono: 1 }, { ai_com_dono: "sim" }]) {
      const pool = {
        query: vi.fn(async (sql: string) => {
          if (/as handoff/.test(sql)) return { rows: [{ handoff: false }] };
          if (/v\.assignee_kind,\s*v\.metadata/.test(sql)) {
            return { rows: [{ assignee_kind: "user", metadata }] };
          }
          return {
            rows: [
              {
                status: "active",
                current_node_id: NODE,
                steps_taken: 1,
                handoff_policy: "pause",
                send_when_assigned: false,
                force_human: false,
                ai_opt_out: false,
                contato_interno: false,
                conversa_silenciada: false,
                fim_do_silencio_ms: null,
              },
            ],
          };
        }),
      } as never;
      expect(await conversaDeHumanoNoFollowup(pool, ORG, CONTACT)).toBe(true);
      const res = await aplicarPessoaNoComandoAoTurno(
        pool,
        { organizationId: ORG, enrollmentId: ENR, nodeId: NODE, contactId: CONTACT, passoDeTexto: true },
        AGORA,
      );
      expect(res).toEqual({ kind: "adiada", ate: TETO });
    }

    const poolComIa = {
      query: vi.fn(async () => ({
        rows: [{ assignee_kind: "user", metadata: { ai_com_dono: true } }],
      })),
    } as never;
    expect(await conversaDeHumanoNoFollowup(poolComIa, ORG, CONTACT)).toBe(false);
  });
});
