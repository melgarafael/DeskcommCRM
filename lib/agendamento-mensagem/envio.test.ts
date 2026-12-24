// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/cron/mensagens-agendadas/route";
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: vi.fn(() => true) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: vi.fn(async () => ({ conversation_id: "conversation-1" })),
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: vi.fn() }));

let appointment: Record<string, unknown>;
let sessionError: { message: string; code: string } | null;
let sessionStatus: string | null;
let updates: Array<Record<string, unknown>>;
let sessionFilters: Array<[string, unknown]>;
let afterCandidateSelection: (() => void | Promise<void>) | null;

function admin() {
  return {
    from(table: string) {
      if (table === "conversations") {
        // A escolha da conversa conectada lê as conversas do contato (com a sessão embutida).
        const query = {
          select: () => query,
          eq: (column: string, value: unknown) => {
            sessionFilters.push([column, value]);
            return query;
          },
          then(resolve: (value: unknown) => unknown) {
            const linhas = [
              {
                id: "conv-1",
                channel_session_id: "session-1",
                last_inbound_at: null,
                created_at: null,
                channel_sessions: { status: sessionStatus },
              },
            ];
            return Promise.resolve({ data: sessionError ? null : linhas, error: sessionError }).then(resolve);
          },
        };
        return query;
      }
      if (table === "user_organizations" || table === "channel_sessions") {
        const query = {
          select: () => query,
          eq: (column: string, value: unknown) => {
            // A sessão original é lida antes das conversas: os filtros dela também contam.
            if (table === "channel_sessions") sessionFilters.push([column, value]);
            return query;
          },
          is: () => query,
          maybeSingle: async () =>
            table === "user_organizations"
              ? { data: { role: "agent" }, error: null }
              : {
                  data: sessionError ? null : sessionStatus ? { status: sessionStatus } : null,
                  error: sessionError,
                },
        };
        return query;
      }
      if (table === "mensagens_agendadas_envios") {
        return { insert: async () => ({ error: null }) };
      }
      if (table !== "mensagens_agendadas") throw new Error(`Unexpected table: ${table}`);
      let patch: Record<string, unknown> | null = null;
      const filters: Record<string, unknown> = {};
      const upperBounds: Array<[string, string]> = [];
      const query = {
        select: () => query,
        update: (values: Record<string, unknown>) => {
          patch = values;
          return query;
        },
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          return query;
        },
        lte: (column: string, value: string) => {
          upperBounds.push([column, value]);
          return query;
        },
        order: () => query,
        limit: () => query,
        or: () => query,
        then(resolve: (value: unknown) => unknown) {
          if (
            appointment.status !== "agendada" ||
            upperBounds.some(([column, value]) => Date.parse(String(appointment[column])) > Date.parse(value))
          )
            return Promise.resolve({ data: [], error: null }).then(resolve);
          if (patch) {
            const claiming = typeof patch.claimed_until === "string";
            if (
              claiming &&
              appointment.claimed_until &&
              new Date(String(appointment.claimed_until)) >= new Date()
            ) {
              return Promise.resolve({ data: [], error: null }).then(resolve);
            }
            if (filters.id !== appointment.id) throw new Error("Unexpected appointment id");
            updates.push(patch);
            Object.assign(appointment, patch);
          }
          const result = { data: [{ ...appointment }], error: null };
          if (!patch && afterCandidateSelection) {
            const after = afterCandidateSelection;
            afterCandidateSelection = null;
            return Promise.resolve(after()).then(() => result).then(resolve);
          }
          return Promise.resolve(result).then(resolve);
        },
      };
      return query;
    },
  };
}

