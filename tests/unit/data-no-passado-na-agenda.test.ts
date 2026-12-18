import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

import type * as AgendaConsulta from "@/lib/agenda/consulta";
import type { ResultadoDaConsulta } from "@/lib/agenda/consulta";
import type { McpContext } from "@/lib/mcp/types";

/**
 * DATA NO PASSADO NÃO É AGENDA CHEIA (issue #5620).
 *
 * O caso: em 03/12/2026 o cliente pediu "09/01" (de 2027). O modelo chamou
 * `crm_find_free_slots` com `dia: "2026-01-09"`, onze meses no passado. A coleta
 * corta tudo antes de agora, a tool devolvia `horarios: []` com
 * `publicou_horarios: true` e mais nada, e o modelo disse ao cliente que a data
 * "já se encontra reservada por outro cliente".
 *
 * O que este arquivo prova: a resposta diz QUE a data passou, qual é o dia de
 * HOJE no fuso da regra e qual é a próxima ocorrência daquele dia/mês. Pedir
 * hoje não aciona o aviso, e o "hoje" é o do fuso da regra na virada de ano.
 */
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({
  marcarAgendamentoHandler: vi.fn(),
  alterarAgendamentoHandler: vi.fn(),
  cancelarAgendamentoHandler: vi.fn(),
}));

vi.mock("@/lib/agenda/consulta", async (original) => {
  const real = await original<typeof AgendaConsulta>();
  return { ...real, horariosLivresDaOrg: vi.fn() };
});

const { horariosLivresDaOrg } = await import("@/lib/agenda/consulta");
const { crmFindFreeSlots, crmFindAndBookAppointment } = await import("@/lib/mcp/tools/agendamento");
const { renderAgora } = await import("@/lib/tempo/agora");

const ctx: McpContext = {
  organizationId: "org-1",
  role: "agent",
  actor: { type: "ai_agent", id: "ag-1", role: "ai_operator" },
  apiTokenId: "tok-1",
  requestId: "req-1",
  supabase: {} as unknown as SupabaseClient,
};

/** A coleta como ela responde a um dia passado: tudo antes de agora foi cortado. */
const AGENDA_SEM_HORARIO_NO_DIA: ResultadoDaConsulta = {
  ok: true,
  slots: [],
  fusoDaRegra: "America/Sao_Paulo",
  publicouHorarios: true,
  fusoSuposto: false,
  fontesDefasadas: [],
  agendaExternaNuncaLida: false,
  googleCoberturaParcial: false,
};

