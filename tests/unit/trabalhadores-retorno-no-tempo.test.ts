import { describe, expect, it } from "vitest";

import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import { flowGraphSchema } from "@/lib/followup/graph-schema";
import { comporAdiamento, type ReguasDeHorario } from "@/lib/followup/janela-de-disparo";
import { simularNoTempo, type TrechoNoTempo } from "@/lib/followup/simular-no-tempo";
import { grafoDoRetorno } from "@/lib/trabalhadores/operacoes/retorno";

const fuso = "America/Sao_Paulo";
const hora = (iso: string) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: fuso }).format(new Date(iso));
const simular = (grafo: Parameters<typeof simularNoTempo>[0], inicio: string, reguas: Partial<ReguasDeHorario> = {}) =>
  simularNoTempo(grafo, new Date(inicio), {
    fuso,
    adiar: (quando) => comporAdiamento(quando, { knobs: { ...PACING_DEFAULTS, timezone: fuso, windowStartHour: 8, windowEndHour: 18, allowSunday: false }, followup: null, fuso: null, ...reguas }, () => 0),
  });
const mensagens = (trecho: TrechoNoTempo) => trecho.passos.filter((p) => p.tipo === "action").map((p) => [hora(p.em), p.adiado]);

describe("quando cada passo do retorno aconteceria", () => {
  const escada = grafoDoRetorno({
    escada: { mensagens: [{ texto: "Primeira" }, { texto: "Segunda", depois_de_minutos: 60 }], espera_da_resposta_minutos: 1440, resposta_de_aceite: "sim" },
  });

  it("sábado à noite: a primeira espera a segunda-feira, e a outra conta a partir dela", async () => {
    // 2 de janeiro de 2027 é sábado; 20h em São Paulo.
    const [principal, ...outros] = await simular(escada, "2027-01-02T23:00:00Z");
    expect(principal!.saida).toBeNull();
    expect(mensagens(principal!)).toEqual([["2027-01-04 08:00", "outside_window"], ["2027-01-05 09:00", null]]);
    expect([principal!.fim.como, hora(principal!.fim.em)]).toEqual(["termina", "2027-01-06 09:00"]);
    // Quem responde sai na hora, e não no fim do prazo.
    expect(outros.length).toBeGreaterThan(0);
    expect(outros.every((o) => o.saida?.responde)).toBe(true);
    expect(hora(outros[0]!.fim.em)).toBe("2027-01-04 08:00");
  });

  it("sem número ligado não inventa horário", async () => {
    expect(mensagens((await simular(escada, "2027-01-02T23:00:00Z", { knobs: null }))[0]!)[0]).toEqual(["2027-01-02 20:00", null]);
  });

  it("espera com horário, condição e volta: cada ligação aparece uma vez, e termina", async () => {
    const no = (id: string, type: string, config: unknown) => ({ id, type, label: id, position: { x: 0, y: 0 }, config });
    const liga = (id: string, source: string, target: string, condition: unknown = { type: "always" }) => ({ id, source, target, priority: 0, condition });
    const grafo = flowGraphSchema.parse({
      nodes: [
        no("inicio", "trigger", {}),
        no("espera", "wait", { mode: "fixed", duration_ms: 86_400_000, ate_o_horario: { start: "09:00", end: "17:00", weekdays: [1, 2, 3, 4, 5] } }),
        no("vip", "condition", { combinator: "and", checks: [{ field: "tag", op: "eq", value: "vip" }] }),
        no("mensagem", "action", { mode: "text", body: "Oi" }),
        no("fim", "end", { outcome: "exhausted" }),
      ],
      edges: [
        liga("e1", "inicio", "espera"), liga("e2", "espera", "vip"),
        liga("e3", "vip", "fim", { type: "cond_result", value: true }), liga("e4", "vip", "mensagem", { type: "cond_result", value: false }),
        liga("e5", "mensagem", "espera"),
      ],
    });
    // Sexta, 1º de janeiro de 2027, 10h: vence no sábado e vai para segunda, 9h.
    const trechos = await simular(grafo, "2027-01-01T13:00:00Z");
    expect(trechos.map((x) => [x.saida?.ligacao_id ?? null, x.passos.map((p) => p.no_id), x.fim.como, x.fim.no_id])).toEqual([
      [null, ["inicio", "espera", "vip", "mensagem"], "junta", "espera"],
      ["e3", ["fim"], "termina", "fim"],
    ]);
    expect(hora(trechos[0]!.passos[1]!.ate!)).toBe("2027-01-04 09:00");
  });
});
