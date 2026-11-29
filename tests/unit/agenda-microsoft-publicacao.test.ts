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
  status: "confirmed",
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
              token_expires_at: "2026-11-30T20:00:00Z",
            },
            error: null,
          };
        if (tabela === "calendar_appointment_outlook" && operacao === "update") return { data: vinculo, error: null };
        return { data: null, error: null };
      };
      const elo: Record<string, unknown> = {};
      for (const m of ["select", "eq", "or"]) elo[m] = () => elo;
      for (const m of ["update", "upsert", "delete"])
        elo[m] = (valores?: Record<string, unknown>) => {
          operacao = m;
          escritas.push({ tabela, operacao: m, valores });
          return elo;
        };
      elo.single = async () => fim();
      elo.maybeSingle = async () => fim();
      elo.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(ok);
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
  rpc.mockClear();
  emitir.mockClear();
});

describe("publicarNoOutlook", () => {
  it("cria o evento, guarda o vínculo e tira o espelho dele", async () => {
    const buscar = vi.fn(async () => http(201, evento("2026-11-30T11:00:00", "2026-11-30T12:00:00")));
    await expect(rodar(buscar)).resolves.toBe("processado");
    expect(buscar).toHaveBeenCalledTimes(1);
    expect(ultimoVinculo()).toMatchObject({ event_id: "ev", ical_uid: "ical", state: "synced", claim_until: null });
    expect(escritas).toContainEqual(expect.objectContaining({ tabela: "calendar_external_events", operacao: "delete" }));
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
