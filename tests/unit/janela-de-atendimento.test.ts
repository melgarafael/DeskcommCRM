/**
 * A janela de atendimento que a tela oferecia e nenhum leitor vivo consultava.
 *
 * O agente desta instalação tinha `08:00–18:00, seg–sex` gravado na versão
 * publicada e respondeu 21:55 de uma terça — porque o único leitor do campo era
 * o dispatcher legado, hoje NO-OP. Estes testes fixam as duas metades do
 * conserto: ler a janela sem nunca virar mordaça, e adiar (não descartar) o
 * turno para a próxima abertura.
 */
import { describe, expect, it } from "vitest";

import {
  inicioDoPeriodoFechado,
  lerJanelaDeAtendimento,
  msAteAJanelaAbrir,
  msAteAJanelaAbrirPulandoFeriado,
  type JanelaDeAtendimento,
} from "@/lib/agent-engine/agent/janela-de-atendimento";
import { versionPatchSchema } from "@/lib/ai/agents/validation";

const COMERCIAL: JanelaDeAtendimento = {
  timezone: "America/Sao_Paulo",
  start: "08:00",
  end: "18:00",
  weekdays: [1, 2, 3, 4, 5],
};

const triggerCom = (bh: unknown) => ({ events: ["message"], filters: { business_hours: bh } });

/** Terça-feira 2026-08-18, no fuso de São Paulo (UTC-3). */
const terca = (hhmm: string) => new Date(`2026-08-18T${hhmm}:00-03:00`);

describe("lerJanelaDeAtendimento", () => {
  it("lê a janela declarada na versão publicada", () => {
    expect(lerJanelaDeAtendimento(triggerCom(COMERCIAL))).toEqual(COMERCIAL);
  });

  it("sem business_hours é sem janela (atende sempre)", () => {
    expect(lerJanelaDeAtendimento(triggerCom(null))).toBeNull();
    expect(lerJanelaDeAtendimento({ events: ["message"] })).toBeNull();
    expect(lerJanelaDeAtendimento(null)).toBeNull();
  });

  it("FALHA ABERTA em config quebrada — nunca vira mordaça", () => {
    const quebradas: unknown[] = [
      { ...COMERCIAL, timezone: "Marte/Olympus" }, // fuso que o ambiente não conhece
      { ...COMERCIAL, start: "8h" }, // hora fora do formato
      { ...COMERCIAL, weekdays: [] }, // nenhum dia
      { ...COMERCIAL, weekdays: [9, -1] }, // dias fora de 0–6
      { ...COMERCIAL, start: "22:00", end: "02:00" }, // vira a meia-noite: não suportado
      { ...COMERCIAL, start: "18:00", end: "18:00" }, // janela de duração zero
    ];
    for (const bh of quebradas) {
      expect(lerJanelaDeAtendimento(triggerCom(bh))).toBeNull();
    }
  });
});

describe("msAteAJanelaAbrir", () => {
  it("dentro da janela devolve null (o turno segue)", () => {
    expect(msAteAJanelaAbrir(COMERCIAL, terca("09:30"))).toBeNull();
    expect(msAteAJanelaAbrir(COMERCIAL, terca("08:00"))).toBeNull(); // borda de abertura
  });

  it("depois do fechamento espera até a manhã seguinte", () => {
    // 21:55 de terça — o horário real do defeito. Abre 08:00 de quarta: 10h05.
    expect(msAteAJanelaAbrir(COMERCIAL, terca("21:55"))).toBe((10 * 60 + 5) * 60_000);
  });

  it("antes da abertura espera só até as 08:00 do mesmo dia", () => {
    expect(msAteAJanelaAbrir(COMERCIAL, terca("06:30"))).toBe(90 * 60_000);
  });

  it("18:00 em ponto já está fechado (o fim é exclusivo)", () => {
    expect(msAteAJanelaAbrir(COMERCIAL, terca("18:00"))).toBe((14 * 60) * 60_000);
  });

  it("sexta à noite pula o fim de semana e cai na segunda", () => {
    const sextaTarde = new Date("2026-08-21T19:00:00-03:00");
    // 19h sexta → 08h segunda = 61h.
    expect(msAteAJanelaAbrir(COMERCIAL, sextaTarde)).toBe(61 * 60 * 60_000);
  });

  it("o fuso da janela é o que vale, não o do servidor", () => {
    // 23:00 UTC de terça = 20:00 em São Paulo → fechado, abre 08:00 de quarta (12h).
    expect(msAteAJanelaAbrir(COMERCIAL, new Date("2026-08-18T23:00:00Z"))).toBe(12 * 60 * 60_000);
  });
});

// ─── Horário por dia da semana e janela que passa da meia-noite (#6313) ─────

