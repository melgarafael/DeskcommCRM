/**
 * #4595 (saída 2) — o gatilho de tempo sabe DIA DA SEMANA e HORA.
 *
 * O que este arquivo vigia, em ordem:
 *
 *  1. a expressão entra pela porta e sai igual (validação na entrada);
 *  2. "sexta às 18h" dispara na sexta às 18h e NÃO na quinta às 18h;
 *  3. os modos de antes continuam idênticos — sem agenda, todo dia e toda hora
 *     da varredura; só hora, todo dia naquela hora;
 *  4. o relógio é o da ORGANIZAÇÃO, não o do servidor;
 *  5. expressão torta é recusada com mensagem, nunca "consertada" em silêncio.
 */
import { describe, expect, it } from "vitest";

import {
  DIAS_DA_SEMANA,
  MENSAGEM_DA_AGENDA_INVALIDA,
  agendaDoGatilho,
  eDiaEHoraDaAgenda,
  lerAgendaDoGatilho,
} from "./gatilho-de-agenda";
import { eHoraDoDisparoDaAgenda } from "./cron-de-data";
import { configDaEtapaParada, configDoSilencio } from "./gatilhos-de-tempo";
import { updateAutomationRuleSchema } from "@/lib/schemas/webhooks";

const SILENCIO = { dias: 7, direcao: "do_cliente" } as const;

describe("#4595 — a expressão de agenda do gatilho de tempo", () => {
  it("lê a agenda de sexta às 18h nos DOIS gatilhos de tempo", () => {
    expect(configDoSilencio({ ...SILENCIO, agenda: { dias: [5], hora: 18 } })?.agenda).toEqual({
      dias: [5],
      hora: 18,
    });
    expect(configDaEtapaParada({ dias: 3, agenda: { dias: [5], hora: 18 } })?.agenda).toEqual({
      dias: [5],
      hora: 18,
    });
  });

  it("sem agenda, a regra lida continua sendo EXATAMENTE a de hoje", () => {
    // Byte a byte: a chave nem aparece quando não há restrição de relógio.
    expect(configDoSilencio(SILENCIO)).not.toHaveProperty("agenda");
    expect(configDaEtapaParada({ dias: 3 })).not.toHaveProperty("agenda");
  });

  it("dias repetidos e fora de ordem viram a mesma agenda, uma vez cada", () => {
    expect(agendaDoGatilho({ dias: [5, 1, 5], hora: 18 })).toEqual({ dias: [1, 5], hora: 18 });
    // Lista vazia é "todo dia" — é o modo antigo (só hora, diário).
    expect(agendaDoGatilho({ dias: [], hora: 7 })).toEqual({ dias: [], hora: 7 });
    expect(agendaDoGatilho({ hora: 7 })).toEqual({ dias: [], hora: 7 });
  });
});

describe("#4595 — é hora de disparar agora?", () => {
  const agenda = { dias: [5], hora: 18 };

  // 2026-12-04 é uma SEXTA-FEIRA; 2026-12-03 é quinta.
  const sexta18 = { ano: 2026, mes: 12, dia: 4, hora: 18 };
  const quinta18 = { ano: 2026, mes: 12, dia: 3, hora: 18 };

  it("dispara na sexta às 18h e não na quinta às 18h", () => {
    expect(eDiaEHoraDaAgenda(agenda, sexta18)).toBe(true);
    expect(eDiaEHoraDaAgenda(agenda, quinta18)).toBe(false);
  });

  it("não dispara na sexta em outra hora", () => {
    expect(eDiaEHoraDaAgenda(agenda, { ...sexta18, hora: 17 })).toBe(false);
    expect(eDiaEHoraDaAgenda(agenda, { ...sexta18, hora: 19 })).toBe(false);
  });

  it("os modos antigos: sem agenda dispara sempre; só hora dispara todo dia naquela hora", () => {
    expect(eDiaEHoraDaAgenda(null, quinta18)).toBe(true);
    expect(eDiaEHoraDaAgenda(undefined, { ...sexta18, hora: 3 })).toBe(true);
    const soHora = { dias: [], hora: 18 };
    expect(eDiaEHoraDaAgenda(soHora, sexta18)).toBe(true);
    expect(eDiaEHoraDaAgenda(soHora, quinta18)).toBe(true);
    expect(eDiaEHoraDaAgenda(soHora, { ...quinta18, hora: 9 })).toBe(false);
  });

  it("a régua do dia é domingo = 0, a mesma da recorrência", () => {
    expect([...DIAS_DA_SEMANA]).toEqual([0, 1, 2, 3, 4, 5, 6]);
    // 2026-12-06 é domingo.
    expect(eDiaEHoraDaAgenda({ dias: [0], hora: 9 }, { ano: 2026, mes: 12, dia: 6, hora: 9 })).toBe(
      true,
    );
  });
});

