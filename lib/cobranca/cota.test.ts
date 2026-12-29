import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoFalso } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({ admins: vi.fn(), donos: vi.fn(), devolver: vi.fn(), aviso: vi.fn() }));
vi.mock("./emails", () => ({ enviarAvisoAosAdmins: h.admins, enviarAvisoAosDonos: h.donos }));
vi.mock("@/lib/escalacao/retomada", () => ({ devolverAtendimentoAoAgente: h.devolver }));
vi.mock("@/lib/logger", () => ({ logger: { warn: h.aviso, error: vi.fn(), info: vi.fn() } }));

import { avisarCotas, devolverParadasPelaCota, nivelDaCota, textoDaCota } from "./cota";

const empresa = (id: string, usados: number, extra: Record<string, unknown> = {}) => ({
  organization_id: id, nome: `Loja ${id}`, status: "active", locale: "es", cota: 900, limite: 990, usados, ...extra,
});

beforeEach(() => vi.clearAllMocks());

describe("nivelDaCota", () => {
  it("⭐ 80 aos 80%, 100 ao completar a cota, 110 só no limite com a cortesia", () => {
    const nivel = (usados: number) => nivelDaCota({ cota: 900, limite: 990, usados });
    expect([719, 720, 899, 900, 989, 990, 1500].map(nivel)).toEqual([null, 80, 80, 100, 100, 110, 110]);
  });
});

describe("textoDaCota", () => {
  it("⭐ cada nível diz os números, o que acontece e o caminho — em espanhol, sem lacuna sobrando", () => {
    for (const [nivel, usados, partes] of [
      [80, 720, ["720 de 900", "990"]],
      [100, 900, ["900", "990", "sin costo extra"]],
      [110, 990, ["990", "900", "vuelve el día 1"]],
    ] as const) {
      const t = textoDaCota(nivel, { cota: 900, limite: 990, usados }, "es");
      for (const p of partes) expect(t.corpo, `${nivel}`).toContain(p);
      expect(`${t.titulo} ${t.corpo}`).not.toMatch(/[{}]|equipe|clientes novos/);
      expect(t.caminhoDoBotao).toEqual({ rotulo: "Ver planes", caminho: "/app/settings/billing" });
    }
  });
});

describe("avisarCotas", () => {
  it("⭐ avisa quem ganhou a gravação: a empresa e o dono recebem e-mail; repetido e parado, não", async () => {
    const banco = bancoFalso(
      () => ({}),
      (nome, args) =>
        nome === "fn_cobranca_cotas_do_mes"
          ? { data: [empresa("a", 730), empresa("b", 1000), empresa("c", 950), empresa("d", 10), empresa("e", 1000, { status: "suspended" })] }
          : { data: args.p_org !== "c" },
    );
    expect(await avisarCotas(banco.cliente as never)).toBe(2);
    const gravadas = banco.rpcs.filter((r) => r.nome === "fn_cobranca_avisar_cota").map((r) => [r.args.p_org, r.args.p_nivel, r.args.p_severidade]);
    expect(gravadas).toEqual([["a", 80, "warn"], ["b", 110, "critical"], ["c", 100, "warn"]]);
    expect(h.admins.mock.calls.map((c) => c[1])).toEqual([{ id: "a", idioma: "es" }, { id: "b", idioma: "es" }]);
    expect(h.donos.mock.calls.map((c) => c[1].titulo)).toEqual([
      "Loja a: Tu empresa ya usó el 80 % de los clientes del plan este mes",
      "Loja b: La IA dejó de atender conversaciones nuevas este mes",
    ]);
  });

  it("a gravação que falha não manda e-mail nem derruba as outras empresas", async () => {
    const banco = bancoFalso(
      () => ({}),
      (nome, args) =>
        nome === "fn_cobranca_cotas_do_mes"
          ? { data: [empresa("a", 730), empresa("b", 730)] }
          : args.p_org === "a" ? { error: { code: "57014", message: "x" } } : { data: true },
    );
    expect(await avisarCotas(banco.cliente as never)).toBe(1);
    expect(h.admins).toHaveBeenCalledOnce();
  });
});

describe("devolverParadasPelaCota", () => {
  const PARADAS = [
    { organization_id: "a", conversation_id: "1", parada_em: "2026-12-23T10:00:00Z", desde: "2026-12-23T10:00:05Z" },
    { organization_id: "b", conversation_id: "2", parada_em: "2026-12-23T11:00:00Z", desde: "2026-12-23T11:00:00Z" },
  ];
  const banco = () => bancoFalso(() => ({}), () => ({ data: PARADAS }));

  it("⭐ devolve pela função de sempre, com o corte da leitura e a empresa de cada linha", async () => {
    h.devolver.mockResolvedValue({ ok: true });
    expect(await devolverParadasPelaCota(banco().cliente as never, new Date("2026-12-23T12:00:00Z"))).toBe(2);
    expect(h.devolver.mock.calls.map((c) => c[0].organizationId)).toEqual(["a", "b"]);
    expect(h.devolver.mock.calls[0]?.[1]).toMatchObject({
      conversationId: "1", expectedAssignee: null, semSinalHumanoDesde: "2026-12-23T10:00:05Z",
      origem: { automatica: { minutos: 120, motivo: expect.stringContaining("clientes disponíveis") } },
    });
  });

  it("uma pessoa que assumiu no meio não é falha; erro de banco vira log", async () => {
    h.devolver.mockResolvedValueOnce({ ok: false, erro: "assignment_conflict" }).mockResolvedValueOnce({ ok: false, erro: "assignment_conflict", detalhe: "57014" });
    expect(await devolverParadasPelaCota(banco().cliente as never)).toBe(0);
    expect(h.aviso).toHaveBeenCalledOnce();
    expect(h.aviso.mock.calls[0]?.[1]).toMatchObject({ conversation_id: "2" });
  });
});
