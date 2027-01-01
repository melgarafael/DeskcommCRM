import { existsSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

const canais = vi.hoisted(() => ({ lista: [] as unknown[], falha: false }));
vi.mock("@/lib/channels/selectable", () => ({
  listSelectableChannels: async () => {
    if (canais.falha) throw new Error("channel_sessions_list_failed");
    return canais.lista;
  },
}));

import { faixaDaGuiaCabe, lerFaixaDaGuia, lerFatosDaGuia, montarGuia, progressoDaGuia, type FatosDaGuia } from "./guia-de-inicio";

const NADA: FatosDaGuia = { canais: [], agentePublicado: false, conhecimento: false, iaRespondeu: false, retornoAtivo: false, pessoas: 1 };
const feitos = (f: Partial<FatosDaGuia>) => montarGuia({ ...NADA, ...f }).filter((p) => p.feito).map((p) => p.id);

describe("montarGuia", () => {
  it("empresa nova: nada feito e o primeiro passo é o número", () => {
    const guia = montarGuia(NADA);
    expect(guia.every((p) => !p.feito)).toBe(true);
    expect(guia[0]?.id).toBe("numero");
    expect(progressoDaGuia(guia)).toEqual({ feitos: 0, total: 5, completa: false });
  });

  it("número conectado em modo de teste NÃO conta como IA liberada", () => {
    expect(feitos({ canais: [{ utilizavel: true, aberto: false }] })).toEqual(["numero"]);
  });

  it("canal aberto mas caído não conta como liberado nem como conectado", () => {
    expect(feitos({ canais: [{ utilizavel: false, aberto: true }] })).toEqual([]);
  });

  it("todo passo abre uma tela que existe", () => {
    const semTela = montarGuia(NADA).filter((p) => !existsSync(`app${p.href}/page.tsx`));
    expect(semTela.map((p) => `${p.id}: ${p.href}`)).toEqual([]);
  });

  it("os opcionais não seguram o guia aberto", () => {
    const guia = montarGuia({ ...NADA, canais: [{ utilizavel: true, aberto: true }], agentePublicado: true, conhecimento: true, iaRespondeu: true });
    expect(progressoDaGuia(guia)).toEqual({ feitos: 5, total: 5, completa: true });
    expect(guia.filter((p) => !p.feito).map((p) => p.id)).toEqual(["retorno", "equipe"]);
  });
});

describe("faixaDaGuiaCabe", () => {
  const agora = new Date("2026-12-22T12:00:00Z");
  it("só empresa configurada há menos de 30 dias que não dispensou", () => {
    expect(faixaDaGuiaCabe({ onboarded_at: "2026-12-20T00:00:00Z", settings: null }, agora)).toBe(true);
    expect(faixaDaGuiaCabe({ onboarded_at: null, settings: null }, agora)).toBe(false);
    expect(faixaDaGuiaCabe({ onboarded_at: "2026-11-01T00:00:00Z", settings: {} }, agora)).toBe(false);
    expect(
      faixaDaGuiaCabe({ onboarded_at: "2026-12-20T00:00:00Z", settings: { guia_de_inicio: { dispensada_em: "2026-12-21T00:00:00Z" } } }, agora),
    ).toBe(false);
  });
});

/** Um PostgREST mínimo: cada tabela devolve as linhas dadas, e guarda os filtros que recebeu. */
function banco(linhas: Record<string, unknown[]>, erroEm?: string) {
  const filtros: Record<string, string[]> = {};
  const from = (tabela: string) => {
    const f = (filtros[tabela] ??= []);
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "not"]) q[m] = (...a: unknown[]) => (f.push(`${m}:${a.join(",")}`), q);
    q.limit = async () => (tabela === erroEm ? { data: null, error: { message: "x" } } : { data: linhas[tabela] ?? [], error: null });
    return q;
  };
  return { admin: { from } as never, filtros };
}

describe("lerFatosDaGuia", () => {
  it("lê cada fato da organização pedida, e a resposta da IA vem de mensagem enviada por ela", async () => {
    canais.falha = false;
    canais.lista = [{ status: "WORKING", acessoDaAi: { mode: "pre_go_live", testNumbersCount: 0 } }];
    const { admin, filtros } = banco({ ai_agents: [{ id: "a" }], messages: [{ id: "m" }], catalog_products: [{ id: "p" }], user_organizations: [{}, {}] });
    expect(await lerFatosDaGuia(admin, "org-1")).toEqual({
      canais: [{ utilizavel: true, aberto: false }], agentePublicado: true, conhecimento: true, iaRespondeu: true, retornoAtivo: false, pessoas: 2,
    });
    for (const [tabela, f] of Object.entries(filtros)) expect(f, tabela).toContain("eq:organization_id,org-1");
    expect(filtros.messages).toEqual(expect.arrayContaining(["eq:sent_via,ai", "eq:direction,outbound"]));
    expect(await lerFaixaDaGuia(admin, "org-1")).toEqual({ feitos: 4, total: 5, proximo: "Libere a IA para seus clientes" });
  });

  it.each([["pre_go_live", false], ["allowlist", false], ["open", true]])("⭐ canal em %s: a IA está liberada? %s", async (mode, aberto) => {
    canais.falha = false;
    canais.lista = [{ status: "WORKING", acessoDaAi: { mode, testNumbersCount: 0 } }];
    expect((await lerFatosDaGuia(banco({}).admin, "o"))?.canais).toEqual([{ utilizavel: true, aberto }]);
  });

  it("leitura que falha não vira guia vazio", async () => {
    canais.falha = false;
    expect(await lerFatosDaGuia(banco({}, "messages").admin, "o")).toBeNull();
    canais.falha = true;
    expect(await lerFaixaDaGuia(banco({}).admin, "o")).toBeNull();
    canais.falha = false;
  });
});
