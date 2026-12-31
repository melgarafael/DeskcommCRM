import { describe, expect, it } from "vitest";

import { calcularNumeros, type LinhaDosNumeros } from "./numeros";

const linha = (l: Partial<LinhaDosNumeros>): LinhaDosNumeros => ({
  status: "pendente", prova: null, valor_cents: 10_000, valor_pago_cents: null, valor_devolvido_cents: null, moeda: "BRL",
  instrumento: "pix_cobranca", enviado_em: "2026-12-01T10:00:00Z", pago_em: null, created_at: "2026-12-01T09:59:00Z",
  criado_por_user_id: "ana", criado_por_agente_id: null, ...l,
});
const paga = (minutos: number, l: Partial<LinhaDosNumeros> = {}) =>
  linha({ status: "paga", prova: "conferido_no_gateway", valor_pago_cents: 10_000, pago_em: new Date(Date.parse("2026-12-01T10:00:00Z") + minutos * 60_000).toISOString(), ...l });

describe("os cinco números", () => {
  it("conta enviadas, pagas, cobrado, recebido e a mediana do tempo", () => {
    const { total } = calcularNumeros([
      paga(10), paga(30), paga(500),
      paga(2, { prova: "baixa_manual" }),
      paga(20, { enviado_em: null, created_at: "2026-12-01T10:00:00Z" }),
      linha({}),
      linha({ status: "cancelada", enviado_em: null }),
      linha({ status: "sugerida", enviado_em: null, instrumento: null }),
    ]);
    expect(total).toEqual({ enviadas: 6, pagas: 5, cobrado_cents: 60_000, recebido_cents: 50_000, tempo_ate_pagar_ms: 25 * 60_000 });
  });

  it("devolução sai do recebido, e o que está a conferir ainda não entrou", () => {
    const { total } = calcularNumeros([
      paga(1, { valor_devolvido_cents: 4_000 }),
      paga(1, { status: "estornada", valor_devolvido_cents: 10_000 }),
      paga(1, { status: "a_conferir", valor_pago_cents: 500 }),
    ]);
    expect(total).toMatchObject({ enviadas: 3, pagas: 1, recebido_cents: 6_000 });
  });

  it("sem nada, não divide por zero nem inventa tempo", () => {
    expect(calcularNumeros([])).toEqual({ total: { enviadas: 0, pagas: 0, cobrado_cents: 0, recebido_cents: 0, tempo_ate_pagar_ms: null }, pessoas: [], agentes: [] });
  });

  it("sugestão aprovada é da pessoa; o que a IA fez sozinha é do agente; o acerto olha tudo o que ele pediu", () => {
    const r = calcularNumeros([
      paga(5, { criado_por_user_id: "ana", criado_por_agente_id: "lia" }),
      paga(5, { criado_por_user_id: null, criado_por_agente_id: "lia" }),
      linha({ criado_por_user_id: null, criado_por_agente_id: "lia", status: "cancelada" }),
      linha({ criado_por_user_id: null, criado_por_agente_id: "lia", status: "cancelada", instrumento: null, enviado_em: null }),
      linha({ criado_por_user_id: null, criado_por_agente_id: "lia", status: "expirada" }),
      linha({ criado_por_user_id: null, criado_por_agente_id: "lia", status: "expirada", instrumento: null, enviado_em: null }),
    ]);
    expect(r.pessoas).toEqual([expect.objectContaining({ id: "ana", enviadas: 1, pagas: 1 })]);
    expect(r.agentes).toEqual([
      expect.objectContaining({ id: "lia", enviadas: 3, pagas: 1, acerto: { pedidas: 6, canceladas: 1, devolvidas: 0, vencidas: 1, sugestoes_recusadas: 1 } }),
    ]);
  });
});