type Resposta = {
  horarios: unknown[];
  motivo?: string;
  hoje?: string;
  proxima_ocorrencia?: string;
  mensagem?: string;
  marcado?: boolean;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.mocked(horariosLivresDaOrg).mockResolvedValue(AGENDA_SEM_HORARIO_NO_DIA);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("crm_find_free_slots com data no passado (#5620)", () => {
  it("o caso da issue: 2026-01-09 pedido em 03/12/2026 diz que a data passou, e não que está reservada", async () => {
    vi.setSystemTime(new Date("2026-12-03T18:10:37Z")); // 15:10 em São Paulo
    const r = (await crmFindFreeSlots.handler(
      { event_type_slug: "alugado-espaco-lazer", dia: "2026-01-09" },
      ctx,
    )) as Resposta;

    expect(r.horarios).toEqual([]);
    expect(r.motivo).toBe("data_no_passado");
    expect(r.hoje).toBe("2026-12-03");
    expect(r.proxima_ocorrencia).toBe("2027-01-09");
    expect(r.mensagem).toContain("03/12/2026");
    expect(r.mensagem).toContain("2027-01-09");
  });

  it("pedir HOJE não é data passada", async () => {
    vi.setSystemTime(new Date("2026-12-03T18:10:37Z"));
    const r = (await crmFindFreeSlots.handler({ event_type_slug: "c", dia: "2026-12-03" }, ctx)) as Resposta;
    expect(r.motivo).toBeUndefined();
    expect(r.hoje).toBeUndefined();
  });

  it("virada de ano: o 'hoje' é o do fuso da regra, não o do UTC", async () => {
    // 01:00 UTC de 01/01/2027 ainda é 22:00 de 31/12/2026 em São Paulo.
    vi.setSystemTime(new Date("2027-01-01T01:00:00Z"));

    const ontemNoUtc = (await crmFindFreeSlots.handler(
      { event_type_slug: "c", dia: "2026-12-31" },
      ctx,
    )) as Resposta;
    expect(ontemNoUtc.motivo).toBeUndefined();

    const passou = (await crmFindFreeSlots.handler({ event_type_slug: "c", dia: "2026-12-30" }, ctx)) as Resposta;
    expect(passou.motivo).toBe("data_no_passado");
    expect(passou.hoje).toBe("2026-12-31");
    expect(passou.proxima_ocorrencia).toBe("2027-12-30");
  });

  it("período que alcança hoje não é data passada: a lista traz os horários de hoje em diante", async () => {
    // `dia` dois dias atrás com `dias_a_frente: 7`: a janela começa em agora.
    vi.setSystemTime(new Date("2026-12-03T18:10:37Z"));
    const r = (await crmFindFreeSlots.handler(
      { event_type_slug: "c", dia: "2026-12-01", dias_a_frente: 7 },
      ctx,
    )) as Resposta;
    expect(r.motivo).toBeUndefined();
    expect(r.hoje).toBeUndefined();
  });

  it("período INTEIRO no passado (o ano errado com dias_a_frente) segue com o aviso", async () => {
    vi.setSystemTime(new Date("2026-12-03T18:10:37Z"));
    const r = (await crmFindFreeSlots.handler(
      { event_type_slug: "c", dia: "2026-01-09", dias_a_frente: 3 },
      ctx,
    )) as Resposta;
    expect(r.motivo).toBe("data_no_passado");
    expect(r.proxima_ocorrencia).toBe("2027-01-09");
    // A janela começa em `agora`: a lista pode trazer horários de dezembro, e a
    // mensagem não pode chamá-la de vazia nem deixar oferecê-los como do dia 09/01.
    expect(r.mensagem).toContain("Nenhum horário desta resposta é de 2026-01-09");
    expect(r.mensagem).not.toContain("Lista vazia aqui");

    // A borda: 01/12 + 2 dias cobre 01 e 02/12, e 02/12 é ontem.
    const ontem = (await crmFindFreeSlots.handler(
      { event_type_slug: "c", dia: "2026-12-01", dias_a_frente: 2 },
      ctx,
    )) as Resposta;
    expect(ontem.motivo).toBe("data_no_passado");
  });

  it("a ferramenta que consulta e marca diz o mesmo, e não 'horário indisponível'", async () => {
    vi.setSystemTime(new Date("2026-12-03T18:10:37Z"));
    const r = (await crmFindAndBookAppointment.handler(
      {
        event_type_slug: "c",
        dia: "2026-01-09",
        horario: "14:00",
        contact_id: "00000000-0000-4000-8000-000000000001",
      },
      ctx,
    )) as Resposta;

    expect(r.marcado).toBe(false);
    expect(r.motivo).toBe("data_no_passado");
    expect(r.hoje).toBe("2026-12-03");
    expect(r.proxima_ocorrencia).toBe("2027-01-09");
  });
});

describe("## Agora fala da data dita só com dia e mês (#5620)", () => {
  // O relógio do processo fica LONGE do instante passado: o ano tem de sair de
  // `agora` (o parâmetro), nunca de um segundo relógio lido lá dentro.
  beforeEach(() => vi.setSystemTime(new Date("2031-06-15T12:00:00Z")));

  it("em dezembro, o dia/mês que já passou é do ano seguinte, com o ano escrito", () => {
    const bloco = renderAgora(new Date("2026-12-03T18:10:37Z"), "America/Sao_Paulo");
    expect(bloco).toMatch(/só com dia e mês/);
    expect(bloco).toContain("é de 2027");
  });

  it("o ano seguinte é o do fuso, não o do UTC, na noite de 31/12", () => {
    // Ainda 2026 em São Paulo: o ano seguinte é 2027, não 2028.
    const bloco = renderAgora(new Date("2027-01-01T01:00:00Z"), "America/Sao_Paulo");
    expect(bloco).toContain("31/12/2026");
    expect(bloco).toContain("2027");
    expect(bloco).not.toContain("2028");
    expect(bloco).not.toContain("2032");
  });
});
