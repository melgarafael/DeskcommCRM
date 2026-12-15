import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

const estado = vi.hoisted(() => ({
  banco: null as unknown as ReturnType<typeof bancoFalsoDaHotelaria>,
  instalado: true,
  ligadas: new Set<string>(),
  auditou: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.banco.cliente }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => estado.instalado }));
vi.mock("@/lib/hotelaria/modulo", () => ({
  hotelariaLigada: async (_db: unknown, orgId: string) => estado.ligadas.has(orgId),
}));
vi.mock("@/lib/audit", () => ({ audit: estado.auditou }));

import { GET } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const HOTEL_SP = "33333333-3333-4333-8333-333333333333";
const HOTEL_LISBOA = "66666666-6666-4666-8666-666666666666";
const REGRA = "77777777-7777-4777-8777-777777777777";
const CONTATO = "44444444-4444-4444-8444-444444444444";

function reserva(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    organization_id: ORG,
    propriedade_id: HOTEL_SP,
    contact_id: CONTATO,
    status: "confirmada",
    chegada: "2026-12-20",
    saida: "2026-12-23",
    ...extra,
  };
}

async function rodar() {
  const res = await GET(new NextRequest("http://x/api/v1/cron/hotelaria-data-da-estadia"));
  expect(res.status).toBe(200);
  return (await res.json()).data as { emitidos: number; pulados: Record<string, number> };
}

const emissoes = () => estado.banco.rpcs.filter((r) => r.nome === "emit_event");