describe("#4595 — o fuso é o da ORGANIZAÇÃO, não o do servidor", () => {
  it("a mesma regra vale no relógio de parede de quem a escreveu", () => {
    const agenda = { dias: [5], hora: 18 };
    // 2026-12-04T21:00Z = sexta 18h em São Paulo (UTC-3) e sexta 22h em Lisboa.
    const instante = new Date("2026-12-04T21:00:00.000Z");
    expect(eHoraDoDisparoDaAgenda(agenda, instante, "America/Sao_Paulo")).toBe(true);
    // Em Tóquio (UTC+9) esse instante já é sábado 06h — o dia da semana muda.
    expect(eHoraDoDisparoDaAgenda(agenda, instante, "Asia/Tokyo")).toBe(false);
  });

  it("a virada do dia não é a do servidor: 23h de Brasília ainda é sexta", () => {
    const agenda = { dias: [5], hora: 23 };
    // 2026-12-05T02:30Z = sexta 23h30 em São Paulo; sábado 03h30 em Lisboa.
    const instante = new Date("2026-12-05T02:30:00.000Z");
    expect(eHoraDoDisparoDaAgenda(agenda, instante, "America/Sao_Paulo")).toBe(true);
    expect(eHoraDoDisparoDaAgenda(agenda, instante, "Europe/Lisbon")).toBe(false);
  });

  it("sem agenda, o fuso não muda nada", () => {
    const instante = new Date("2026-12-05T02:30:00.000Z");
    for (const fuso of ["America/Sao_Paulo", "Asia/Tokyo", "Europe/Lisbon"]) {
      expect(eHoraDoDisparoDaAgenda(null, instante, fuso)).toBe(true);
    }
  });
});

describe("#4595 — expressão inválida é recusada, não 'consertada'", () => {
  it("recusa dia fora de 0–6, hora fora de 0–23 e hora que não é inteira", () => {
    expect(agendaDoGatilho({ dias: [7], hora: 18 })).toBeNull();
    expect(agendaDoGatilho({ dias: [5], hora: 24 })).toBeNull();
    expect(agendaDoGatilho({ dias: [5], hora: 18.5 })).toBeNull();
    expect(agendaDoGatilho({ dias: [5] })).toBeNull();
    expect(agendaDoGatilho({ dias: "sexta", hora: 18 })).toBeNull();
    expect(agendaDoGatilho([])).toBeNull();
  });

  it("linha torta derruba SÓ a regra: o parser do gatilho devolve null com a mensagem pronta", () => {
    expect(configDoSilencio({ ...SILENCIO, agenda: { dias: [9], hora: 18 } })).toBeNull();
    expect(configDaEtapaParada({ dias: 3, agenda: { hora: 99 } })).toBeNull();
    expect(lerAgendaDoGatilho({ dias: [5], hora: 18 }).estado).toBe("ok");
    expect(lerAgendaDoGatilho({ dias: [5], hora: 18.5 }).estado).toBe("invalida");
    expect(MENSAGEM_DA_AGENDA_INVALIDA).toContain("domingo a sábado");
    expect(MENSAGEM_DA_AGENDA_INVALIDA).toContain("0 a 23");
  });

  it("ausente não é inválida: é o modo antigo", () => {
    expect(lerAgendaDoGatilho(undefined).estado).toBe("ausente");
    expect(lerAgendaDoGatilho(null).estado).toBe("ausente");
  });

  it("a PORTA da API recusa a agenda torta com a frase própria", () => {
    const recusa = updateAutomationRuleSchema.safeParse({
      trigger_event: "lead.silent_for",
      trigger_config: { dias: 7, direcao: "do_cliente", agenda: { dias: [9], hora: 18 } },
    });
    expect(recusa.success).toBe(false);
    const mensagens = recusa.success ? [] : recusa.error.issues.map((i) => i.message);
    expect(mensagens).toContain(MENSAGEM_DA_AGENDA_INVALIDA);
  });

  it("a PORTA aceita a agenda de sexta às 18h (e a grava como veio)", () => {
    const aceita = updateAutomationRuleSchema.safeParse({
      trigger_event: "lead.silent_for",
      trigger_config: { dias: 7, direcao: "do_cliente", agenda: { dias: [5], hora: 18 } },
    });
    expect(aceita.success).toBe(true);
    expect(aceita.success && aceita.data.trigger_config?.agenda).toEqual({ dias: [5], hora: 18 });
  });
});
