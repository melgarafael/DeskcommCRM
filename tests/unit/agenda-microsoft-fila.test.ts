/**
 * A ordem da rodada (#1754): mudança não espera atrás de releitura, e releitura
 * não custa um pedido por compromisso.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: vi.fn(async () => "token"),
  encryptWebhookSecret: vi.fn(async () => "\\x00"),
}));

import type { AppDaMicrosoft } from "@/lib/agenda/microsoft/config";
import { LOTE_INDIVIDUAL, publicarPendentes, type LinhaDaFila } from "@/lib/agenda/microsoft/fila";
import type { Desfecho } from "@/lib/agenda/microsoft/publicacao";

const AGORA = new Date("2026-11-30T09:00:00Z");
const app: AppDaMicrosoft = { clientId: "i", clientSecret: "s", tenant: "common", redirectUri: "https://x/cb" };
const linha = (n: number, extra: Partial<LinhaDaFila> = {}): LinhaDaFila => ({
  organization_id: "org",
  appointment_id: `ap${n}`,
  user_id: "dono",
  connection_id: "con",
  external_calendar_id: "agenda",
  state: "synced",
  event_id: `ev${n}`,
  base_starts_at: "2026-12-01T11:00:00+00:00",
  base_ends_at: "2026-12-01T12:00:00+00:00",
  synced_at: "2026-11-30T08:00:00Z",
  ...extra,
});
const noOutlook = (n: number, hora = "11") => ({
  id: `ev${n}`,
  start: { dateTime: `2026-12-01T${hora}:00:00.0000000` },
  end: { dateTime: "2026-12-01T12:00:00.0000000" },
});
const http = (status: number, corpo: unknown = {}) =>
  ({ ok: status < 300, status, json: async () => corpo }) as unknown as Response;

function db(urgentes: LinhaDaFila[], emDia: LinhaDaFila[], falharReconexao = false) {
  const marcacoes: Array<Record<string, unknown>> = [];
  const adiados: Array<{ ids: string[]; quando: string; filtros: string[] }> = [];
  const cliente = {
    from: (tabela: string) => {
      let urgente = false;
      let valores: Record<string, unknown> | null = null;
      let conexaoId = "con";
      let orgId = "org";
      let ids: string[] = [];
      const filtros: string[] = [];
      const elo: Record<string, unknown> = {};
      elo.select = () => elo;
      elo.order = () => elo;
      elo.limit = () => elo;
      elo.eq = (coluna: string, valor: unknown) => {
        if (coluna === "urgente") urgente = valor as boolean;
        if (coluna === "id") conexaoId = String(valor);
        if (coluna === "organization_id") orgId = String(valor);
        filtros.push(coluna);
        return elo;
      };
      elo.neq = () => elo;
      elo.lte = (coluna: string) => {
        filtros.push(`${coluna}<=`);
        return elo;
      };
      elo.in = (_c: string, v: string[]) => {
        ids = v;
        return elo;
      };
      elo.update = (v: Record<string, unknown>) => {
        valores = v;
        return elo;
      };
      elo.single = async () => ({
        data: {
          id: conexaoId,
          organization_id: orgId,
          user_id: "dono",
          oauth_access_token_encrypted: "\\x01",
          oauth_refresh_token_encrypted: null,
          token_expires_at: conexaoId === "con-expirada" ? "2026-11-30T08:00:00Z" : "2026-11-30T20:00:00Z",
        },
        error: null,
      });
      elo.then = (ok: (r: unknown) => unknown) => {
        if (valores && tabela === "calendar_connections") {
          marcacoes.push({ id: conexaoId, ...valores });
          return Promise.resolve({
            data: null,
            error: falharReconexao ? { code: "57014", message: "query canceled" } : null,
          }).then(ok);
        }
        if (valores) adiados.push({ ids, quando: String(valores.next_attempt_at), filtros });
        const data = tabela === "calendar_outlook_push_queue" ? (urgente ? urgentes : emDia) : null;
        return Promise.resolve({ data, error: null }).then(ok);
      };
      return elo;
    },
  } as never;
  return { cliente, adiados, marcacoes };
}

async function rodar(urgentes: LinhaDaFila[], emDia: LinhaDaFila[], buscar: unknown, falharReconexao = false) {
  const banco = db(urgentes, emDia, falharReconexao);
  const publicar = vi.fn(async (): Promise<Desfecho> => "processado");
  const efeitos = await publicarPendentes(banco.cliente, app, {
    agora: AGORA,
    buscar: buscar as typeof fetch,
    publicar,
  });
  const publicados = (publicar.mock.calls as unknown as Array<[unknown, unknown, LinhaDaFila]>).map(
    (c) => c[2].appointment_id,
  );
  return { efeitos, publicados, adiados: banco.adiados, marcacoes: banco.marcacoes };
}

describe("publicarPendentes", () => {
  it("o que mudou vai primeiro, e 300 em dia custam UM pedido", async () => {
    const emDia = Array.from({ length: 300 }, (_, n) => linha(n));
    const buscar = vi.fn(async () => http(200, { value: emDia.map((_, n) => noOutlook(n)) }));
    const r = await rodar([linha(900, { state: null, event_id: null })], emDia, buscar);
    expect(r.publicados).toEqual(["ap900"]);
    expect(buscar).toHaveBeenCalledTimes(1);
    expect(r.adiados.flatMap((a) => a.ids)).toHaveLength(300);
    expect(r.adiados[0]!.quando).toBe("2026-11-30T09:05:00.000Z");
    // Mudança feita durante a rodada não é empurrada.
    expect(r.adiados[0]!.filtros).toEqual(["organization_id", "connection_id", "next_attempt_at<="]);
  });

  it("só o que mudou, sumiu ou veio ilegível é lido um a um", async () => {
    const buscar = vi.fn(async () =>
      http(200, { value: [noOutlook(1), noOutlook(2, "10"), { id: "ev4" }] }),
    );
    const r = await rodar([], [linha(1), linha(2), linha(3), linha(4)], buscar);
    expect(r.publicados).toEqual(["ap2", "ap3", "ap4"]);
    expect(r.adiados.flatMap((a) => a.ids)).toEqual(["ap1"]);
  });

  it("conflito e acerto com mais de um dia não confiam no lote", async () => {
    const buscar = vi.fn();
    const r = await rodar(
      [],
      [linha(1, { state: "conflict" }), linha(2, { synced_at: "2026-11-29T08:00:00Z" })],
      buscar,
    );
    expect(r.publicados).toEqual(["ap1", "ap2"]);
    expect(buscar).not.toHaveBeenCalled();
  });

  it("a leitura da agenda falhou: ninguém é cancelado nem lido um a um", async () => {
    const r = await rodar([], [linha(1), linha(2)], vi.fn(async () => http(429)));
    expect(r.publicados).toEqual([]);
    expect(r.adiados[0]).toMatchObject({ ids: ["ap1", "ap2"], quando: "2026-11-30T09:15:00.000Z" });
    expect(r.efeitos.get("org")).toMatchObject({ falhas: 1 });
  });

  it.each([false, true])("processes later calendars even when marking a connection for reconnection fails (%s)", async (falharReconexao) => {
    const buscar = vi.fn(async () => http(200, { value: [noOutlook(2)] }));
    const r = await rodar([], [
      linha(1, { organization_id: "org-expirada", connection_id: "con-expirada" }),
      linha(2),
    ], buscar, falharReconexao);

    expect(r.marcacoes).toEqual([expect.objectContaining({ id: "con-expirada", status: "token_expired" })]);
    expect(r.efeitos.get("org-expirada")).toMatchObject({ falhas: 1 });
    expect(r.publicados).toEqual([]);
    expect(buscar).toHaveBeenCalledTimes(1);
    expect(r.adiados).toMatchObject([
      { ids: ["ap1"], quando: "2026-11-30T09:15:00.000Z" },
      { ids: ["ap2"], quando: "2026-11-30T09:05:00.000Z" },
    ]);
  });

  it("o caminho individual tem teto por rodada", async () => {
    const emDia = Array.from({ length: 40 }, (_, n) => linha(n));
    const r = await rodar([], emDia, vi.fn(async () => http(200, { value: [] })));
    expect(r.publicados).toHaveLength(LOTE_INDIVIDUAL);
    expect(r.adiados.flatMap((a) => a.ids)).toEqual([]);
  });
});