beforeEach(() => {
  vi.useFakeTimers();
  // 12:00Z = 9h em São Paulo e 12h em Lisboa.
  vi.setSystemTime(new Date("2026-12-19T12:00:00Z"));
  estado.instalado = true;
  estado.ligadas = new Set([ORG]);
  estado.auditou.mockReset();
  estado.banco = bancoFalsoDaHotelaria({
    // Simulate a PostgREST row cap after filtering the reminder history.
    selectPage: (table, rows) => ({ data: table === "event_log" ? rows.slice(0, 1) : rows, error: null }),
  });
  const banco = estado.banco;
  banco.semear("automation_rules", [
    {
      id: REGRA,
      organization_id: ORG,
      trigger_event: "hotelaria.data_da_estadia",
      is_active: true,
      trigger_config: { ancora: "chegada", dias: -1 },
    },
  ]);
  banco.semear("hotelaria_propriedades", [
    { id: HOTEL_SP, organization_id: ORG, fuso: "America/Sao_Paulo", ativa: true },
    { id: HOTEL_LISBOA, organization_id: ORG, fuso: "Europe/Lisbon", ativa: true },
  ]);
  // Expose the JSON fields used by PostgREST filters on previously emitted events.
  banco.responderRpc((nome, args) => {
    if (nome !== "emit_event") return { data: null, error: { message: `rpc inesperada ${nome}` } };
    const payload = args.p_payload as Record<string, unknown>;
    banco.semear("event_log", [
      {
        organization_id: args.p_organization_id,
        event_type: args.p_event_type,
        entity_kind: args.p_entity_kind,
        entity_id: args.p_entity_id,
        payload,
        "payload->>rule_id": payload.rule_id,
        "payload->>reserva_id": payload.reserva_id,
        "payload->>data_alvo": payload.data_alvo,
      },
    ]);
    return { data: "ev", error: null };
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("cron hotelaria-data-da-estadia", () => {
  it("regra D-1 da chegada emite um evento por reserva confirmada que chega amanhã, no fuso do hotel", async () => {
    estado.banco.semear("hotelaria_reservas", [
      reserva("amanha"),
      reserva("depois", { chegada: "2026-12-21", saida: "2026-12-24" }),
      // Em Lisboa são 12h: não é a hora da varredura daquele hotel.
      reserva("lisboa", { propriedade_id: HOTEL_LISBOA }),
    ]);
    const r = await rodar();
    expect(r.emitidos).toBe(1);
    expect(emissoes()).toHaveLength(1);
    expect(emissoes()[0]!.args).toMatchObject({
      p_event_type: "hotelaria.data_da_estadia",
      p_entity_kind: "contact",
      p_entity_id: CONTATO,
      p_organization_id: ORG,
      p_payload: {
        rule_id: REGRA,
        reserva_id: "amanha",
        propriedade_id: HOTEL_SP,
        ancora: "chegada",
        dias: -1,
        data_alvo: "2026-12-20",
      },
    });
    expect(estado.auditou).toHaveBeenCalledTimes(1);
    expect(estado.auditou.mock.calls[0]![0]).toMatchObject({ action: "cron.hotelaria_stay_date" });
  });

  it("a segunda rodada do mesmo dia não emite de novo", async () => {
    estado.banco.semear("hotelaria_reservas", [reserva("amanha")]);
    await rodar();
    estado.auditou.mockReset();
    const segunda = await rodar();
    expect(segunda.emitidos).toBe(0);
    expect(segunda.pulados.ja_emitido).toBe(1);
    expect(emissoes()).toHaveLength(1);
    expect(estado.auditou).not.toHaveBeenCalled();
  });

  it("does not repeat a reminder when an earlier booking for the same guest fills the page", async () => {
    const { banco } = estado;
    banco.semear("hotelaria_reservas", [reserva("original")]);
    expect((await rodar()).emitidos).toBe(1);
    await banco.cliente
      .from("hotelaria_reservas")
      .update({ status: "cancelada" })
      .eq("organization_id", ORG)
      .eq("id", "original");
    banco.semear("hotelaria_reservas", [reserva("replacement")]);

    expect((await rodar()).emitidos).toBe(1);
    expect((await rodar()).emitidos).toBe(0);
    expect(emissoes()).toHaveLength(2);
  });

  it("mudar a chegada rearma o aviso", async () => {
    estado.banco.semear("hotelaria_reservas", [reserva("amanha")]);
    await rodar();
    expect(emissoes()).toHaveLength(1);

    // O hóspede remarcou para o dia 22; no dia 21 às 9h a véspera nova avisa.
    const linhas = estado.banco.linhas("hotelaria_reservas");
    expect(linhas).toHaveLength(1);
    await estado.banco.cliente
      .from("hotelaria_reservas")
      .update({ chegada: "2026-12-22", saida: "2026-12-25" })
      .eq("organization_id", ORG)
      .eq("id", "amanha");
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    const r = await rodar();
    expect(r.emitidos).toBe(1);
    expect(emissoes()).toHaveLength(2);
    expect((emissoes()[1]!.args.p_payload as Record<string, unknown>).data_alvo).toBe("2026-12-22");
    expect((await rodar()).emitidos).toBe(0);
  });

  it("reserva cancelada não recebe aviso de estadia", async () => {
    estado.banco.semear("hotelaria_reservas", [
      reserva("cancelada", { status: "cancelada" }),
      reserva("nao-veio", { status: "nao_compareceu" }),
      reserva("pendente", { status: "pendente" }),
    ]);
    const r = await rodar();
    expect(r.emitidos).toBe(0);
    expect(emissoes()).toEqual([]);
    expect(estado.auditou).not.toHaveBeenCalled();
  });

  it("a finalizada só recebe o aviso depois da saída", async () => {
    estado.banco.semear("automation_rules", [
      {
        id: "regra-obrigado",
        organization_id: ORG,
        trigger_event: "hotelaria.data_da_estadia",
        is_active: true,
        trigger_config: { ancora: "saida", dias: 1 },
      },
    ]);
    estado.banco.semear("hotelaria_reservas", [
      reserva("saiu-ontem", { status: "finalizada", chegada: "2026-12-15", saida: "2026-12-18" }),
    ]);
    await rodar();
    expect(emissoes().map((e) => (e.args.p_payload as Record<string, unknown>).rule_id)).toEqual(["regra-obrigado"]);
  });

  it("reserva sem contato não emite e é contada", async () => {
    estado.banco.semear("hotelaria_reservas", [reserva("sem-contato", { contact_id: null })]);
    const r = await rodar();
    expect(r.emitidos).toBe(0);
    expect(r.pulados.sem_contato).toBe(1);
  });

  it("sem regra ativa do gatilho, a rodada não lê reservas e não audita", async () => {
    estado.banco = bancoFalsoDaHotelaria();
    estado.banco.semear("automation_rules", [
      {
        id: REGRA,
        organization_id: ORG,
        trigger_event: "hotelaria.data_da_estadia",
        is_active: false,
        trigger_config: { ancora: "chegada", dias: -1 },
      },
    ]);
    estado.banco.semear("hotelaria_reservas", [reserva("amanha")]);
    const r = await rodar();
    expect(r.emitidos).toBe(0);
    expect(estado.banco.chamadas.filter((c) => c.tabela.startsWith("hotelaria_"))).toEqual([]);
    expect(estado.auditou).not.toHaveBeenCalled();
  });

  it("hotelaria desligada na empresa: não lê as tabelas dela", async () => {
    estado.ligadas.clear();
    estado.banco.semear("hotelaria_reservas", [reserva("amanha")]);
    const r = await rodar();
    expect(r.pulados.hotelaria_desligada).toBe(1);
    expect(estado.banco.chamadas.filter((c) => c.tabela.startsWith("hotelaria_"))).toEqual([]);
  });

  it("módulo não instalado: sai antes de ler regra ou tabela", async () => {
    estado.instalado = false;
    await rodar();
    expect(estado.banco.chamadas).toEqual([]);
  });
});
