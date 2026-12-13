import { describe, expect, it } from "vitest";

import type { MembroDaFila } from "./config";
import { placarDaFila, proximoDaFila, type EventoDaRoleta, type TipoDaRoleta } from "./roleta";

const AGORA = new Date("2026-12-14T15:00:00Z");

function membro(id: string, ordem: number, over: Partial<MembroDaFila> = {}): MembroDaFila {
  return { id, nome: id, cv_corretor_id: null, ordem, ativo: true, ausente_ate: null, peso: 1, voltou_em: null, ...over };
}

function ev(corretor_id: string, em: string, tipo: TipoDaRoleta = "roleta"): EventoDaRoleta {
  return { tipo, corretor_id, em };
}

/** Simula N confirmações seguidas, sempre no próximo da vez. */
function alterna(membros: MembroDaFila[], vezes: number): string[] {
  const eventos: EventoDaRoleta[] = [];
  const quem: string[] = [];
  for (let i = 0; i < vezes; i++) {
    const p = proximoDaFila(placarDaFila({ membros, ciclo_desde: null }, eventos, AGORA));
    if (!p) break;
    quem.push(p.id);
    eventos.push(ev(p.id, new Date(AGORA.getTime() - (vezes - i) * 60_000).toISOString()));
  }
  return quem;
}

describe("roleta assistida: o próximo da vez", () => {
  it("peso 1 para todos dá exatamente 1 para cada, na ordem configurada", () => {
    expect(alterna([membro("b", 1), membro("a", 0)], 6)).toEqual(["a", "b", "a", "b", "a", "b"]);
  });

  it("peso 2 × 1 dá 2 para 1", () => {
    const quem = alterna([membro("a", 0, { peso: 2 }), membro("b", 1)], 6);
    expect(quem.filter((x) => x === "a")).toHaveLength(4);
    expect(quem.filter((x) => x === "b")).toHaveLength(2);
  });

  it("fila com uma pessoa só: sempre ela", () => {
    expect(alterna([membro("zilda", 0)], 3)).toEqual(["zilda", "zilda", "zilda"]);
  });

  it("inativo e ausente (ausente_ate no futuro) ficam fora; ninguém disponível = null", () => {
    const placar = placarDaFila(
      { membros: [membro("a", 0, { ativo: false }), membro("b", 1, { ausente_ate: "2026-12-20T00:00:00Z" })], ciclo_desde: null },
      [],
      AGORA,
    );
    expect(proximoDaFila(placar)).toBeNull();
    expect(placar.find((p) => p.id === "b")?.ausente).toBe(true);
  });

  it("PULAR: o pulado não ganha ponto e continua sendo o próximo", () => {
    const membros = [membro("a", 0), membro("b", 1)];
    // A era o próximo; foi pulado e o lead foi para B (tipo pulo, conta para B).
    const eventos = [ev("b", "2026-12-14T10:00:00Z", "pulo")];
    const placar = placarDaFila({ membros, ciclo_desde: null }, eventos, AGORA);
    expect(proximoDaFila(placar)?.id).toBe("a");
    expect(placar.find((p) => p.id === "b")?.recebidos_no_ciclo).toBe(1);
    expect(placar.find((p) => p.id === "a")?.recebidos_no_ciclo).toBe(0);
  });

  it("pular exclui o pulado da escolha do seguinte", () => {
    const placar = placarDaFila({ membros: [membro("a", 0), membro("b", 1)], ciclo_desde: null }, [], AGORA);
    expect(proximoDaFila(placar, ["a"])?.id).toBe("b");
    expect(proximoDaFila(placar, ["a", "b"])).toBeNull();
  });

  it("MANUAL não conta no placar", () => {
    const placar = placarDaFila(
      { membros: [membro("a", 0), membro("b", 1)], ciclo_desde: null },
      [ev("a", "2026-12-14T10:00:00Z", "manual"), ev("a", "2026-12-14T11:00:00Z", "manual")],
      AGORA,
    );
    expect(proximoDaFila(placar)?.id).toBe("a");
  });

  it("ZERAR CICLO: o que veio antes do marco não conta", () => {
    const placar = placarDaFila(
      { membros: [membro("a", 0), membro("b", 1)], ciclo_desde: "2026-12-14T12:00:00Z" },
      [ev("a", "2026-12-14T10:00:00Z"), ev("a", "2026-12-14T11:00:00Z")],
      AGORA,
    );
    expect(placar.every((p) => p.recebidos_no_ciclo === 0)).toBe(true);
    expect(proximoDaFila(placar)?.id).toBe("a");
  });

  it("RETORNO: quem volta de ausência entra com o placar igualado ao menor da fila (sem enxurrada)", () => {
    // A ficou fora até 12h; B e C receberam 5 cada enquanto isso.
    const eventos: EventoDaRoleta[] = [];
    for (let i = 0; i < 5; i++) {
      eventos.push(ev("b", `2026-12-14T0${i}:00:00Z`));
      eventos.push(ev("c", `2026-12-14T0${i}:30:00Z`));
    }
    const membros = [
      membro("a", 0, { ausente_ate: "2026-12-14T12:00:00Z" }),
      membro("b", 1),
      membro("c", 2),
    ];
    const placar = placarDaFila({ membros, ciclo_desde: null }, eventos, AGORA);
    expect(placar.find((p) => p.id === "a")?.placar).toBe(5);
    // Empate em 5: a ordem decide, e A recebe UM, não cinco seguidos.
    expect(proximoDaFila(placar)?.id).toBe("a");
    const depois = placarDaFila({ membros, ciclo_desde: null }, [...eventos, ev("a", "2026-12-14T13:00:00Z")], AGORA);
    expect(proximoDaFila(depois)?.id).toBe("b");
  });

  it("RETORNO à mão (voltou_em) vale igual ao vencimento do ausente_ate", () => {
    const eventos = [ev("b", "2026-12-14T08:00:00Z"), ev("b", "2026-12-14T09:00:00Z")];
    const placar = placarDaFila(
      { membros: [membro("a", 0, { voltou_em: "2026-12-14T10:00:00Z" }), membro("b", 1)], ciclo_desde: null },
      eventos,
      AGORA,
    );
    expect(placar.find((p) => p.id === "a")?.placar).toBe(2);
  });
});
