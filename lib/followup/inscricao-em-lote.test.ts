import { describe, expect, it } from "vitest";

import { wallClock } from "@/lib/agent-engine/pacing/relogio-de-parede";

import {
  NUMERO_DESCONHECIDO,
  inscreverEmLote,
  type DbDaInscricaoEmLote,
} from "./inscricao-em-lote";

const AGORA = new Date("2026-03-10T13:05:00.000Z"); // 10:05 em São Paulo
const RITMO_5 = { por_dia: 5, hora_inicio: 10, hora_fim: 18, fuso: "America/Sao_Paulo" };
const NUMERO = "5511900000000";

type Agendado = { contactId: string; nextEvalAt: Date };

function dbFake(opcoes: {
  numeros: Record<string, string | null>;
  recusar?: (contactId: string) => string | null;
}): DbDaInscricaoEmLote & { agendados: Agendado[] } {
  const agendados: Agendado[] = [];
  return {
    agendados,
    async numeroDoContato(contactId) {
      return opcoes.numeros[contactId] ?? null;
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
      { numero: NUMERO, aceitos: 92, por_dia: 5, dias: 19, primeiro_inicio: "2026-03-11T13:00:00.000Z" },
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
});
