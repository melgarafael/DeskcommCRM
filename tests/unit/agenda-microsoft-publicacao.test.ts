/**
 * A rotina que leva um compromisso ao Outlook e traz a mudança de volta (#1754).
 * O que ela NUNCA pode fazer: cancelar por dúvida, ou escrever sem permissão.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const emitir = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/agenda/google/mudanca-vinda-do-google", () => ({ emitirMudancaVindaDoGoogle: emitir }));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: vi.fn(async () => "token"),
  encryptWebhookSecret: vi.fn(async () => "\\x00"),
}));

import type { AppDaMicrosoft } from "@/lib/agenda/microsoft/config";
import { assinaturaDoCompromisso } from "@/lib/agenda/microsoft/escrita";
import { decisaoDaEscolha, publicarNoOutlook } from "@/lib/agenda/microsoft/publicacao";

const AGORA = new Date("2026-11-30T09:00:00Z");
const app: AppDaMicrosoft = { clientId: "i", clientSecret: "s", tenant: "common", redirectUri: "https://x/cb" };
const item = {
  organization_id: "org",
  appointment_id: "ap",
  user_id: "dono",
  connection_id: "con",
  external_calendar_id: "agenda",
};
const compromisso = {
  id: "ap",
  title: "Reunião",
  description: null,
  starts_at: "2026-11-30T11:00:00Z",
  ends_at: "2026-11-30T12:00:00Z",
  time_zone: "America/Sao_Paulo",
  status: "confirmed" as string,
  updated_at: "2026-11-30T08:00:00.123456+00:00",
  revision: 3,
  owner_user_id: "dono",
  contact_id: null,
  guest_email: "convidado@exemplo.test",
  team_guest_user_ids: [],
  location_kind: "in_person",
  location_details: null,
  meeting_url: null,
};
const assinatura = assinaturaDoCompromisso({
  titulo: "Reunião",
  descricao: null,
  inicio: compromisso.starts_at,
  fim: compromisso.ends_at,
  situacao: "confirmed",
  local: null,
  emailDoConvidado: compromisso.guest_email,
  equipe: [],
});
const vinculoVazio = {
  connection_id: "con",
  external_calendar_id: "agenda",
  transaction_id: "tx",
  event_id: null,
  ical_uid: null,
  base_starts_at: null,
  base_ends_at: null,
  base_text_hash: null,
  base_guest_hash: null,
  state: "pending",
  resolution: null,
};
const sincronizado = {
  ...vinculoVazio,
  event_id: "ev",
  base_starts_at: compromisso.starts_at,
  base_ends_at: compromisso.ends_at,
  base_text_hash: assinatura.texto,
  base_guest_hash: assinatura.convidados,
  state: "synced",
};

let vinculo: Record<string, unknown>;
let escopos: string[];
let escritas: Array<{ tabela: string; operacao: string; valores?: Record<string, unknown> }>;
const rpc = vi.fn(async () => ({ data: { applied: true }, error: null }));

let failNextLinkWrite = false;
let expiredAccess = false;
let failReconnectMarker = false;
let linkFilters: Record<string, unknown> = {};
function db() {
  return {
    rpc,
    from: (tabela: string) => {
      let operacao = "select";
      const fim = () => {
        if (tabela === "calendar_appointments") return { data: compromisso, error: null };
        if (tabela === "calendar_connections")
          return {
            data: {
              id: "con",
              organization_id: "org",
              user_id: "dono",
              scopes: escopos,
              oauth_access_token_encrypted: "\\x01",
              oauth_refresh_token_encrypted: null,
              token_expires_at: expiredAccess ? "2026-11-30T08:00:00Z" : "2026-11-30T20:00:00Z",
            },
            error: null,
          };
        if (tabela === "calendar_appointment_outlook" && operacao === "update") return { data: vinculo, error: null };
        return { data: null, error: null };
      };
      const elo: Record<string, unknown> = {};
      const equalities: Record<string, unknown> = {};
      for (const m of ["select", "neq", "or"]) elo[m] = () => elo;
      for (const m of ["eq", "is"]) elo[m] = (column: string, value: unknown) => {
        equalities[column] = value;
        return elo;
      };
      for (const m of ["update", "upsert", "delete"])
        elo[m] = (valores?: Record<string, unknown>) => {
          operacao = m;
          escritas.push({ tabela, operacao: m, valores });
          return elo;
        };
      elo.single = async () => fim();
      elo.maybeSingle = async () => fim();
      elo.then = (ok: (r: unknown) => unknown) => {
        if (tabela === "calendar_connections" && operacao === "update" && failReconnectMarker) {
          return Promise.resolve({ data: null, error: { code: "57014", message: "query canceled" } }).then(ok);
        }
        if (tabela === "calendar_appointments" && operacao === "update") {
          linkFilters = equalities;
          if (failNextLinkWrite) {
            failNextLinkWrite = false;
            return Promise.resolve({ data: null, error: { code: "57014", message: "query canceled" } }).then(ok);
          }
        }
        return Promise.resolve({ data: null, error: null }).then(ok);
      };
      return elo;
    },
  } as never;
}

const http = (status: number, corpo: unknown = {}) =>
  ({ ok: status < 300, status, json: async () => corpo }) as unknown as Response;
const evento = (inicio: string, fim: string) => ({
  id: "ev",
  iCalUId: "ical",
  start: { dateTime: inicio },
  end: { dateTime: fim },
});
const rodar = (buscar: unknown) =>
  publicarNoOutlook(db(), app, item, { agora: AGORA, buscar: buscar as typeof fetch });
const ultimoVinculo = () =>
  escritas.filter((e) => e.tabela === "calendar_appointment_outlook" && e.operacao === "update").at(-1)!.valores!;

beforeEach(() => {
  vinculo = { ...vinculoVazio };
  escopos = ["Calendars.ReadWrite"];
  escritas = [];
  failNextLinkWrite = false;
  expiredAccess = false;
  failReconnectMarker = false;
  linkFilters = {};
  rpc.mockClear();
  emitir.mockClear();
});

describe("publicarNoOutlook", () => {
  it.each([false, true])("releases and backs off the appointment even when marking the connection for reconnection fails (%s)", async (falharReconexao) => {
    expiredAccess = true;
    failReconnectMarker = falharReconexao;
    const buscar = vi.fn();
    await expect(rodar(buscar)).resolves.toBe("falha");
    expect(buscar).not.toHaveBeenCalled();
    expect(escritas).toContainEqual({
      tabela: "calendar_connections",
      operacao: "update",
      valores: expect.objectContaining({ status: "token_expired" }),
    });
    expect(ultimoVinculo()).toMatchObject({
      claim_until: null,
      next_attempt_at: "2026-11-30T09:15:00.000Z",
      last_error: expect.any(String),
    });
  });

  it("cria o evento, guarda o vínculo e tira o espelho dele", async () => {
    const buscar = vi.fn(async () => http(201, evento("2026-11-30T11:00:00", "2026-11-30T12:00:00")));
    await expect(rodar(buscar)).resolves.toBe("processado");
    expect(buscar).toHaveBeenCalledTimes(1);
    expect(ultimoVinculo()).toMatchObject({ event_id: "ev", ical_uid: "ical", state: "synced", claim_until: null });
    expect(escritas).toContainEqual(expect.objectContaining({ tabela: "calendar_external_events", operacao: "delete" }));
  });

  it("antes de pedir a criação, grava a chave e o que vai ser enviado", async () => {
    const buscar = vi.fn(async () => {
      expect(ultimoVinculo()).toMatchObject({
        transaction_id: "tx",
        event_id: null,
        base_starts_at: compromisso.starts_at,
        base_text_hash: assinatura.texto,
      });
      return http(503);
    });
    await expect(rodar(buscar)).resolves.toBe("falha");
    expect(buscar).toHaveBeenCalledTimes(1);
  });

  const semResposta = { ...sincronizado, event_id: null, state: "pending" };
  const naAgenda = {
    value: [
      { ...evento("2026-11-30T09:00:00", "2026-11-30T10:00:00"), id: "outro", transactionId: "alheia" },
      { ...evento("2026-11-30T11:00:00", "2026-11-30T12:00:00"), transactionId: "tx" },
    ],
  };
  const chamadas = (buscar: ReturnType<typeof vi.fn>) =>
    buscar.mock.calls.map(([url, o]) => `${(o as RequestInit).method} ${String(url).split("?")[0]!.split("/v1.0")[1]}`);

  it("resposta perdida: adota o evento que já existe, sem criar outro", async () => {
    vinculo = { ...semResposta };
    const buscar = vi.fn(async (url: string) =>
      url.includes("calendarView")
        ? http(200, naAgenda)
        : http(200, evento("2026-11-30T11:00:00", "2026-11-30T12:00:00")),
    );
    await expect(rodar(buscar)).resolves.toBe("inalterado");
    expect(chamadas(buscar)).toEqual(["GET /me/calendars/agenda/calendarView", "GET /me/events/ev"]);
    expect(escritas).toContainEqual(
      expect.objectContaining({ operacao: "update", valores: { event_id: "ev", ical_uid: "ical" } }),
    );
  });

  it("cancelado no CRM depois da resposta perdida: o evento órfão é apagado", async () => {
    vinculo = { ...semResposta };
    compromisso.status = "cancelled";
    try {
      const buscar = vi.fn(async (url: string, o: RequestInit) =>
        o.method === "DELETE"
          ? http(204)
          : url.includes("calendarView")
            ? http(200, naAgenda)
            : http(200, evento("2026-11-30T11:00:00", "2026-11-30T12:00:00")),
      );
      await expect(rodar(buscar)).resolves.toBe("processado");
      expect(chamadas(buscar).at(-1)).toBe("DELETE /me/events/ev");
      expect(ultimoVinculo()).toMatchObject({ state: "removed" });
    } finally {
      compromisso.status = "confirmed";
    }
  });

  it("não achou o evento: pede de novo com a MESMA chave", async () => {
    vinculo = { ...semResposta };
    const buscar = vi.fn(async (_url: string, o: RequestInit) =>
      o.method === "POST"
        ? http(201, evento("2026-11-30T11:00:00", "2026-11-30T12:00:00"))
        : http(200, { value: [] }),
    );
    await expect(rodar(buscar)).resolves.toBe("processado");
    expect(JSON.parse(String(buscar.mock.calls[1]![1].body)).transactionId).toBe("tx");
  });

  it("a busca do órfão falhou: não cria às cegas", async () => {
    vinculo = { ...semResposta };
    const buscar = vi.fn(async () => http(500));
    await expect(rodar(buscar)).resolves.toBe("falha");
    expect(buscar).toHaveBeenCalledTimes(1);
  });

  it("os dois lados voltaram a concordar: o conflito se desfaz", async () => {
    vinculo = { ...sincronizado, state: "conflict" };
    const buscar = vi.fn(async () => http(200, evento("2026-11-30T11:00:00", "2026-11-30T12:00:00")));
    await expect(rodar(buscar)).resolves.toBe("inalterado");
    expect(ultimoVinculo()).toMatchObject({
      state: "synced",
      conflict_details: null,
      appointment_seen_at: compromisso.updated_at,
    });
  });

  it("sem permissão de escrita, nada vai à Microsoft", async () => {
    escopos = ["Calendars.Read"];
    const buscar = vi.fn();
    await expect(rodar(buscar)).resolves.toBe("falha");
    expect(buscar).not.toHaveBeenCalled();
    expect(ultimoVinculo().last_error).toContain("Reconecte");
  });

  it("remarcado no Outlook: aplica pelo banco e avisa quem escuta", async () => {
    vinculo = { ...sincronizado };
    const buscar = vi.fn(async () => http(200, evento("2026-11-30T15:00:00.0000000", "2026-11-30T16:00:00.0000000")));
    await expect(rodar(buscar)).resolves.toBe("processado");
    expect(rpc).toHaveBeenCalledWith("fn_microsoft_appointment_apply", {
      p_org: "org",
      p_id: "ap",
      p_revision: 3,
      p_cancel: false,
      p_start: "2026-11-30T15:00:00.000Z",
      p_end: "2026-11-30T16:00:00.000Z",
    });
    expect(emitir).toHaveBeenCalledTimes(1);
  });

  it.each([500, 403, 429])("o Outlook respondeu %i: NÃO cancela nada", async (status) => {
    vinculo = { ...sincronizado };
    await expect(rodar(vi.fn(async () => http(status)))).resolves.toBe("falha");
    expect(rpc).not.toHaveBeenCalled();
    expect(ultimoVinculo()).not.toHaveProperty("state");
  });

  it("evento sem horário legível não vira cancelamento", async () => {
    vinculo = { ...sincronizado };
    await expect(rodar(vi.fn(async () => http(200, { id: "ev" })))).resolves.toBe("falha");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("horário ocupado no CRM vira conflito, sem sobrescrever", async () => {
    vinculo = { ...sincronizado };
    rpc.mockResolvedValueOnce({ data: { overlap: true } as never, error: null });
    const buscar = vi.fn(async () => http(200, evento("2026-11-30T15:00:00", "2026-11-30T16:00:00")));
    await expect(rodar(buscar)).resolves.toBe("conflito");
    expect(ultimoVinculo()).toMatchObject({ state: "conflict", conflict_details: { motivo: "horario_ocupado" } });
    expect(emitir).not.toHaveBeenCalled();
  });

  it("nada mudou: só lê", async () => {
    vinculo = { ...sincronizado };
    const buscar = vi.fn(async () => http(200, evento("2026-11-30T11:00:00", "2026-11-30T12:00:00")));
    await expect(rodar(buscar)).resolves.toBe("inalterado");
    expect(buscar).toHaveBeenCalledTimes(1);
  });
});

describe("a escolha diante do conflito", () => {
  const crm = { inicio: "a", fim: "b", situacao: "confirmed" as const, texto: "t", convidados: "c" };
  it("ficar com o CRM recria o que foi excluído; ficar com o Outlook cancela", () => {
    expect(decisaoDaEscolha("crm", crm, null).acao).toBe("criar");
    expect(decisaoDaEscolha("outlook", crm, null).acao).toBe("aplicar_cancelamento");
  });
  it("cancelado no CRM: manter o CRM remove; manter o Outlook só solta o vínculo", () => {
    const cancelado = { ...crm, situacao: "cancelled" as const };
    expect(decisaoDaEscolha("crm", cancelado, { inicio: "x", fim: "y" }).acao).toBe("remover");
    expect(decisaoDaEscolha("outlook", cancelado, { inicio: "x", fim: "y" }).acao).toBe("encerrar");
  });
});

describe("link do Teams", () => {
  const LINK = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc/0?context=%7b%7d";
  const comTeams = { ...compromisso, location_kind: "microsoft_teams" };
  const eventoComLink = (joinUrl: unknown) => ({
    ...evento("2026-11-30T11:00:00", "2026-11-30T12:00:00"),
    onlineMeeting: joinUrl === undefined ? null : { joinUrl },
  });
  const noCompromisso = () =>
    escritas.filter((e) => e.tabela === "calendar_appointments" && e.operacao === "update").map((e) => e.valores);
  const rodarComo = async (tipo: Record<string, unknown>, buscar: unknown) => {
    const antes = { ...compromisso };
    Object.assign(compromisso, tipo);
    try {
      return await rodar(buscar);
    } finally {
      Object.assign(compromisso, antes);
    }
  };
  const corpoEnviado = (buscar: ReturnType<typeof vi.fn>) =>
    JSON.parse(String((buscar.mock.calls[0]![1] as RequestInit).body));

  it("pede a reunião junto com o evento e guarda o link devolvido", async () => {
    const buscar = vi.fn(async () => http(201, eventoComLink(LINK)));
    await expect(rodarComo(comTeams, buscar)).resolves.toBe("processado");
    expect(corpoEnviado(buscar)).toMatchObject({ isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness" });
    expect(noCompromisso()).toEqual([
      expect.objectContaining({ meeting_state: "ready", meeting_url: LINK, meeting_last_error: null }),
    ]);
  });

  it("does not lose the Teams link after one database write fails", async () => {
    const remote = { ...eventoComLink(LINK), transactionId: "tx" };
    const buscar = vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === "POST") return http(201, remote);
      if (url.includes("calendarView")) return http(200, { value: [remote] });
      return http(200, remote);
    });
    failNextLinkWrite = true;
    await expect(rodarComo(comTeams, buscar)).resolves.toBe("falha");
    expect(ultimoVinculo().next_attempt_at).toBe("2026-11-30T09:15:00.000Z");
    for (const write of escritas) {
      if (write.tabela === "calendar_appointment_outlook" && write.operacao === "update") {
        Object.assign(vinculo, write.valores);
      }
    }
    escritas = [];
    await rodarComo(comTeams, buscar);
    expect(noCompromisso()).toEqual([expect.objectContaining({ meeting_state: "ready", meeting_url: LINK })]);
    expect(ultimoVinculo()).toMatchObject({ state: "synced" });
    expect(buscar.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "GET", "GET"]);
  });

  it("recovers an already synced Teams link from the regular event read", async () => {
    vinculo = { ...sincronizado };
    const buscar = vi.fn(async (_url: string, _init: RequestInit) => http(200, eventoComLink(LINK)));

    await rodarComo(comTeams, buscar);

    expect(buscar.mock.calls.map(([, init]) => init.method)).toEqual(["GET"]);
    expect(noCompromisso()).toEqual([expect.objectContaining({ meeting_state: "ready", meeting_url: LINK })]);
    expect(linkFilters).toMatchObject({
      owner_user_id: item.user_id, location_kind: "microsoft_teams", meeting_url: null,
    });
  });

  it("keeps an existing local link on a regular read", async () => {
    vinculo = { ...sincronizado };
    const buscar = vi.fn(async () => http(200, eventoComLink(LINK)));

    await rodarComo({ ...comTeams, meeting_url: "https://teams.live.com/meet/existing" }, buscar);

    expect(noCompromisso()).toEqual([]);
  });

  it("o link não vira o local do evento (senão ele seria reescrito a cada volta)", async () => {
    const buscar = vi.fn(async () => http(201, eventoComLink(LINK)));
    await rodarComo({ ...comTeams, meeting_url: LINK, location_details: "Sala de reunião" }, buscar);
    expect(corpoEnviado(buscar).location).toEqual({ displayName: "Sala de reunião" });
  });

  it("conta sem Teams: o evento nasce sem link e a falha fica registrada", async () => {
    const buscar = vi.fn(async () => http(201, eventoComLink(undefined)));
    await expect(rodarComo(comTeams, buscar)).resolves.toBe("processado");
    expect(noCompromisso()).toEqual([
      expect.objectContaining({ meeting_state: "failed", meeting_url: null, meeting_last_error: "unsupported" }),
    ]);
  });

  it("link de outro endereço não é aceito", async () => {
    const buscar = vi.fn(async () => http(201, eventoComLink("https://exemplo.test/reuniao")));
    await rodarComo(comTeams, buscar);
    expect(noCompromisso()).toEqual([expect.objectContaining({ meeting_state: "failed", meeting_url: null })]);
  });

  it("outros locais não pedem reunião nem mexem no estado do link", async () => {
    const buscar = vi.fn(async () => http(201, eventoComLink(LINK)));
    await expect(rodar(buscar)).resolves.toBe("processado");
    expect(corpoEnviado(buscar)).not.toHaveProperty("isOnlineMeeting");
    expect(noCompromisso()).toEqual([]);
  });

  it("resposta perdida na criação: o link vem do evento adotado", async () => {
    vinculo = { ...sincronizado, event_id: null, state: "pending" };
    const buscar = vi.fn(async (url: string) =>
      url.includes("calendarView")
        ? http(200, { value: [{ ...eventoComLink(LINK), transactionId: "tx" }] })
        : http(200, eventoComLink(LINK)),
    );
    await rodarComo(comTeams, buscar);
    expect(noCompromisso()).toEqual([expect.objectContaining({ meeting_state: "ready", meeting_url: LINK })]);
  });
});
