/**
 * O cartão "Sincronização" do compromisso (#1754): quem usa o Outlook como
 * destino não vê o texto do Google, e quem usa o Google continua vendo o dele.
 */
import { describe, expect, it } from "vitest";

import { estadoDoVinculo, sincronizacaoNoOutlook } from "@/lib/agenda/microsoft/cartao";

type Resp = { data: unknown; error: unknown };

/** Responde por tabela, na ordem em que o módulo pergunta. */
function banco(respostas: Record<string, Resp[]>) {
  const fila = Object.fromEntries(Object.entries(respostas).map(([k, v]) => [k, [...v]]));
  const consultas: Array<{ tabela: string; provider?: unknown }> = [];
  return {
    consultas,
    db: {
      from: (tabela: string) => {
        const c: { tabela: string; provider?: unknown } = { tabela };
        consultas.push(c);
        const elo: Record<string, unknown> = {};
        for (const m of ["select", "neq", "in", "limit"]) elo[m] = () => elo;
        elo.eq = (coluna: string, valor: unknown) => {
          if (coluna === "provider") c.provider = valor;
          return elo;
        };
        const proxima = async () => fila[tabela]?.shift() ?? { data: null, error: null };
        elo.maybeSingle = proxima;
        elo.then = (ok: (r: unknown) => unknown) => proxima().then(ok);
        return elo;
      },
    } as never,
  };
}
const livre = { data: [], error: null };
const vinculo = (v: Record<string, unknown>) => ({ data: v, error: null });
const conexao = { data: [{ id: "c" }], error: null };
const agenda = (desde: string | null) => ({ data: [{ outlook_destination_since: desde }], error: null });
const compromisso = { id: "ap", owner_user_id: "dono" };
/** A linha de `calendar_appointments` com as colunas que a fila confere. */
const linha = (campos: Record<string, unknown>) => ({
  data: {
    updated_at: "2026-12-02T11:00:00Z",
    status: "confirmed",
    authority: "local",
    service_occurrence_id: null,
    service_block: false,
    ends_at: new Date(Date.now() + 86_400_000).toISOString(),
    ...campos,
  },
  error: null,
});

describe("estadoDoVinculo", () => {
  it.each([
    [{ state: "synced", event_id: "ev", synced_at: "2026-12-02T10:00:00Z", last_error: null }, "publicado"],
    [{ state: "pending", event_id: null, synced_at: null, last_error: null }, "aguardando"],
    [{ state: "conflict", event_id: "ev", synced_at: null, last_error: null }, "conflito"],
    [{ state: "pending", event_id: null, synced_at: null, last_error: "Reconecte o Outlook" }, "erro"],
    [{ state: "removed", event_id: "ev", synced_at: null, last_error: null }, "encerrado"],
  ])("%j → %s", (v, esperado) => {
    expect(estadoDoVinculo(v).estado).toBe(esperado);
  });
});

describe("sincronizacaoNoOutlook", () => {
  it("com vínculo vivo, o cartão é do Outlook sem perguntar pelo Google", async () => {
    const { db, consultas } = banco({
      calendar_appointment_outlook: [vinculo({ state: "synced", event_id: "ev", synced_at: "x", last_error: null })],
    });
    await expect(sincronizacaoNoOutlook(db, "org", compromisso)).resolves.toMatchObject({ estado: "publicado" });
    expect(consultas.map((c) => c.tabela)).toEqual(["calendar_appointment_outlook"]);
  });

  it("com o Google como destino, o cartão continua sendo o do Google", async () => {
    const { db } = banco({
      calendar_appointment_outlook: [{ data: null, error: null }],
      calendar_connections: [conexao],
      calendar_connection_calendars: [agenda(null)],
    });
    await expect(sincronizacaoNoOutlook(db, "org", compromisso)).resolves.toBeNull();
  });

  it("sem nenhum dos dois, o cartão continua sendo o do Google", async () => {
    const { db } = banco({
      calendar_appointment_outlook: [{ data: null, error: null }],
      calendar_connections: [livre, livre],
    });
    await expect(sincronizacaoNoOutlook(db, "org", compromisso)).resolves.toBeNull();
  });

  it("Outlook escolhido e compromisso marcado antes: fica só no CRM", async () => {
    const { db } = banco({
      calendar_appointment_outlook: [{ data: null, error: null }],
      calendar_connections: [livre, conexao],
      calendar_connection_calendars: [agenda("2026-12-02T10:00:00Z")],
      calendar_appointments: [linha({ updated_at: "2026-12-01T10:00:00Z" })],
    });
    await expect(sincronizacaoNoOutlook(db, "org", compromisso)).resolves.toMatchObject({ estado: "antes_da_escolha" });
  });

  it("Outlook escolhido e compromisso marcado depois: aguarda a publicação", async () => {
    const { db } = banco({
      calendar_appointment_outlook: [{ data: null, error: null }],
      calendar_connections: [livre, conexao],
      calendar_connection_calendars: [agenda("2026-12-02T10:00:00Z")],
      calendar_appointments: [linha({ updated_at: "2026-12-02T11:00:00Z" })],
    });
    await expect(sincronizacaoNoOutlook(db, "org", compromisso)).resolves.toMatchObject({ estado: "aguardando" });
  });

  it.each([
    ["ocorrência de serviço", { service_occurrence_id: "occ" }],
    ["bloqueio de serviço", { service_block: true }],
    ["concluído depois da escolha", { status: "completed" }],
    ["cancelado depois da escolha", { status: "cancelled" }],
    ["terminou há mais de um dia", { ends_at: new Date(Date.now() - 2 * 86_400_000).toISOString() }],
    ["veio de um sistema externo (não é local)", { authority: "amigo" }],
  ])("sem vínculo e fora da fila (%s): fica só no CRM, sem prometer publicação", async (_, campos) => {
    const { db } = banco({
      calendar_appointment_outlook: [{ data: null, error: null }],
      calendar_connections: [livre, conexao],
      calendar_connection_calendars: [agenda("2026-12-02T10:00:00Z")],
      calendar_appointments: [linha(campos)],
    });
    await expect(sincronizacaoNoOutlook(db, "org", compromisso)).resolves.toMatchObject({ estado: "encerrado" });
  });

  it("vínculo encerrado com o Outlook ainda escolhido: diz que ficou só no CRM", async () => {
    const { db } = banco({
      calendar_appointment_outlook: [vinculo({ state: "removed", event_id: "ev", synced_at: null, last_error: null })],
      calendar_connections: [livre, conexao],
      calendar_connection_calendars: [agenda(null)],
    });
    await expect(sincronizacaoNoOutlook(db, "org", compromisso)).resolves.toMatchObject({ estado: "encerrado" });
  });

  it("falha de leitura não derruba o detalhe: volta ao cartão do Google", async () => {
    const { db } = banco({ calendar_appointment_outlook: [{ data: null, error: { code: "XX000" } }] });
    await expect(sincronizacaoNoOutlook(db, "org", compromisso)).resolves.toBeNull();
  });
});