const NOTURNA_CFG = {
  timezone: "America/Sao_Paulo",
  start: "08:00",
  end: "18:00",
  // Quarta a sexta usam o par de sempre; segunda tem horário próprio noturno.
  weekdays: [3, 4, 5],
  horario_por_dia: {
    1: { start: "18:00", end: "08:00" },
  },
};

const FIM_DE_SEMANA_CFG = {
  timezone: "America/Sao_Paulo",
  start: "08:00",
  end: "18:00",
  weekdays: [1, 2, 3, 4, 5],
  horario_por_dia: {
    6: { start: "00:00", end: "00:00" }, // sábado inteiro
    0: { start: "10:00", end: "12:00" }, // domingo só de manhã
  },
};

const HORA = 60 * 60_000;

function janelaValida(bh: unknown): JanelaDeAtendimento {
  const janela = lerJanelaDeAtendimento(triggerCom(bh));
  if (janela === null) throw new Error("esperava janela válida");
  return janela;
}

describe("lerJanelaDeAtendimento — horario_por_dia", () => {
  it("lê o horário por dia sem perder o par de sempre", () => {
    const janela = janelaValida(NOTURNA_CFG);
    expect(janela.start).toBe("08:00");
    expect(janela.end).toBe("18:00");
    expect(janela.weekdays).toEqual([3, 4, 5]);
    expect(janela.horarioPorDia).toEqual({ 1: { start: "18:00", end: "08:00" } });
  });

  it("sem o campo (ou vazio) o resultado é idêntico ao de hoje", () => {
    expect(lerJanelaDeAtendimento(triggerCom(COMERCIAL))).toEqual(COMERCIAL);
    expect(lerJanelaDeAtendimento(triggerCom({ ...COMERCIAL, horario_por_dia: {} }))).toEqual(
      COMERCIAL,
    );
    expect(lerJanelaDeAtendimento(triggerCom({ ...COMERCIAL, horario_por_dia: null }))).toEqual(
      COMERCIAL,
    );
  });

  it("formato inválido em horario_por_dia vira SEM JANELA (falha aberta)", () => {
    const quebrados: unknown[] = [
      { ...COMERCIAL, horario_por_dia: "ê" },
      { ...COMERCIAL, horario_por_dia: [] },
      { ...COMERCIAL, horario_por_dia: { 7: { start: "08:00", end: "18:00" } } },
      { ...COMERCIAL, horario_por_dia: { seg: { start: "08:00", end: "18:00" } } },
      { ...COMERCIAL, horario_por_dia: { 1: null } },
      { ...COMERCIAL, horario_por_dia: { 1: { start: "8h", end: "18:00" } } },
      { ...COMERCIAL, horario_por_dia: { 1: { start: "18:00", end: "25:00" } } },
      { ...COMERCIAL, horario_por_dia: { 1: { start: "18:00" } } },
      // O par de SEMPRE continua recusado mesmo com horario_por_dia presente.
      {
        ...COMERCIAL,
        start: "22:00",
        end: "02:00",
        horario_por_dia: { 1: { start: "08:00", end: "18:00" } },
      },
    ];
    for (const bh of quebrados) {
      expect(lerJanelaDeAtendimento(triggerCom(bh))).toBeNull();
    }
  });

  it("o Zod preserva horario_por_dia ao salvar a versão e recusa forma torta", () => {
    const ok = versionPatchSchema.safeParse({
      trigger_config: { filters: { business_hours: NOTURNA_CFG } },
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(lerJanelaDeAtendimento(ok.data.trigger_config)?.horarioPorDia).toEqual({
        1: { start: "18:00", end: "08:00" },
      });
    }
    const torto = versionPatchSchema.safeParse({
      trigger_config: {
        filters: { business_hours: { ...COMERCIAL, horario_por_dia: { 1: { start: "8h", end: "18:00" } } } },
      },
    });
    expect(torto.success).toBe(false);
  });
});

describe("msAteAJanelaAbrir — janela que passa da meia-noite", () => {
  const noturna = janelaValida(NOTURNA_CFG);

  it("aberta à noite do dia em que começa e na madrugada seguinte", () => {
    // Segunda 17/08/2026, 20:00 BRT — dentro da janela de segunda.
    expect(msAteAJanelaAbrir(noturna, new Date("2026-08-17T20:00:00-03:00"))).toBeNull();
    // Terça 18/08/2026, 02:00 BRT — ainda a janela que COMEÇOU na segunda.
    expect(msAteAJanelaAbrir(noturna, new Date("2026-08-18T02:00:00-03:00"))).toBeNull();
  });

  it("fecha às 08:00 do dia seguinte (o fim é exclusivo)", () => {
    const terca = (hhmm: string) => new Date(`2026-08-18T${hhmm}:00-03:00`);
    // 08:00 em ponto já fechou; próxima abertura é quarta 08:00 (terça não tem janela).
    expect(msAteAJanelaAbrir(noturna, terca("08:00"))).toBe(24 * HORA);
    // 09:00 de terça → quarta 08:00 = 23h.
    expect(msAteAJanelaAbrir(noturna, terca("09:00"))).toBe(23 * HORA);
  });

  it("antes da abertura do próprio dia espera até as 18:00", () => {
    // Segunda 10:00 → abre 18:00 = 8h.
    expect(msAteAJanelaAbrir(noturna, new Date("2026-08-17T10:00:00-03:00"))).toBe(8 * HORA);
  });

  it("dia inteiro 00:00–00:00 no sábado e domingo com horário próprio", () => {
    const fimDeSemana = janelaValida(FIM_DE_SEMANA_CFG);
    // Sábado 22/08/2026, meio-dia e 23:59 — abertos o dia todo.
    expect(msAteAJanelaAbrir(fimDeSemana, new Date("2026-08-22T12:00:00-03:00"))).toBeNull();
    expect(msAteAJanelaAbrir(fimDeSemana, new Date("2026-08-22T23:59:00-03:00"))).toBeNull();
    // Domingo 23/08/2026, 00:00 — o sábado inteiro terminou; domingo só abre às 10:00.
    expect(msAteAJanelaAbrir(fimDeSemana, new Date("2026-08-23T00:00:00-03:00"))).toBe(10 * HORA);
    // Domingo 11:00 — aberto (10:00–12:00).
    expect(msAteAJanelaAbrir(fimDeSemana, new Date("2026-08-23T11:00:00-03:00"))).toBeNull();
    // Domingo 13:00 — fechou; próxima abertura é segunda 08:00 = 19h.
    expect(msAteAJanelaAbrir(fimDeSemana, new Date("2026-08-23T13:00:00-03:00"))).toBe(19 * HORA);
  });

  it("dia ausente do horario_por_dia usa o par de sempre", () => {
    const fimDeSemana = janelaValida(FIM_DE_SEMANA_CFG);
    // Segunda 24/08/2026, 10:00 — fecha às 18:00: aberto. 19:00 → terça 08:00 = 13h.
    expect(msAteAJanelaAbrir(fimDeSemana, new Date("2026-08-24T10:00:00-03:00"))).toBeNull();
    expect(msAteAJanelaAbrir(fimDeSemana, new Date("2026-08-24T19:00:00-03:00"))).toBe(13 * HORA);
  });
});

describe("inicioDoPeriodoFechado — janela que passa da meia-noite", () => {
  const noturna = janelaValida(NOTURNA_CFG);

  it("aberta na madrugada de terça, o período fechado começou na sexta 18:00", () => {
    // Terça 18/08/2026 02:00 BRT. Antes da janela de segunda 18:00, o último
    // fechamento foi sexta 14/08/2026 18:00 BRT (21:00 UTC).
    const inicio = inicioDoPeriodoFechado(noturna, new Date("2026-08-18T02:00:00-03:00"));
    expect(inicio).toEqual(new Date("2026-08-14T21:00:00.000Z"));
  });

  it("fechada às 09:00 de terça, o período começou às 08:00 do mesmo dia", () => {
    const inicio = inicioDoPeriodoFechado(noturna, new Date("2026-08-18T09:00:00-03:00"));
    expect(inicio).toEqual(new Date("2026-08-18T11:00:00.000Z"));
  });
});

describe("msAteAJanelaAbrirPulandoFeriado — feriado pertence ao dia em que a janela começa", () => {
  const noturna = janelaValida(NOTURNA_CFG);
  const feriadoEm = (diaCivil: string) => (instante: Date) =>
    instante.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }) === diaCivil;

  it("janela 18h–8h que começou na véspera de um feriado ATENDE na madrugada do feriado", () => {
    // Terça 18/08/2026 é feriado; a janela começou segunda 17/08 às 18:00.
    expect(
      msAteAJanelaAbrirPulandoFeriado(
        noturna,
        new Date("2026-08-18T02:00:00-03:00"),
        feriadoEm("2026-08-18"),
      ),
    ).toBeNull();
  });

  it("janela que COMEÇA no feriado não atende e espera a próxima abertura não-feriado", () => {
    // Segunda 17/08/2026 é feriado; agora 19:00 dentro da janela que começa nele.
    // Próxima abertura: quarta 19/08 08:00 → 37h.
    expect(
      msAteAJanelaAbrirPulandoFeriado(
        noturna,
        new Date("2026-08-17T19:00:00-03:00"),
        feriadoEm("2026-08-17"),
      ),
    ).toBe(37 * HORA);
  });

  it("abertura que cai no feriado é pulada (domingo 20h → quarta 08h = 60h)", () => {
    expect(
      msAteAJanelaAbrirPulandoFeriado(
        noturna,
        new Date("2026-08-16T20:00:00-03:00"),
        feriadoEm("2026-08-17"),
      ),
    ).toBe(60 * HORA);
  });
});
