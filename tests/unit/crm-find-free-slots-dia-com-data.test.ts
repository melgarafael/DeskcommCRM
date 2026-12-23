import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { SupabaseClient } from "@supabase/supabase-js";

import type * as AgendaConsulta from "@/lib/agenda/consulta";
import type { ResultadoDaConsulta } from "@/lib/agenda/consulta";
import type { McpContext } from "@/lib/mcp/types";

/**
 * `crm_find_free_slots` — o `dia` do RETORNO é uma DATA COMPLETA (#2889).
 *
 * ─── O defeito, medido na auditoria da issue ──────────────────────────────────
 *
 * Modelos GPT (OpenRouter) preenchem TODO campo opcional: a auditoria
 * `mcp.tool_called` mostra `{"dia":"<hoje>","dias_a_frente":62,...}` em todas as
 * chamadas de um turno. A janela foi consertada no #2921 (`dia` + `dias_a_frente`
 * cobre o período), mas o contrato de VOLTA continuou sem o que o modelo precisa
 * para falar de datas: o horário trazia `inicio` (instante UTC), `fim` e `quando`
 * — e `quando` é fala humana, sem ANO (`"quinta-feira 04/09 às 14:00"`).
 *
 * Resultado com modelo que relê o próprio payload em vez de raciocinar sobre
 * `inicio`: o dia volta sem data ("quinta", "dia 04/09") e, numa janela de 62
 * dias, 04/09 pode ser deste ano ou do próximo. Nenhum campo do retorno é uma
 * data civil completa — o modelo tem de derivá-la, que é exatamente o cálculo
 * que ele erra.
 *
 * O conserto é de CONTRATO da ferramenta, não de prompt: todo horário publicado
 * passa a trazer `dia` em `YYYY-MM-DD`, no fuso da REGRA — a mesma régua do
 * filtro e do `quando`. Qualquer modelo, inclusive o que preenche todos os
 * opcionais, recebe a data pronta.
 */
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", () => ({
  marcarAgendamentoHandler: vi.fn(),
  alterarAgendamentoHandler: vi.fn(),
  cancelarAgendamentoHandler: vi.fn(),
}));

vi.mock("@/lib/agenda/consulta", async (original) => {
  const real = await original<typeof AgendaConsulta>();
  return {
    ...real,
    horariosLivresDaOrg: vi.fn(),
    listaAgendamentos: vi.fn(),
    idDoTipoPorSlug: vi.fn(),
  };
});

const { horariosLivresDaOrg } = await import("@/lib/agenda/consulta");
const { crmFindFreeSlots } = await import("@/lib/mcp/tools/agendamento");

const ctx: McpContext = {
  organizationId: "org-1",
  role: "agent",
  actor: { type: "ai_agent", id: "ag-1", role: "ai_operator" },
  apiTokenId: "tok-1",
  requestId: "req-1",
  supabase: {} as unknown as SupabaseClient,
};

const SUCESSO: ResultadoDaConsulta = {
  ok: true,
  slots: [],
  fusoDaRegra: "America/Sao_Paulo",
  publicouHorarios: true,
  fusoSuposto: false,
  fontesDefasadas: [],
  agendaExternaNuncaLida: false,
  googleCoberturaParcial: false,
};

function respondeCom(r: ResultadoDaConsulta) {
  vi.mocked(horariosLivresDaOrg).mockResolvedValue(r);
}

/** O `dia` que o modelo recebe — o campo que esta issue prova que faltava. */
type HorarioPublicado = { dia?: string; inicio: string; fim: string; quando: string };

describe("crm_find_free_slots: o `dia` do retorno é uma data completa (#2889)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("todo horário traz `dia` em YYYY-MM-DD, no fuso da regra", async () => {
    respondeCom({
      ...SUCESSO,
      slots: [
        { inicio: new Date("2026-09-01T14:00:00Z"), fim: new Date("2026-09-01T14:30:00Z") },
        { inicio: new Date("2026-09-02T17:00:00Z"), fim: new Date("2026-09-02T17:30:00Z") },
      ],
    });

    const r = (await crmFindFreeSlots.handler(
      { event_type_slug: "consulta", dias_a_frente: 7 },
      ctx,
    )) as { horarios: HorarioPublicado[] };

    // `dia` é o campo do contrato: data CIVIL completa, com ano. Sem ele o
    // modelo lê `quando` ("terça-feira 01/09 às 11:00"), que não tem ano, e
    // devolve à pessoa um dia sem data.
    expect(r.horarios.map((h) => h.dia)).toEqual(["2026-09-01", "2026-09-02"]);
    for (const h of r.horarios) {
      expect(h.dia).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("`dia` é o dia CIVIL da regra, não a data UTC do `inicio`", async () => {
    // 21h do dia 13 em Manaus (UTC-4) já é dia 14 em UTC. O horário é do dia
    // 13 para quem atende — e é isso que `dia` tem de dizer, pela mesma régua
    // de `quando` e do filtro de `dia` sozinho.
    respondeCom({
      ...SUCESSO,
      fusoDaRegra: "America/Manaus",
      slots: [{ inicio: new Date("2026-09-14T01:00:00Z"), fim: new Date("2026-09-14T01:30:00Z") }],
    });

    const r = (await crmFindFreeSlots.handler(
      { event_type_slug: "consulta", dias_a_frente: 7 },
      ctx,
    )) as { horarios: HorarioPublicado[] };

    expect(r.horarios[0]?.dia).toBe("2026-09-13");
    expect(r.horarios[0]?.quando).toBe("domingo 13/09 às 21:00");
  });

  it("modelo que preenche opcional com `null` não é recusado pela validação", async () => {
    // O irmão do caso da issue: em vez de omitir, o GPT manda `null`. Com
    // `.optional()` puro o zod recusa a chamada inteira ("expected string,
    // received null") antes do handler — o turno perde a consulta e o agente
    // repete a chamada até desistir.
    const esquema = z.object(crmFindFreeSlots.inputSchema);

    const semDia = esquema.safeParse({ event_type_slug: "consulta", dia: null, dias_a_frente: 7 });
    expect(semDia.success, JSON.stringify(semDia.error?.issues)).toBe(true);
    expect(semDia.data).toMatchObject({ event_type_slug: "consulta", dias_a_frente: 7 });

    const semPeriodo = esquema.safeParse({ event_type_slug: "consulta", dias_a_frente: null });
    expect(semPeriodo.success, JSON.stringify(semPeriodo.error?.issues)).toBe(true);
  });

  it("`dia: null` no handler é ausência, não um recorte vazio", async () => {
    respondeCom({
      ...SUCESSO,
      slots: [{ inicio: new Date("2026-09-01T14:00:00Z"), fim: new Date("2026-09-01T14:30:00Z") }],
    });

    // Chamada DIRETA ao handler (o caminho de quem já parseou): `null` não pode
    // virar `faixaAmplaDoDia(null)` — Data inválida, filtro por `null` e lista
    // vazia, que o modelo lê como "não há horário".
    const r = (await crmFindFreeSlots.handler(
      { event_type_slug: "consulta", dia: null, dias_a_frente: 7 } as never,
      ctx,
    )) as { horarios: HorarioPublicado[] };

    expect(r.horarios.map((h) => h.inicio)).toEqual(["2026-09-01T14:00:00.000Z"]);
    const params = vi.mocked(horariosLivresDaOrg).mock.calls[0]![2];
    expect(Math.round((params.ate.getTime() - params.de.getTime()) / 86_400_000)).toBe(7);
  });
});
