import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { HandlerCtx } from "@/lib/api/handlers/types";

const { horariosLivresDaOrg } = vi.hoisted(() => ({ horariosLivresDaOrg: vi.fn() }));

vi.mock("@/lib/agenda/consulta", async (original) => {
  const real = await original<typeof import("@/lib/agenda/consulta")>();
  return {
    ...real,
    horariosLivresDaOrg,
    coletaOQueOcupa: vi.fn(async () => ({ ok: true, ocupados: [] })),
  };
});

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: vi.fn(() => true),
}));

const { alterarAgendamentoHandler } = await import("@/app/api/v1/agenda/agendamentos/_handler");

const ORG = "aaaaaaaa-2222-4000-8000-00000000000a";
const AGENDAMENTO = "ffffffff-2222-4000-8000-00000000000f";
const TIPO = "cccccccc-2222-4000-8000-00000000000c";

const INICIO = "2026-11-12T13:00:00.000Z";
const FIM_30 = "2026-11-12T13:30:00.000Z";
const NOVO_INICIO = "2026-11-13T13:00:00.000Z";

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: "bbbbbbbb-2222-4000-8000-00000000000b", role: "manager" },
  requestId: "req-5147-remarcar",
} as unknown as HandlerCtx;

let patchGravado: Record<string, unknown> | null;

/** Cadeia tolerante: todo filtro devolve a si mesma e o `await` devolve a linha. */
function cadeia(linha: Record<string, unknown> | null) {
  const c: Record<string, unknown> = {};
  for (const m of [
    "select",
    "eq",
    "neq",
    "in",
    "is",
    "not",
    "order",
    "limit",
    "gte",
    "lte",
    "lt",
    "gt",
    "update",
    "insert",
    "upsert",
    "delete",
  ]) {
    c[m] = () => c;
  }
  c.maybeSingle = async () => ({ data: linha, error: null });
  c.single = async () => ({ data: linha, error: null });
  c.then = (resolve: (v: unknown) => unknown) => resolve({ data: linha ? [linha] : [], error: null });
  return c;
}

function clienteCom(presenca: "confirmada" | "recusada" | "aguardando" | "sem_resposta") {
  const linha = {
    id: AGENDAMENTO,
    revision: 1,
    event_type_id: TIPO,
    owner_user_id: "dddddddd-2222-4000-8000-00000000000d",
    contact_id: null,
    starts_at: INICIO,
    ends_at: FIM_30,
    status: "confirmed",
    time_zone: "America/Sao_Paulo",
    service_occurrence_id: null,
    service_block: null,
    presence_confirmation: presenca,
    presence_confirmation_at: presenca === "aguardando" || presenca === "sem_resposta" ? null : "2026-11-11T12:00:00.000Z",
  };
  // Tipo com mais de um degrau de lembrete (1440 + 180): o reset não depende do
  // número de degraus, mas o cenário é o caso real que reenvia botões.
  const tipo = {
    id: TIPO,
    duration_minutes: 30,
    service_enabled: false,
    reminder_enabled: true,
    reminder_confirm_presence: true,
    reminder_minutes_before: 1440,
    reminder_extra_offsets_minutes: [180],
  };
  return {
    from: (tabela: string) => {
      if (tabela === "calendar_appointments") return { select: () => cadeia(linha) };
      if (tabela === "calendar_event_types") return { select: () => cadeia(tipo) };
      return { select: () => cadeia(null), insert: () => cadeia(null), update: () => cadeia(null) };
    },
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome !== "fn_appointment_change") return { data: null, error: null };
      patchGravado = args.p_patch as Record<string, unknown>;
      return { data: { ...linha, ...patchGravado, revision: 2 }, error: null };
    },
  } as unknown as SupabaseClient;
}

beforeEach(() => {
  patchGravado = null;
  horariosLivresDaOrg.mockReset();
  horariosLivresDaOrg.mockResolvedValue({
    ok: true,
    publicouHorarios: true,
    fusoDaRegra: "America/Sao_Paulo",
    slots: [{ inicio: new Date(NOVO_INICIO), fim: new Date(Date.parse(NOVO_INICIO) + 30 * 60_000) }],
  });
});

describe("#5147 — remarcar para outro horário apaga a resposta de presença antiga", () => {
  it.each(["confirmada", "recusada"] as const)(
    "⭐ quem já tinha resposta %s não a herda no horário novo: presence_confirmation volta a sem_resposta",
    async (presenca) => {
      await alterarAgendamentoHandler(clienteCom(presenca), ctx, {
        id: AGENDAMENTO,
        starts_at: NOVO_INICIO,
      });

      expect(patchGravado).not.toBeNull();
      expect(patchGravado).toMatchObject({
        starts_at: NOVO_INICIO,
        presence_confirmation: "sem_resposta",
        presence_confirmation_at: null,
      });
    },
  );

  it("⭐ tipo com mais de um degrau de lembrete também perde a resposta antiga ao remarcar", async () => {
    await alterarAgendamentoHandler(clienteCom("confirmada"), ctx, {
      id: AGENDAMENTO,
      starts_at: NOVO_INICIO,
    });

    expect(patchGravado).toMatchObject({
      starts_at: NOVO_INICIO,
      presence_confirmation: "sem_resposta",
      presence_confirmation_at: null,
    });
  });

  it("PATCH que não remarca (só texto ou duração) NÃO apaga a resposta de presença", async () => {
    await alterarAgendamentoHandler(clienteCom("confirmada"), ctx, {
      id: AGENDAMENTO,
      notes: "cliente confirmou por telefone",
    });

    expect(patchGravado).toMatchObject({ notes: "cliente confirmou por telefone" });
    expect(patchGravado).not.toHaveProperty("presence_confirmation");
    expect(patchGravado).not.toHaveProperty("presence_confirmation_at");
  });

  it("remarcar para o MESMO instante com duração nova não é troca de horário e preserva a resposta", async () => {
    await alterarAgendamentoHandler(clienteCom("confirmada"), ctx, {
      id: AGENDAMENTO,
      starts_at: INICIO,
      duration_minutes: 45,
    });

    expect(patchGravado).toMatchObject({ ends_at: "2026-11-12T13:45:00.000Z" });
    expect(patchGravado).not.toHaveProperty("presence_confirmation");
    expect(patchGravado).not.toHaveProperty("presence_confirmation_at");
  });
});
