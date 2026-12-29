import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import {
  AVISO_SEM_LINK_DE_AVALIACAO,
  criarJornada,
  ETAPAS_DA_JORNADA,
  horaCurta,
  nomeDaRegra,
  regrasDaJornada,
} from "@/lib/hotelaria/jornada";
import { createAutomationRuleSchema } from "@/lib/schemas/webhooks";
import { bancoFalsoDaHotelaria } from "@/tests/helpers/banco-falso-da-hotelaria";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const HOTEL = "22222222-2222-4222-8222-222222222222";
const NUMERO = "33333333-3333-4333-8333-333333333333";
const GESTOR = "44444444-4444-4444-8444-444444444444";

const hotel = {
  id: HOTEL,
  nome: "Pousada do Farol",
  channel_session_id: NUMERO,
  link_de_avaliacao: "https://avaliacoes.exemplo/farol",
  horario_checkin: "14:00:00",
};

function acoesDe(regra: { actions: unknown[] }) {
  return regra.actions as Array<{ type: string; config: Record<string, unknown> }>;
}

describe("regrasDaJornada", () => {
  it("devolve as 6 regras, todas válidas no schema da API e nenhuma com is_active", () => {
    const regras = regrasDaJornada(hotel, { gestorId: GESTOR });
    expect(regras).toHaveLength(6);
    expect(regras.map((r) => r.name)).toEqual(ETAPAS_DA_JORNADA.map((e) => `Pousada do Farol · ${e}`));
    for (const r of regras) {
      expect(createAutomationRuleSchema.safeParse(r).success).toBe(true);
      expect(r).not.toHaveProperty("is_active");
    }
  });

  it("as de WhatsApp e o pedido de nota levam o channel_session_id do hotel", () => {
    const acoes = regrasDaJornada(hotel).flatMap(acoesDe);
    const comNumero = acoes.filter((a) => a.type === "send_whatsapp_message" || a.type === "request_satisfaction");
    expect(comNumero).toHaveLength(5);
    for (const a of comNumero) expect(a.config.channel_session_id).toBe(NUMERO);
  });

  it("toda regra é filtrada pelo hotel: event.propriedade_id nos eventos da reserva, reserva.propriedade_id na nota", () => {
    for (const r of regrasDaJornada(hotel)) {
      const conds = r.conditions as Array<{ field: string; op: string; value: string }>;
      const campo = r.trigger_event === "satisfaction.rated" ? "reserva.propriedade_id" : "event.propriedade_id";
      expect(conds).toContainEqual({ field: campo, op: "eq", value: HOTEL });
    }
  });

  it("véspera é a data da estadia D-1 da chegada e cita o horário do check-in", () => {
    const vespera = regrasDaJornada(hotel).find((r) => r.name.endsWith("Véspera da chegada"))!;
    expect(vespera.trigger_event).toBe("hotelaria.data_da_estadia");
    expect(vespera.trigger_config).toEqual({ ancora: "chegada", dias: -1 });
    expect(acoesDe(vespera)[0]!.config.template).toContain("O check-in começa às 14:00.");
  });

  it("sem horário de check-in, a frase do horário some (nada de placeholder para o hóspede)", () => {
    const vespera = regrasDaJornada({ ...hotel, horario_checkin: null }).find((r) => r.name.endsWith("Véspera da chegada"))!;
    const texto = String(acoesDe(vespera)[0]!.config.template);
    expect(texto).not.toContain("check-in começa");
    expect(texto).not.toContain("<");
  });

  it("a regra de avaliação some quando não há link; a de nota baixa fica", () => {
    const regras = regrasDaJornada({ ...hotel, link_de_avaliacao: null });
    expect(regras).toHaveLength(5);
    expect(regras.some((r) => r.name.endsWith("Pedido de avaliação"))).toBe(false);
    expect(regras.some((r) => r.name.endsWith("Nota baixa vira tarefa"))).toBe(true);
  });

  it("nota ≥ 4 pede avaliação; nota ≤ 2 vira tarefa para o gestor", () => {
    const regras = regrasDaJornada(hotel, { gestorId: GESTOR });
    const avaliacao = regras.find((r) => r.name.endsWith("Pedido de avaliação"))!;
    expect(avaliacao.conditions).toContainEqual({ field: "event.nota", op: "gte", value: "4" });
    const baixa = regras.find((r) => r.name.endsWith("Nota baixa vira tarefa"))!;
    expect(baixa.conditions).toContainEqual({ field: "event.nota", op: "lte", value: "2" });
    expect(acoesDe(baixa)[0]).toMatchObject({ type: "create_task", config: { atribuir_a: { usuario_id: GESTOR } } });
  });

  it("nome longo do hotel encolhe e o nome da regra cabe nos 120", () => {
    const nome = nomeDaRegra("H".repeat(120), "Nota baixa vira tarefa");
    expect(nome.length).toBeLessThanOrEqual(120);
    expect(nome.endsWith(" · Nota baixa vira tarefa")).toBe(true);
  });

  it("horaCurta", () => {
    expect(horaCurta("14:00:00")).toBe("14:00");
    expect(horaCurta("9h")).toBeNull();
    expect(horaCurta(null)).toBeNull();
  });
});