function tick() {
  return GET(new NextRequest("http://localhost/api/v1/cron/mensagens-agendadas"));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T12:00:00.000Z"));
  appointment = {
    id: "scheduled-1",
    organization_id: "org-1",
    organizations: { status: "active" },
    contact_id: "contact-1",
    conversation_id: "conv-1",
    channel_session_id: "session-1",
    created_by_user_id: "user-1",
    body: "Scheduled text",
    scheduled_at: "2026-11-16T11:59:00.000Z",
    se_desconectado: "cancelar",
    status: "agendada",
    claimed_until: null,
  };
  sessionError = null;
  sessionStatus = "WORKING";
  updates = [];
  sessionFilters = [];
  afterCandidateSelection = null;
  vi.mocked(autorizaCron).mockReturnValue(true);
  vi.mocked(createAdminClient).mockReturnValue(admin() as never);
  vi.mocked(sendMessageHandler).mockResolvedValue({ id: "message-1", status: "sent" } as never);
});

afterEach(() => vi.useRealTimers());

describe("claiming a previously selected schedule", () => {
  it("leaves a message pending if it was rescheduled for tomorrow before the claim", async () => {
    const tomorrow = "2026-11-17T11:59:00.000Z";
    afterCandidateSelection = () => {
      appointment.scheduled_at = tomorrow;
    };

    const response = await tick();

    expect(await response.json()).toMatchObject({ data: { processadas: 0, encaminhadas: 0 } });
    expect(appointment).toMatchObject({ status: "agendada", claimed_until: null, scheduled_at: tomorrow });
    expect(sendMessageHandler).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(tomorrow));
    expect((await tick()).status).toBe(200);
    expect(sendMessageHandler).toHaveBeenCalledOnce();
  });

  it("does not send tomorrow's occurrence after another worker advances the same series", async () => {
    Object.assign(appointment, {
      recorrencia: "diaria",
      inicio_local: "2026-11-16T11:59",
      tz: "UTC",
    });
    const tomorrow = "2026-11-17T11:59:00.000Z";
    afterCandidateSelection = async () => {
      const response = await tick();
      expect(await response.json()).toMatchObject({ data: { processadas: 1, encaminhadas: 1 } });
    };

    const response = await tick();

    expect(await response.json()).toMatchObject({ data: { processadas: 0, encaminhadas: 0 } });
    expect(appointment).toMatchObject({ status: "agendada", claimed_until: null, scheduled_at: tomorrow });
    expect(sendMessageHandler).toHaveBeenCalledOnce();
    expect(audit).toHaveBeenCalledOnce();

    vi.setSystemTime(new Date(tomorrow));
    expect((await tick()).status).toBe(200);
    expect(sendMessageHandler).toHaveBeenCalledTimes(2);
    expect(appointment.scheduled_at).toBe("2026-11-18T11:59:00.000Z");
  });
});

describe("daily messages when Santiago skips midnight", () => {
  it.each([
    // The old conversion put September 6 at 23:30 on September 5. Do not send it again at 01:30.
    ["2026-09-06T03:30:00+00:00", "2026-09-07T03:30:00.000Z"],
    // A delayed September 5 send processed at the same instant must keep September 6.
    ["2026-09-05T04:30:00+00:00", "2026-09-06T04:30:00.000Z"],
  ])("advances from the stored occurrence %s to %s", async (scheduledAt, next) => {
    vi.setSystemTime(new Date("2026-09-06T03:30:00Z"));
    Object.assign(appointment, {
      tz: "America/Santiago",
      inicio_local: "2026-09-05T00:30",
      recorrencia: "diaria",
      scheduled_at: scheduledAt,
    });

    expect((await tick()).status).toBe(200);
    expect(sendMessageHandler).toHaveBeenCalledOnce();
    expect(appointment).toMatchObject({ status: "agendada", scheduled_at: next });
  });
});

