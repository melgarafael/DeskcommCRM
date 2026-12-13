import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

import { wallClock } from "@/lib/agent-engine/pacing/relogio-de-parede";

import {
  RITMO_DO_LOTE_PADRAO,
  diasDoLote,
  ritmoDoLoteSchema,
  vagaDoLote,
} from "./ritmo-do-lote";

// 10/03/2026 10:05 em São Paulo (UTC-3) — janela do dia ainda aberta, que é o
// caso em que a rajada acontecia: o lote precisa começar AMANHÃ, não hoje.
const AGORA = new Date("2026-03-10T13:05:00.000Z");
const RITMO_5 = { por_dia: 5, hora_inicio: 10, hora_fim: 18, fuso: "America/Sao_Paulo" };

describe("ritmo do lote (#5349)", () => {
  it("a primeira vaga é amanhã na abertura da janela, nunca hoje", () => {
    const vaga = vagaDoLote(RITMO_5, AGORA, 0);
    expect(vaga.dia).toBe(1);
    expect(vaga.vaga).toBe(0);
    expect(vaga.next_eval_at.toISOString()).toBe("2026-03-11T13:00:00.000Z");
    const parede = wallClock(vaga.next_eval_at, RITMO_5.fuso);
    expect([parede.h, parede.mi]).toEqual([10, 0]);
  });

  it("5 por dia distribui as vagas dentro da janela e só vira o dia na sexta", () => {
    // 8 h de janela / 5 vagas = 96 min entre vagas.
    const quinta = vagaDoLote(RITMO_5, AGORA, 4);
    const parede = wallClock(quinta.next_eval_at, RITMO_5.fuso);
    expect([parede.h, parede.mi]).toEqual([16, 24]);
    expect(quinta.dia).toBe(1);

    const sexta = vagaDoLote(RITMO_5, AGORA, 5);
    expect(sexta.dia).toBe(2);
    expect(sexta.vaga).toBe(0);
    const paredeSexta = wallClock(sexta.next_eval_at, RITMO_5.fuso);
    expect([paredeSexta.h, paredeSexta.mi]).toEqual([10, 0]);
    expect(sexta.next_eval_at.toISOString()).toBe("2026-03-12T13:00:00.000Z");
  });

  it("92 contatos com 5 por dia ocupam 19 dias", () => {
    expect(diasDoLote(RITMO_5, 92)).toBe(19);
    const ultima = vagaDoLote(RITMO_5, AGORA, 91);
    expect(ultima.dia).toBe(19);
    expect(ultima.vaga).toBe(1);
  });

  it("o padrão é o exemplo da issue: 20 por dia, 10h–18h", () => {
    expect(RITMO_DO_LOTE_PADRAO.por_dia).toBe(20);
    expect(RITMO_DO_LOTE_PADRAO.hora_inicio).toBe(10);
    // O fuso NÃO tem default no schema (#5411): o padrão vem da organização.
    expect(ritmoDoLoteSchema.parse({})).toEqual({
      por_dia: 20,
      hora_inicio: 10,
      hora_fim: 18,
    });
  });

  it("aceita fuso ausente no corpo — quem resolve é a rota, pelo fuso da organização", () => {
    const semFuso = ritmoDoLoteSchema.parse({ por_dia: 5 });
    expect(semFuso).not.toHaveProperty("fuso");
    expect(ritmoDoLoteSchema.parse({ por_dia: 5, fuso: "America/Manaus" })).toMatchObject({
      fuso: "America/Manaus",
    });
  });

  it("o fragmento de .changes declara que o teto de por_dia vale POR LOTE", () => {
    // A saída escolhida para o "teto entre lotes" (#5411): em vez de contar o
    // que já está agendado — o que exigiria cruzar `followup_enrollments` com a
    // conversa mais recente de cada contato e uma contagem por dia/número —, o
    // limite é declarado por lote. Este teste prende o texto: se a declaração
    // sair do fragmento, o contrato com quem lê a mudança some sem aviso.
    const fragmento = readFileSync(
      new URL("../../.changes/5349-ritmo-do-lote.md", import.meta.url),
      "utf8",
    );
    expect(fragmento).toMatch(/por lote/i);
    expect(fragmento).toMatch(/dois lotes/i);
  });

  it("recusa janela invertida e teto fora da faixa", () => {
    expect(
      ritmoDoLoteSchema.safeParse({ hora_inicio: 18, hora_fim: 9 }).success,
    ).toBe(false);
    expect(ritmoDoLoteSchema.safeParse({ por_dia: 0 }).success).toBe(false);
    expect(ritmoDoLoteSchema.safeParse({ por_dia: 101 }).success).toBe(false);
  });
});
