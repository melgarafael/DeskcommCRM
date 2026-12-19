import { describe, expect, it } from "vitest";

import { wallClock } from "@/lib/agent-engine/pacing/relogio-de-parede";

import {
  NUMERO_DESCONHECIDO,
  inscreverEmLote,
  preverEmLote,
  type DbDaInscricaoEmLote,
} from "./inscricao-em-lote";

const AGORA = new Date("2026-03-10T13:05:00.000Z"); // 10:05 em São Paulo
const RITMO_5 = { por_dia: 5, hora_inicio: 10, hora_fim: 18, fuso: "America/Sao_Paulo" };
const NUMERO = "5511900000000";

type Agendado = { contactId: string; nextEvalAt: Date };

function dbFake(opcoes: {
  numeros: Record<string, string | null>;
  leads?: Record<string, string | null>;
  recusar?: (contactId: string) => string | null;
}): DbDaInscricaoEmLote & { agendados: Agendado[] } {
  const agendados: Agendado[] = [];
  return {
    agendados,
    async numeroDoContato(contactId) {
      return opcoes.numeros[contactId] ?? null;
    },
    async contatoDoNegocio(leadId) {
      return opcoes.leads?.[leadId] ?? null;
    },
    async inscreve(contactId, nextEvalAt) {
      const recusa = opcoes.recusar?.(contactId);
      if (recusa) return { ok: false, code: recusa, message: recusa };
      agendados.push({ contactId, nextEvalAt });
      return { ok: true, enrollment_id: `enr-${contactId}` };
    },
  };
}

function diaLocal(data: Date, fuso: string): string {
  const p = wallClock(data, fuso);
  const dd = (n: number) => String(n).padStart(2, "0");
  return `${p.y}-${dd(p.mo)}-${dd(p.d)}`;
}

/** Distribuição dos instantes que CHEGARAM AO BANCO, por dia de parede. */
function porDia(agendados: Agendado[], fuso: string): Map<string, number> {
  const dias = new Map<string, number>();
  for (const a of agendados) {
    const dia = diaLocal(a.nextEvalAt, fuso);
    dias.set(dia, (dias.get(dia) ?? 0) + 1);
  }
  return dias;
}

function contatos(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `contato-${i}`);
}