describe("scheduled messages and connection lookup failures", () => {
  it.each(["cancelar", "esperar"])(
    "keeps %s pending on a failed lookup and dispatches after recovery",
    async (policy) => {
      appointment.se_desconectado = policy;
      sessionError = { code: "57014", message: "statement timeout" };
      await expect(tick()).rejects.toThrow("statement timeout");
      expect(appointment.status).toBe("agendada");
      expect(updates.some((u) => "status" in u)).toBe(false);
      expect(sendMessageHandler).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
      // A leitura que falha é a da sessão original, filtrada pela organização.
      expect(sessionFilters).toEqual([
        ["id", "session-1"],
        ["organization_id", "org-1"],
      ]);

      sessionError = null;
      vi.setSystemTime(new Date("2026-11-16T12:05:01.000Z"));
      const response = await tick();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: { encaminhadas: 1, canceladas: 0 } });
      expect(appointment).toMatchObject({ status: "encaminhada", message_id: "message-1" });
      expect(sendMessageHandler).toHaveBeenCalledOnce();
      expect(audit).toHaveBeenCalledOnce();
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({ action: "scheduled_message.dispatched" }),
      );
    },
  );

  it("still cancels a confirmed disconnected session under the cancel policy", async () => {
    sessionStatus = "STOPPED";
    expect((await tick()).status).toBe(200);
    expect(appointment).toMatchObject({ status: "cancelada", motivo: "numero_desconectado" });
    expect(sendMessageHandler).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "scheduled_message.cancelled" }),
    );
  });

  it("still waits for a confirmed disconnected session under the wait policy", async () => {
    appointment.se_desconectado = "esperar";
    sessionStatus = "STOPPED";
    const response = await tick();
    expect(await response.json()).toMatchObject({ data: { esperando: 1, canceladas: 0 } });
    expect(appointment).toMatchObject({ status: "agendada", claimed_until: null });
    expect(sendMessageHandler).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("still treats an absent session as disconnected", async () => {
    sessionStatus = null;
    await tick();
    expect(appointment).toMatchObject({ status: "cancelada", motivo: "numero_desconectado" });
  });

  it("preserves the cron authorization refusal", async () => {
    vi.mocked(autorizaCron).mockReturnValue(false);
    expect((await tick()).status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });
});

describe("a mensagem agendada com anexo (#5980)", () => {
  /** O input que chegou ao handler no último envio. */
  function entradaDoHandler() {
    return vi.mocked(sendMessageHandler).mock.calls[0]![2];
  }

  it("manda o caminho gravado e o tipo que sai do mime, sem segundo caminho de envio", async () => {
    appointment.media_storage_path = "org-1/conv-1/out-abc.pdf";
    appointment.media_filename = "orcamento.pdf";
    appointment.media_mime = "application/pdf";
    appointment.media_size_bytes = 1200;
    appointment.body = "Segue o orçamento.";

    expect((await tick()).status).toBe(200);

    expect(entradaDoHandler()).toMatchObject({
      type: "document",
      body: "Segue o orçamento.",
      media_storage_path: "org-1/conv-1/out-abc.pdf",
      media_filename: "orcamento.pdf",
      media_mime: "application/pdf",
      media_size_bytes: 1200,
    });
    expect(appointment).toMatchObject({ status: "encaminhada" });
  });

  it("a imagem sai como imagem, e a legenda vazia NÃO vira corpo vazio", async () => {
    appointment.media_storage_path = "org-1/conv-1/out-def.png";
    appointment.media_mime = "image/png";
    appointment.body = "";

    await tick();

    const entrada = entradaDoHandler();
    expect(entrada.type).toBe("image");
    expect(entrada).not.toHaveProperty("body");
    expect(entrada.media_storage_path).toBe("org-1/conv-1/out-def.png");
  });

  it("mime fora da allowlist sai como documento em vez de virar texto", async () => {
    appointment.media_storage_path = "org-1/conv-1/out-ghi.bin";
    appointment.media_mime = "application/x-inexistente";
    appointment.body = "";

    await tick();

    expect(entradaDoHandler().type).toBe("document");
  });

  it("sem anexo continua sendo texto, com o corpo inteiro", async () => {
    await tick();

    expect(entradaDoHandler()).toMatchObject({ type: "text", body: "Scheduled text" });
    expect(entradaDoHandler()).not.toHaveProperty("media_storage_path");
  });
});
