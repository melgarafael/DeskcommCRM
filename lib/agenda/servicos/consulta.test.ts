import { describe, expect, it, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { googleRpc } from "../google/sync-store";
import { consultarServico, primeiroLugarLivre, lugaresDoServico, type DadosDoServico } from "./consulta";

const ORG = "00000000-0000-4000-8000-000000000001";
const SALA_A = "20000000-0000-4000-8000-000000000001";
const SALA_B = "20000000-0000-4000-8000-000000000002";
const SALA_C = "20000000-0000-4000-8000-000000000003";

// lugaresDoServico ordena por nome: Sala A (SALA_B), Sala B (SALA_A), Sala C (SALA_C)
const servicoComSalas: DadosDoServico = {
  event_type_id: "10000000-0000-4000-8000-000000000001" as DadosDoServico["event_type_id"],
  name: "Serviço com salas", slug: "servico-salas", is_active: true, service_enabled: true,
  booking_mode: "individual", service_capacity: null, service_timezone: "America/Sao_Paulo",
  duration_minutes: 60, slot_interval_minutes: 60, service_revision: 1, requires_confirmation: false,
  destination_calendar_id: null, service_publication_mode: "none", google_event_uses_slot: false,
  schedule: [{ weekday: 3, timing_kind: "fixed", start_minute: 540, capacity_rule: "inherit" }],
  professionals: [],
  resources: [
    { resource_id: SALA_A, units: 1, kind: "space", name: "Sala B", sector: null },
    { resource_id: SALA_B, units: 1, kind: "space", name: "Sala A", sector: null },
    { resource_id: SALA_C, units: 1, kind: "space", name: "Sala C", sector: "Térreo" },
  ],
  calendar_sources: [],
};

const servicoSemSalas: DadosDoServico = {
  ...servicoComSalas, event_type_id: "10000000-0000-4000-8000-000000000002" as DadosDoServico["event_type_id"], name: "Serviço sem salas",
  resources: [{ resource_id: "30000000-0000-4000-8000-000000000001", units: 1, kind: "resource", name: "Projetor" }],
};

const de = new Date("2026-11-25T00:00:00.000Z");
const ate = new Date("2026-11-26T00:00:00.000Z");
const agora = new Date("2026-11-24T10:00:00.000Z");
const starts_at = "2026-11-25T14:00:00.000Z";

vi.mock("../google/sync-store", () => ({ googleRpc: vi.fn() }));

beforeEach(() => {
  vi.mocked(googleRpc).mockReset();
});

describe("consulta por lugar", () => {
  it("serviço sem lugar faz uma chamada só, sem p_space", async () => {
    vi.mocked(googleRpc).mockResolvedValue([{ available: true, starts_at, reason: null }]);

    await consultarServico({} as SupabaseClient, ORG, servicoSemSalas, { de, ate, agora });

    expect(googleRpc).toHaveBeenCalledTimes(1);
    const params = vi.mocked(googleRpc).mock.calls[0]?.[2] as { p_space?: unknown } | undefined;
    expect(params?.p_space).toBeUndefined();
  });

  it("spaceId explícito faz uma chamada só com p_space", async () => {
    vi.mocked(googleRpc).mockResolvedValue([{ available: true, starts_at, space_id: SALA_A, reason: null }]);

    await consultarServico({} as SupabaseClient, ORG, servicoComSalas, { de, ate, agora, spaceId: SALA_A });

    expect(googleRpc).toHaveBeenCalledTimes(1);
    const params = vi.mocked(googleRpc).mock.calls[0]?.[2] as { p_space?: unknown } | undefined;
    expect(params?.p_space).toBe(SALA_A);
  });

  it("com três salas, uma chamada por sala com o mesmo p_owner", async () => {
    vi.mocked(googleRpc)
      .mockResolvedValueOnce([{ available: false, starts_at, reason: "space_capacity_reached" }])
      .mockResolvedValueOnce([{ available: true, starts_at, space_id: SALA_B, reason: null }])
      .mockResolvedValueOnce([{ available: false, starts_at, reason: "space_capacity_reached" }]);

    const resultado = await consultarServico({} as SupabaseClient, ORG, servicoComSalas, { de, ate, agora, ownerUserId: "owner-1" });

    expect(googleRpc).toHaveBeenCalledTimes(3);
    for (const chamada of vi.mocked(googleRpc).mock.calls) {
      expect(chamada[2].p_owner).toBe("owner-1");
    }
    const espacos = resultado.availability.find((a) => a.starts_at === starts_at)!.free_spaces!;
    expect(espacos.map((e) => e.name)).toEqual(["Sala B"]);
  });

  it("horário com a Sala B livre vem disponível e lista só a Sala B", async () => {
    vi.mocked(googleRpc)
      .mockResolvedValueOnce([{ available: false, starts_at, reason: "space_capacity_reached" }])
      .mockResolvedValueOnce([{ available: true, starts_at, space_id: SALA_B, reason: null }])
      .mockResolvedValueOnce([{ available: false, starts_at, reason: "space_capacity_reached" }]);

    const resultado = await consultarServico({} as SupabaseClient, ORG, servicoComSalas, { de, ate, agora });

    const linha = resultado.availability.find((a) => a.starts_at === starts_at)!;
    expect(linha.available).toBe(true);
    // Ordem alfabética: Sala A (id SALA_B, ocupado), Sala B (id SALA_A, livre) → lista Sala B
    expect(linha.free_spaces).toEqual([{ id: SALA_A, name: "Sala B", sector: null }]);
    expect(googleRpc).toHaveBeenCalledTimes(3);
  });

  it("linha indisponível guarda o motivo do PRIMEIRO lugar", async () => {
    vi.mocked(googleRpc)
      .mockResolvedValueOnce([{ available: false, starts_at, reason: "space_unavailable" }])
      .mockResolvedValueOnce([{ available: false, starts_at, reason: "space_capacity_reached" }])
      .mockResolvedValueOnce([{ available: false, starts_at, reason: "space_capacity_reached" }]);

    const resultado = await consultarServico({} as SupabaseClient, ORG, servicoComSalas, { de, ate, agora });

    const linha = resultado.availability.find((a) => a.starts_at === starts_at)!;
    expect(linha.available).toBe(false);
    expect(linha.reason).toBe("space_unavailable");
    expect(linha.free_spaces).toEqual([]);
  });

  it("todas as salas ocupadas: indisponível com space_capacity_reached", async () => {
    vi.mocked(googleRpc).mockResolvedValue([{ available: false, starts_at, reason: "space_capacity_reached" }]);

    const resultado = await consultarServico({} as SupabaseClient, ORG, servicoComSalas, { de, ate, agora });

    const linha = resultado.availability.find((a) => a.starts_at === starts_at)!;
    expect(linha.available).toBe(false);
    expect(linha.reason).toBe("space_capacity_reached");
    expect(linha.free_spaces).toEqual([]);
  });

  it("primeiroLugarLivre devolve a primeira sala livre em ordem de nome", async () => {
    // lugaresDoServico ordena: Sala A (SALA_B), Sala B (SALA_A), Sala C (SALA_C)
    vi.mocked(googleRpc).mockImplementation(async (_db: unknown, _nome: string, params: Record<string, unknown>) => {
      const pSpace = params.p_space as string | undefined;
      if (pSpace === SALA_B) return [{ available: false, starts_at, reason: "space_capacity_reached" }];
      if (pSpace === SALA_A) return [{ available: true, starts_at, space_id: SALA_A, reason: null }];
      if (pSpace === SALA_C) return [{ available: true, starts_at, space_id: SALA_C, reason: null }];
      return [];
    });

    const lugar = await primeiroLugarLivre({} as SupabaseClient, ORG, servicoComSalas, starts_at, "owner-1");
    // Primeira sala livre em ordem de nome é Sala A (id SALA_B, ocupado), depois Sala B (id SALA_A, livre)
    expect(lugar).toEqual({ livre: { id: SALA_A, name: "Sala B" }, motivo: null });
    expect(googleRpc).toHaveBeenCalledTimes(3);
  });

  it("primeiroLugarLivre com startsAt em -03:00 compara a linha 0 de cada lugar", async () => {
    const startsAtFuso = "2026-11-25T14:00:00-03:00";
    vi.mocked(googleRpc).mockImplementation(async (_db: unknown, _nome: string, params: Record<string, unknown>) => {
      const pSpace = params.p_space as string | undefined;
      if (pSpace === SALA_B) return [{ available: false, starts_at: startsAtFuso, reason: "space_capacity_reached" }];
      if (pSpace === SALA_A) return [{ available: true, starts_at: startsAtFuso, space_id: SALA_A, reason: null }];
      return [];
    });

    const lugar = await primeiroLugarLivre({} as SupabaseClient, ORG, servicoComSalas, startsAtFuso, "owner-1");
    expect(lugar).toEqual({ livre: { id: SALA_A, name: "Sala B" }, motivo: null });
    for (const chamada of vi.mocked(googleRpc).mock.calls) {
      expect(chamada[2].p_starts).toEqual([startsAtFuso]);
    }
  });

  it("primeiroLugarLivre sem sala livre e fora da programação devolve outside_schedule, não lugar ocupado", async () => {
    vi.mocked(googleRpc).mockResolvedValue([{ available: false, starts_at, reason: "outside_schedule" }]);

    const r = await primeiroLugarLivre({} as SupabaseClient, ORG, servicoComSalas, starts_at, "owner-1");
    expect(r).toEqual({ livre: null, motivo: "outside_schedule" });
  });

  it("primeiroLugarLivre só diz space_capacity_reached quando TODAS as salas deram esse motivo", async () => {
    vi.mocked(googleRpc).mockResolvedValue([{ available: false, starts_at, reason: "space_capacity_reached" }]);

    const r = await primeiroLugarLivre({} as SupabaseClient, ORG, servicoComSalas, starts_at, "owner-1");
    expect(r).toEqual({ livre: null, motivo: "space_capacity_reached" });
  });

  it("primeiroLugarLivre com grupo maior que a sala recusa com party_exceeds_space_capacity quando nenhuma sala comporta", async () => {
    vi.mocked(googleRpc).mockResolvedValue([{ available: false, starts_at, reason: "party_exceeds_space_capacity" }]);

    const r = await primeiroLugarLivre({} as SupabaseClient, ORG, servicoComSalas, starts_at, "owner-1", 12);
    expect(r).toEqual({ livre: null, motivo: "party_exceeds_space_capacity" });
    for (const chamada of vi.mocked(googleRpc).mock.calls) {
      expect(chamada[2].p_party).toBe(12);
    }
  });

  it("primeiroLugarLivre escolhe a sala que comporta o grupo quando há outra", async () => {
    // lugaresDoServico ordena: Sala A (SALA_B), Sala B (SALA_A), Sala C (SALA_C)
    vi.mocked(googleRpc).mockImplementation(async (_db: unknown, _nome: string, params: Record<string, unknown>) => {
      const pSpace = params.p_space as string | undefined;
      const pParty = params.p_party as number | undefined;
      if (pSpace === SALA_B) return [{ available: false, starts_at, reason: "party_exceeds_space_capacity" }];
      if (pSpace === SALA_A && pParty === 4) return [{ available: true, starts_at, space_id: SALA_A, reason: null }];
      if (pSpace === SALA_A && pParty === 12) return [{ available: false, starts_at, reason: "party_exceeds_space_capacity" }];
      if (pSpace === SALA_C && pParty === 4) return [{ available: true, starts_at, space_id: SALA_C, reason: null }];
      return [];
    });

    const lugar = await primeiroLugarLivre({} as SupabaseClient, ORG, servicoComSalas, starts_at, "owner-1", 4);
    expect(lugar).toEqual({ livre: { id: SALA_A, name: "Sala B" }, motivo: null });
    expect(googleRpc).toHaveBeenCalledTimes(3);
  });

  it("lugaresDoServico ordena por nome pt-BR", () => {
    expect(lugaresDoServico(servicoComSalas)).toEqual([
      { id: SALA_B, name: "Sala A", sector: null },
      { id: SALA_A, name: "Sala B", sector: null },
      { id: SALA_C, name: "Sala C", sector: "Térreo" },
    ]);
  });
});

describe("consulta acima do teto de 500 horários (#7048)", () => {
  // Seg–sex 8h–18h e sábado 8h–12h, passo de 30 min: 20 por dia de semana e 8
  // no sábado. Um mês (42 dias, 6 semanas fechadas) gera 648 horários — acima
  // do teto de 500 que derrubava a visão de Mês da Agenda (#7048).
  const gradeCheia: DadosDoServico = {
    event_type_id: "10000000-0000-4000-8000-000000000009" as DadosDoServico["event_type_id"],
    name: "Grade cheia", slug: "grade-cheia", is_active: true, service_enabled: true,
    booking_mode: "individual", service_capacity: null, service_timezone: "America/Sao_Paulo",
    duration_minutes: 30, slot_interval_minutes: 30, service_revision: 1, requires_confirmation: false,
    destination_calendar_id: null, service_publication_mode: "none", google_event_uses_slot: false,
    schedule: [
      ...[1, 2, 3, 4, 5].map((weekday) => ({
        weekday, timing_kind: "window" as const, start_minute: 480, end_minute: 1080, capacity_rule: "inherit" as const,
      })),
      { weekday: 6, timing_kind: "window", start_minute: 480, end_minute: 720, capacity_rule: "inherit" },
    ],
    professionals: [], resources: [], calendar_sources: [],
  };
  // De segunda 02/11/2026 a segunda 14/12/2026 (meia-noite em São Paulo): 42 dias.
  const mesDe = new Date("2026-11-02T03:00:00.000Z");
  const mesAte = new Date("2026-12-14T03:00:00.000Z");
  const linhasDaPrevia = async (_db: unknown, _nome: string, params: Record<string, unknown>) =>
    (params.p_starts as string[]).map((s) => ({ available: true, starts_at: s, reason: null }));

  it("visão de Mês com 648 horários passa, dividida em blocos de até 500", async () => {
    vi.mocked(googleRpc).mockImplementation(linhasDaPrevia);

    const resultado = await consultarServico({} as SupabaseClient, ORG, gradeCheia, { de: mesDe, ate: mesAte, agora });

    expect(resultado.candidates).toHaveLength(648);
    // 648 horários → dois blocos (500 + 148), sem p_space.
    expect(googleRpc).toHaveBeenCalledTimes(2);
    const enviados = vi.mocked(googleRpc).mock.calls.flatMap((chamada) => chamada[2].p_starts as string[]);
    expect(enviados).toHaveLength(648);
    expect(new Set(enviados).size).toBe(648);
    for (const chamada of vi.mocked(googleRpc).mock.calls) {
      expect((chamada[2].p_starts as string[]).length).toBeLessThanOrEqual(500);
    }
    expect(resultado.availability).toHaveLength(648);
  });

  it("até 500 horários a chamada continua a mesma: um bloco só", async () => {
    vi.mocked(googleRpc).mockImplementation(linhasDaPrevia);

    // Uma semana fechada: 5 × 20 + 8 = 108 horários.
    const resultado = await consultarServico({} as SupabaseClient, ORG, gradeCheia,
      { de: new Date("2026-11-02T03:00:00.000Z"), ate: new Date("2026-11-09T03:00:00.000Z"), agora });

    expect(resultado.candidates).toHaveLength(108);
    expect(googleRpc).toHaveBeenCalledTimes(1);
  });

  it("os recortes de de/ate do pedido valem dia a dia como antes", async () => {
    vi.mocked(googleRpc).mockImplementation(linhasDaPrevia);

    // Pedindo de 10h de segunda a 12h de quarta (São Paulo): 16 + 20 + 8 horários.
    const resultado = await consultarServico({} as SupabaseClient, ORG, gradeCheia,
      { de: new Date("2026-11-02T13:00:00.000Z"), ate: new Date("2026-11-04T15:00:00.000Z"), agora });

    expect(resultado.candidates).toHaveLength(44);
    expect(resultado.candidates[0]?.starts_at).toBe("2026-11-02T13:00:00.000Z");
    expect(resultado.candidates.at(-1)?.starts_at).toBe("2026-11-04T14:30:00.000Z");
  });

  it("a recusa do período acima de 62 dias fica de pé antes de qualquer consulta (#7048)", async () => {
    vi.mocked(googleRpc).mockImplementation(linhasDaPrevia);

    // 63 dias: acima do teto do período inteiro, avaliado em candidatosDiaADia.
    await expect(consultarServico({} as SupabaseClient, ORG, gradeCheia,
      { de: new Date("2026-11-02T03:00:00.000Z"), ate: new Date("2027-01-04T03:00:00.000Z"), agora }))
      .rejects.toThrow("Período ou fuso inválido.");
    // A recusa acontece antes de qualquer chamada ao banco.
    expect(googleRpc).not.toHaveBeenCalled();
  });

  it("na borda do teto, 62 dias fechados passam (#7048)", async () => {
    vi.mocked(googleRpc).mockImplementation(linhasDaPrevia);

    // De 02/11 a 03/01 são 62 dias exatos: a trava é `>` e não recusa.
    const resultado = await consultarServico({} as SupabaseClient, ORG, gradeCheia,
      { de: new Date("2026-11-02T03:00:00.000Z"), ate: new Date("2027-01-03T03:00:00.000Z"), agora });

    expect(resultado.candidates.length).toBeGreaterThan(0);
    expect(googleRpc).toHaveBeenCalled();
  });

  it("com salas e mês cheio, cada sala consulta em blocos e a junção segue alinhada", async () => {
    const comSalas: DadosDoServico = {
      ...gradeCheia,
      resources: [
        { resource_id: SALA_B, units: 1, kind: "space", name: "Sala A", sector: null },
        { resource_id: SALA_A, units: 1, kind: "space", name: "Sala B", sector: null },
      ],
    };
    vi.mocked(googleRpc).mockImplementation(async (_db: unknown, _nome: string, params: Record<string, unknown>) =>
      (params.p_starts as string[]).map((s) => (params.p_space === SALA_A
        ? { available: true, starts_at: s, space_id: SALA_A, reason: null }
        : { available: false, starts_at: s, reason: "space_capacity_reached" })));

    const resultado = await consultarServico({} as SupabaseClient, ORG, comSalas, { de: mesDe, ate: mesAte, agora });

    // 2 salas × 2 blocos (500 + 148) = 4 chamadas, todas dentro do teto.
    expect(googleRpc).toHaveBeenCalledTimes(4);
    for (const chamada of vi.mocked(googleRpc).mock.calls) {
      expect((chamada[2].p_starts as string[]).length).toBeLessThanOrEqual(500);
    }
    const linha = resultado.availability[0]!;
    expect(linha.available).toBe(true);
    expect(linha.free_spaces).toEqual([{ id: SALA_A, name: "Sala B", sector: null }]);
  });
});
