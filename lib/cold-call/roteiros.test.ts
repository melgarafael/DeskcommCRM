import { describe, expect, it } from "vitest";

import {
  comRoteiroEditado,
  comRoteiros,
  ID_DO_ROTEIRO_PRINCIPAL,
  LIMITE_DE_ROTEIROS,
  NOME_DO_ROTEIRO_PRINCIPAL,
  roteiroDaLigacao,
  roteirosDoFunil,
  roteirosPayloadSchema,
} from "./roteiros";

const r = (id: string, nome = id, texto = `# ${nome}\n- fala`) => ({ id, nome, texto });

describe("roteirosDoFunil", () => {
  it("funil antigo, só com `roteiro`, vira um roteiro principal com o mesmo texto", () => {
    const lido = roteirosDoFunil({ cold_call: { ativo: true, roteiro: "# Abertura\n- Olá" } });
    expect(lido.padraoId).toBe(ID_DO_ROTEIRO_PRINCIPAL);
    expect(lido.roteiros).toEqual([
      { id: ID_DO_ROTEIRO_PRINCIPAL, nome: NOME_DO_ROTEIRO_PRINCIPAL, texto: "# Abertura\n- Olá" },
    ]);
  });

  it("com `roteiros`, eles vencem o texto antigo e o padrão inexistente cai no primeiro", () => {
    const lido = roteirosDoFunil({ cold_call: { ativo: true, roteiro: "velho", roteiros: [r("a"), r("b")], roteiro_padrao_id: "zzz" } });
    expect(lido.roteiros.map((x) => x.id)).toEqual(["a", "b"]);
    expect(lido.padraoId).toBe("a");
  });

  it("funil sem a marca de cold call, ou só com roteiro vazio, não tem roteiro", () => {
    expect(roteirosDoFunil({ lost_reasons: [] })).toEqual({ roteiros: [], padraoId: null });
    expect(roteirosDoFunil({ cold_call: { ativo: true, roteiro: "   " } })).toEqual({ roteiros: [], padraoId: null });
    expect(roteirosDoFunil(null)).toEqual({ roteiros: [], padraoId: null });
  });

  it("roteiro gravado fora do formato derruba só a lista, nunca lança", () => {
    expect(roteirosDoFunil({ cold_call: { roteiros: [{ id: "A MÃO", nome: "", texto: 1 }] } })).toEqual({
      roteiros: [],
      padraoId: null,
    });
  });
});

describe("roteiroDaLigacao", () => {
  const funil = { roteiros: [r("a"), r("b")], padraoId: "b" };

  it("o pedido vence; pedido desconhecido cai no padrão", () => {
    expect(roteiroDaLigacao(funil, "a")?.id).toBe("a");
    expect(roteiroDaLigacao(funil, "nao-existe")?.id).toBe("b");
    expect(roteiroDaLigacao(funil, null)?.id).toBe("b");
  });

  it("funil sem roteiro devolve null", () => {
    expect(roteiroDaLigacao({ roteiros: [], padraoId: null }, "a")).toBeNull();
  });
});

describe("roteirosPayloadSchema / comRoteiros", () => {
  it("recusa lista vazia, id repetido e padrão que não está na lista", () => {
    expect(roteirosPayloadSchema.safeParse({ roteiros: [], roteiro_padrao_id: "a" }).success).toBe(false);
    expect(roteirosPayloadSchema.safeParse({ roteiros: [r("a"), r("a")], roteiro_padrao_id: "a" }).success).toBe(false);
    expect(roteirosPayloadSchema.safeParse({ roteiros: [r("a")], roteiro_padrao_id: "b" }).success).toBe(false);
  });

  it("recusa acima do limite e aceita no limite", () => {
    const muitos = Array.from({ length: LIMITE_DE_ROTEIROS + 1 }, (_, i) => r(`r${i}`));
    expect(roteirosPayloadSchema.safeParse({ roteiros: muitos, roteiro_padrao_id: "r0" }).success).toBe(false);
    expect(roteirosPayloadSchema.safeParse({ roteiros: muitos.slice(0, LIMITE_DE_ROTEIROS), roteiro_padrao_id: "r0" }).success).toBe(true);
  });

  it("preserva o resto do funil e das chaves do módulo, e espelha o padrão em `cold_call.roteiro`", () => {
    const novo = roteirosPayloadSchema.parse({ roteiros: [r("a"), r("b", "b", "# Retomada")], roteiro_padrao_id: "b" });
    const s = comRoteiros({ lost_reasons: ["Número errado"], cold_call: { ativo: true, roteiro: "x", gravacao: { ativa: false } } }, novo);
    expect(s.lost_reasons).toEqual(["Número errado"]);
    expect(s.cold_call).toMatchObject({
      ativo: true,
      roteiro: "# Retomada",
      roteiro_padrao_id: "b",
      gravacao: { ativa: false },
    });
    expect((s.cold_call as { roteiros: unknown[] }).roteiros).toHaveLength(2);
  });
});

describe("comRoteiroEditado (o PATCH antigo)", () => {
  it("funil de um roteiro só: troca o texto e preserva as outras chaves do módulo", () => {
    const s = comRoteiroEditado({ cold_call: { ativo: true, roteiro: "velho", gravacao: { ativa: false } }, lost_reasons: [] }, "# Novo");
    expect(s).toMatchObject({ cold_call: { ativo: true, roteiro: "# Novo", gravacao: { ativa: false } } });
    expect((s.cold_call as { roteiros?: unknown }).roteiros).toBeUndefined();
  });

  it("funil com vários roteiros: o texto novo é o do padrão, e os outros ficam intactos", () => {
    const s = comRoteiroEditado(
      { cold_call: { ativo: true, roteiro: "velho", roteiros: [r("a"), r("b")], roteiro_padrao_id: "b" } },
      "# Editado",
    );
    const cold = s.cold_call as { roteiro: string; roteiros: Array<{ id: string; texto: string }>; roteiro_padrao_id: string };
    expect(cold.roteiro).toBe("# Editado");
    expect(cold.roteiros.map((x) => [x.id, x.texto])).toEqual([
      ["a", "# a\n- fala"],
      ["b", "# Editado"],
    ]);
  });
});