function banco(propriedade: Record<string, unknown> = {}) {
  const b = bancoFalsoDaHotelaria();
  b.semear("hotelaria_propriedades", [
    { organization_id: ORG, ...hotel, ...propriedade },
  ]);
  b.semear("channel_sessions", [{ id: NUMERO, organization_id: ORG }]);
  return b;
}

describe("criarJornada", () => {
  it("cria as 6 desligadas, com autor e organização", async () => {
    const b = banco();
    const r = await criarJornada(b.cliente as unknown as SupabaseClient, { orgId: ORG, userId: GESTOR }, HOTEL);
    expect(r).toEqual({ ok: true, criadas: 6, ja_existiam: 0, sem_link_de_avaliacao: false });
    const regras = b.linhas("automation_rules");
    expect(regras).toHaveLength(6);
    for (const regra of regras) {
      expect(regra.is_active).toBe(false);
      expect(regra.organization_id).toBe(ORG);
      expect(regra.created_by_user_id).toBe(GESTOR);
    }
  });

  it("segundo clique não duplica (idempotente pelo nome)", async () => {
    const b = banco();
    const db = b.cliente as unknown as SupabaseClient;
    await criarJornada(db, { orgId: ORG, userId: GESTOR }, HOTEL);
    const r = await criarJornada(db, { orgId: ORG, userId: GESTOR }, HOTEL);
    expect(r).toEqual({ ok: true, criadas: 0, ja_existiam: 6, sem_link_de_avaliacao: false });
    expect(b.linhas("automation_rules")).toHaveLength(6);
  });

  it("recognizes an existing step after the editor saves grouped conditions", async () => {
    const b = banco();
    const existingRule = regrasDaJornada(hotel)[0]!;
    b.semear("automation_rules", [{
      organization_id: ORG,
      name: existingRule.name,
      conditions: { all: existingRule.conditions },
    }]);

    const result = await criarJornada(b.cliente as unknown as SupabaseClient, { orgId: ORG, userId: GESTOR }, HOTEL);

    expect(result).toMatchObject({ ok: true, criadas: 5, ja_existiam: 1 });
    expect(b.linhas("automation_rules")).toHaveLength(6);
  });

  it("regra com o mesmo nome em OUTRA organização não conta como existente", async () => {
    const b = banco();
    b.semear("automation_rules", [{ organization_id: OUTRA_ORG, name: "Pousada do Farol · Confirmação da reserva" }]);
    const r = await criarJornada(b.cliente as unknown as SupabaseClient, { orgId: ORG, userId: GESTOR }, HOTEL);
    expect(r).toMatchObject({ ok: true, criadas: 6 });
    const leituras = b.chamadas.filter((c) => c.tabela === "automation_rules" && c.operacao === "select");
    for (const c of leituras) expect(c.filtros).toContainEqual(["organization_id", ORG]);
  });

  it("sem número de WhatsApp: não cria nada e diz o motivo", async () => {
    const b = banco({ channel_session_id: null });
    const r = await criarJornada(b.cliente as unknown as SupabaseClient, { orgId: ORG, userId: GESTOR }, HOTEL);
    expect(r).toEqual({ ok: false, motivo: "sem_numero" });
    expect(b.linhas("automation_rules")).toHaveLength(0);
  });

  it("número de outra organização é tratado como sem número", async () => {
    const b = bancoFalsoDaHotelaria();
    b.semear("hotelaria_propriedades", [{ organization_id: ORG, ...hotel }]);
    b.semear("channel_sessions", [{ id: NUMERO, organization_id: OUTRA_ORG }]);
    const r = await criarJornada(b.cliente as unknown as SupabaseClient, { orgId: ORG, userId: GESTOR }, HOTEL);
    expect(r).toEqual({ ok: false, motivo: "sem_numero" });
    expect(b.linhas("automation_rules")).toHaveLength(0);
  });

  it("hotel de outra organização é desconhecido", async () => {
    const b = banco();
    const r = await criarJornada(b.cliente as unknown as SupabaseClient, { orgId: OUTRA_ORG, userId: GESTOR }, HOTEL);
    expect(r).toEqual({ ok: false, motivo: "propriedade_desconhecida" });
  });

  it("sem link de avaliação cria 5 e avisa", async () => {
    const b = banco({ link_de_avaliacao: null });
    const r = await criarJornada(b.cliente as unknown as SupabaseClient, { orgId: ORG, userId: GESTOR }, HOTEL);
    expect(r).toEqual({ ok: true, criadas: 5, ja_existiam: 0, sem_link_de_avaliacao: true });
    expect(AVISO_SEM_LINK_DE_AVALIACAO).toBe("Cadastre o link de avaliação em Dados para criar o pedido de avaliação.");
  });
});