describe("inscrição em lote com ritmo por número (#5349)", () => {
  it("92 contatos de um número: só 5 começam no primeiro dia, o resto em 19 dias", async () => {
    const lista = contatos(92);
    const db = dbFake({
      numeros: Object.fromEntries(lista.map((c) => [c, NUMERO])),
    });

    const resumo = await inscreverEmLote({ db, clock: () => AGORA }, {
      contactIds: lista,
      ritmo: RITMO_5,
    });

    expect(resumo.aceitos).toBe(92);
    expect(resumo.recusados).toBe(0);
    // A régua é o instante que o banco RECEBEU — não o que a conta devolveu.
    expect(db.agendados).toHaveLength(92);
    const dias = porDia(db.agendados, RITMO_5.fuso);
    expect(Math.max(...dias.values())).toBe(5);
    expect(dias.get("2026-03-11")).toBe(5);
    expect(dias.size).toBe(19);
    expect(dias.get("2026-03-29")).toBe(2);
    expect(resumo.previa).toEqual([
      {
        numero: NUMERO,
        aceitos: 92,
        por_dia: 5,
        dias: 19,
        primeiro_inicio: "2026-03-11T13:00:00.000Z",
        fuso: "America/Sao_Paulo",
      },
    ]);
    // Nada começa antes de amanhã: o lote não despeja na janela de hoje.
    for (const a of db.agendados) {
      expect(a.nextEvalAt.getTime()).toBeGreaterThan(AGORA.getTime());
    }
  });

  it("o ritmo é POR NÚMERO: dois números têm 5 vagas cada no primeiro dia", async () => {
    const lista = contatos(12);
    const numeros: Record<string, string | null> = {};
    lista.forEach((c, i) => {
      numeros[c] = i % 2 === 0 ? "5511900000001" : "5511900000002";
    });
    const db = dbFake({ numeros });

    const resumo = await inscreverEmLote({ db, clock: () => AGORA }, {
      contactIds: lista,
      ritmo: RITMO_5,
    });

    const porNumeroNoPrimeiroDia = new Map<string, number>();
    for (const a of db.agendados) {
      if (diaLocal(a.nextEvalAt, RITMO_5.fuso) !== "2026-03-11") continue;
      const numero = numeros[a.contactId]!;
      porNumeroNoPrimeiroDia.set(numero, (porNumeroNoPrimeiroDia.get(numero) ?? 0) + 1);
    }
    expect([...porNumeroNoPrimeiroDia.values()]).toEqual([5, 5]);
    for (const numero of ["5511900000001", "5511900000002"]) {
      expect(resumo.previa.find((p) => p.numero === numero)).toMatchObject({
        aceitos: 6,
        por_dia: 5,
        dias: 2,
      });
    }
  });

  it("recusa não consome vaga — e não derruba o lote", async () => {
    const lista = contatos(3);
    const numeros = Object.fromEntries(lista.map((c) => [c, NUMERO]));
    const db = dbFake({
      numeros,
      recusar: (c) => (c === "contato-1" ? "conflict" : null),
    });

    const resumo = await inscreverEmLote({ db, clock: () => AGORA }, {
      contactIds: lista,
      ritmo: RITMO_5,
    });

    expect(resumo.aceitos).toBe(2);
    expect(resumo.recusados).toBe(1);
    expect(resumo.itens[1]).toMatchObject({ contact_id: "contato-1", ok: false, motivo: "conflict" });
    // contato-0 na vaga 0 e contato-2 na vaga 1 (96 min depois), não na 2.
    expect(db.agendados.map((a) => [a.contactId, a.nextEvalAt.toISOString()])).toEqual([
      ["contato-0", "2026-03-11T13:00:00.000Z"],
      ["contato-2", "2026-03-11T14:36:00.000Z"],
    ]);
  });

  it("contato sem número não escapa do ritmo", async () => {
    const lista = contatos(6);
    const db = dbFake({ numeros: Object.fromEntries(lista.map((c) => [c, null])) });

    const resumo = await inscreverEmLote({ db, clock: () => AGORA }, {
      contactIds: lista,
      ritmo: RITMO_5,
    });

    expect(resumo.aceitos).toBe(6);
    expect(resumo.previa[0]).toMatchObject({ numero: NUMERO_DESCONHECIDO, por_dia: 5, dias: 2 });
    expect(porDia(db.agendados, RITMO_5.fuso).get("2026-03-11")).toBe(5);
  });

  it("duplicata no corpo não consome duas vagas", async () => {
    const db = dbFake({ numeros: { "contato-0": NUMERO } });

    const resumo = await inscreverEmLote({ db, clock: () => AGORA }, {
      contactIds: ["contato-0", "contato-0", "contato-0"],
      ritmo: RITMO_5,
    });

    expect(resumo.itens).toHaveLength(1);
    expect(db.agendados).toHaveLength(1);
  });

  it("a prévia (simular) não inscreve ninguém e projeta por número", async () => {
    const lista = contatos(7);
    const numeros: Record<string, string | null> = {};
    lista.forEach((c, i) => {
      numeros[c] = i < 5 ? "5511900000001" : "5511900000002";
    });
    const db = dbFake({ numeros });

    const previa = await preverEmLote({ db, clock: () => AGORA }, {
      contactIds: [...lista, "contato-0"], // duplicata no corpo não infla
      ritmo: RITMO_5,
    });

    expect(previa.total).toBe(7);
    expect(db.agendados).toHaveLength(0);
    expect(previa.previa).toEqual([
      {
        numero: "5511900000001",
        aceitos: 5,
        por_dia: 5,
        dias: 1,
        primeiro_inicio: "2026-03-11T13:00:00.000Z",
        fuso: "America/Sao_Paulo",
      },
      {
        numero: "5511900000002",
        aceitos: 2,
        por_dia: 5,
        dias: 1,
        primeiro_inicio: "2026-03-11T13:00:00.000Z",
        fuso: "America/Sao_Paulo",
      },
    ]);
  });

  it("lead_ids: resolve o contato de cada negócio, junta repetidos e recusa negócio sem contato", async () => {
    const db = dbFake({
      numeros: { "contato-0": NUMERO, "contato-1": NUMERO },
      leads: { "lead-0": "contato-0", "lead-1": "contato-0", "lead-2": "contato-1", "lead-x": null },
    });

    const resumo = await inscreverEmLote({ db, clock: () => AGORA }, {
      leadIds: ["lead-0", "lead-1", "lead-2", "lead-x"],
      ritmo: RITMO_5,
    });

    // lead-0 e lead-1 apontam para o MESMO contato: uma inscrição só.
    expect(resumo.aceitos).toBe(2);
    expect(resumo.recusados).toBe(1);
    expect(db.agendados.map((a) => a.contactId)).toEqual(["contato-0", "contato-1"]);
    expect(resumo.itens).toContainEqual({
      lead_id: "lead-x",
      contact_id: null,
      ok: false,
      motivo: "sem_contato",
    });
  });

  it("lead_ids na prévia: junta contatos repetidos e lista as recusas sem inscrever", async () => {
    const db = dbFake({
      numeros: { "contato-0": NUMERO },
      leads: { "lead-0": "contato-0", "lead-1": "contato-0", "lead-x": null },
    });

    const previa = await preverEmLote({ db, clock: () => AGORA }, {
      leadIds: ["lead-0", "lead-1", "lead-x"],
      ritmo: RITMO_5,
    });

    expect(previa.total).toBe(1);
    expect(previa.previa[0]).toMatchObject({ numero: NUMERO, aceitos: 1 });
    expect(previa.recusas).toEqual([
      { lead_id: "lead-x", contact_id: null, ok: false, motivo: "sem_contato" },
    ]);
    expect(db.agendados).toHaveLength(0);
  });

  it("o teto de por_dia vale POR LOTE — dois lotes no mesmo número e dia somam 2× (limite declarado em .changes)", async () => {
    // A saída escolhida para o "teto entre lotes" (#5411) é DECLARAR o limite
    // por lote (declarado no fragmento de release desta entrega), não contar o que já está
    // agendado. Este teste fixa o comportamento real: cada lote começa com o
    // contador do zero. Se alguém implementar a contagem entre lotes, este teste
    // fica vermelho e obriga a atualizar a declaração junto.
    const numeros = Object.fromEntries(contatos(10).map((c) => [c, NUMERO]));

    const primeiro = dbFake({ numeros });
    await inscreverEmLote({ db: primeiro, clock: () => AGORA }, {
      contactIds: contatos(5),
      ritmo: RITMO_5,
    });

    const segundo = dbFake({ numeros });
    await inscreverEmLote({ db: segundo, clock: () => AGORA }, {
      contactIds: contatos(10).slice(5),
      ritmo: RITMO_5,
    });

    expect(porDia(primeiro.agendados, RITMO_5.fuso).get("2026-03-11")).toBe(5);
    expect(porDia(segundo.agendados, RITMO_5.fuso).get("2026-03-11")).toBe(5);
    // Somados no MESMO número e dia: 10 — o dobro de `por_dia`, como declarado.
    expect(
      porDia(primeiro.agendados, RITMO_5.fuso).get("2026-03-11")! +
        porDia(segundo.agendados, RITMO_5.fuso).get("2026-03-11")!,
    ).toBe(10);
  });
});
