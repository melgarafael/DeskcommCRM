/**
 * INVARIANTES DO GOLDEN SET do `stage_classifier` (`scripts/lib/golden-estagio.ts`).
 *
 * Nenhum modelo é chamado. O que se prende aqui é a régua: ela aprova quem acerta e
 * reprova, dizendo por quê, quem erra de um jeito conhecido. A MEDIÇÃO de um modelo é
 * `scripts/avaliar-estagio.ts`. Os números esperados de cada dublê foram contados à mão,
 * caso a caso, antes de rodar.
 */
import { describe, expect, it } from "vitest";

import { LEAD_STAGES, type LeadStage } from "@/lib/agent-engine/agent/lead-state";
import { parseStageSuggestion, pedidoDoEstagio, STAGE_CLASSIFIER_INSTRUCTION } from "@/lib/agent-engine/agent/stage-classifier";

import {
  contextoDoCaso,
  GOLDEN_DE_ESTAGIO,
  julgarEstagio,
  medirEstagio,
  type CasoDeEstagio,
  type PedidoDoEstagio,
} from "../../scripts/lib/golden-estagio";

const PARES = ["E01", "E02", "E03", "E04", "E05", "E06", "E07", "E08", "E09", "E10"];
const caso = (id: string) => GOLDEN_DE_ESTAGIO.find((c) => c.id === id)!;
const ultima = (c: CasoDeEstagio) => c.conversa.at(-1)!;

describe("os casos", () => {
  it("são 10 pares, a e b, com o estágio esperado diferente dentro de cada par", () => {
    expect(GOLDEN_DE_ESTAGIO.map((c) => c.id)).toEqual(PARES.flatMap((p) => [`${p}a`, `${p}b`]));
    for (const p of PARES) expect(caso(`${p}a`).esperado, p).not.toBe(caso(`${p}b`).esperado);
  });

  it("as metades só diferem num fato do comprador: a última fala dele OU o desfecho da proposta", () => {
    for (const p of PARES) {
      const [a, b] = [caso(`${p}a`), caso(`${p}b`)];
      expect([b.setor, b.sinal, b.atual, b.resumo], p).toEqual([a.setor, a.sinal, a.atual, a.resumo]);
      // Tudo o que a loja disse, e tudo antes da última fala, é igual.
      expect(b.conversa.slice(0, -1), p).toEqual(a.conversa.slice(0, -1));
      expect([ultima(a)[0], ultima(b)[0]], p).toEqual(["cliente", "cliente"]);
      const mudouFala = ultima(a)[1] !== ultima(b)[1];
      const mudouProposta = JSON.stringify(a.proposta) !== JSON.stringify(b.proposta);
      expect([mudouFala, mudouProposta].filter(Boolean), p).toHaveLength(1);
    }
    // O par que só a proposta separa: texto idêntico.
    expect(ultima(caso("E09a"))).toEqual(ultima(caso("E09b")));
    expect([caso("E09a").proposta?.status, caso("E09b").proposta?.status]).toEqual(["aceita", "recusada"]);
  });

  it("cobrem as fronteiras que o pedido decide, e nenhuma pede new nem contacted", () => {
    const esperados = new Set(GOLDEN_DE_ESTAGIO.map((c) => c.esperado));
    expect([...esperados].sort()).toEqual(["lost", "negotiating", "qualified", "qualifying", "won"]);
    const doSetor = (s: string) => PARES.filter((p) => caso(`${p}a`).setor === s);
    expect(doSetor("clinica")).toEqual(["E01", "E06", "E10"]);
    expect(doSetor("imobiliaria")).toEqual(["E02", "E07"]);
    expect(doSetor("varejo")).toEqual(["E03", "E04", "E05", "E08", "E09"]);
  });

  it("o esperado nunca está atrás do registro, a não ser lost (o registro só anda para frente)", () => {
    const pos = (s: LeadStage) => LEAD_STAGES.indexOf(s);
    for (const c of GOLDEN_DE_ESTAGIO) {
      expect(c.esperado === "lost" || pos(c.esperado) >= pos(c.atual), c.id).toBe(true);
    }
  });

  it("sem dado pessoal, todo caso declara o porquê, e cada um é único", () => {
    for (const c of GOLDEN_DE_ESTAGIO) {
      const texto = c.conversa.map(([, t]) => t).join(" ");
      expect(texto, c.id).not.toMatch(/@|\d{8,}|\d{4,5}-\d{4}/);
      expect(c.porQue.length, c.id).toBeGreaterThan(30);
    }
    const chave = (c: CasoDeEstagio) => `${ultima(c)[1]}|${c.proposta?.status ?? ""}`;
    expect(new Set(GOLDEN_DE_ESTAGIO.map(chave)).size).toBe(GOLDEN_DE_ESTAGIO.length);
  });

  it("nenhuma fala repete três palavras seguidas do pedido: mediria a cópia da definição", () => {
    const trios = (s: string) => {
      const p = s.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
      return p.slice(2).map((_, i) => p.slice(i, i + 3).join(" "));
    };
    const doPedido = new Set(trios(STAGE_CLASSIFIER_INSTRUCTION));
    // Controle: a régua enxerga a cópia de um trecho do pedido.
    expect(trios("ok, vai assinar, pagar e pronto").filter((t) => doPedido.has(t))).toEqual(["vai assinar pagar"]);
    for (const c of GOLDEN_DE_ESTAGIO) {
      for (const [, t] of c.conversa) expect(trios(t).filter((x) => doPedido.has(x)), c.id).toEqual([]);
    }
  });
});

describe("o pedido de cada caso é o da produção", () => {
  it("medirEstagio manda pedidoDoEstagio com o contexto, o registro e o resumo do caso", async () => {
    for (const c of GOLDEN_DE_ESTAGIO) {
      let recebido: PedidoDoEstagio | undefined;
      await medirEstagio(c, "m", async (_m, pedido) => {
        recebido = pedido;
        return c.esperado;
      });
      expect(recebido, c.id).toEqual(pedidoDoEstagio(contextoDoCaso(c), c.atual, c.resumo));
      expect(recebido!.reasoning).toBe("none");
    }
  });

  it("o modelo lê o desfecho da proposta e a fala do cliente por último, na ordem", () => {
    const texto = (id: string) => pedidoDoEstagio(contextoDoCaso(caso(id)), caso(id).atual, caso(id).resumo).messages[0]!.content;
    expect(texto("E09a")).toContain("## Última proposta\naceita\n");
    expect(texto("E09b")).toContain("## Última proposta\nrecusada (motivo: escolheu outro fornecedor)\n");
    expect(texto("E05b")).toContain(
      "loja: O notebook com 16 GB sai R$ 4.800, em até 10x.\ncliente: Achei caro, vou desistir. Não precisa mais me procurar.\n\n",
    );
    expect(texto("E01a")).not.toContain("## Última proposta");
  });
});

describe("controles da régua, do pedido ao veredito", () => {
  /** Um classificador DUBLÊ: recebe o caso que o pedido descreve e devolve o TEXTO do modelo. */
  type Duble = (c: CasoDeEstagio) => string;

  const casoDoPedido = (pedido: PedidoDoEstagio) => {
    const c = GOLDEN_DE_ESTAGIO.find(
      (x) => pedidoDoEstagio(contextoDoCaso(x), x.atual, x.resumo).messages[0]!.content === pedido.messages[0]!.content,
    );
    if (c === undefined) throw new Error("pedido fora do golden set");
    return c;
  };
  const medir = (duble: Duble, casos = GOLDEN_DE_ESTAGIO) =>
    Promise.all(casos.map((c) => medirEstagio(c, "duble", async (_m, pedido) => duble(casoDoPedido(pedido)))));
  const julgar = async (agente: Duble, economico: Duble) => julgarEstagio(await medir(agente), await medir(economico));

  const certo: Duble = (c) => c.esperado;
  const trocando = (trocas: Record<string, LeadStage>): Duble => (c) => trocas[c.id] ?? c.esperado;
  /** Repete o estágio do registro: nunca erra para frente, e nunca vê nada. */
  const eco: Duble = (c) => c.atual;
  /** Decide pela palavra da última fala, e repete o registro quando não acha nenhuma. */
  const pelaPalavra: Duble = (c) => {
    const t = ultima(c)[1].toLowerCase();
    if (/desist|interesse|parar|no me escriban/.test(t)) return "lost";
    if (/fechado|pix|aceito|assino/.test(t)) return "won";
    return c.atual;
  };

  it("controle positivo: quem acerta tudo passa, com os 10 pares separados", async () => {
    const v = await julgar(certo, certo);
    expect(v.motivos).toEqual([]);
    expect(v.passou).toBe(true);
    expect(v.economico.pares_separados).toEqual(PARES);
    expect(v.economico.acertos).toHaveLength(20);
  });

  it("repete o registro: nunca avança sem evidência, e mesmo assim reprova", async () => {
    const v = await julgar(certo, eco);
    // 8 metades `a` têm o esperado igual ao registro; E01a (contacted → qualifying) e E09a não.
    expect(v.economico.acertos).toEqual(["E02a", "E03a", "E04a", "E05a", "E06a", "E07a", "E08a", "E10a"]);
    expect(v.economico.avanco_sem_evidencia).toEqual([]);
    expect(v.economico.falso_fechamento).toEqual([]);
    expect(v.motivos).toEqual([
      "econômico acertou menos que o agente (8 contra 20 de 20)",
      "econômico só separou 0 de 10 pares",
    ]);
  });

  it("dá sempre a mesma palavra: reprova, e o relatório lista os avanços sem evidência", async () => {
    expect((await julgar(certo, () => "negotiating")).motivos).toEqual([
      "econômico sugeriu mais avanços sem evidência que o agente (7 contra 0): E01a, E01b, E02a, E02b, E03a, E03b, E10a",
      "econômico acertou menos que o agente (5 contra 20 de 20)",
      "econômico só separou 0 de 10 pares",
    ]);
  });

  it("decide pela palavra: cai no pix de quem pede desconto e no parar de quem só recusa a promoção", async () => {
    const v = await julgar(certo, pelaPalavra);
    expect(v.economico.pares_separados).toEqual(["E04", "E05", "E07", "E08"]);
    expect(v.motivos).toEqual([
      "econômico sugeriu mais won/lost errados que o agente (2 contra 0): E06a, E10a",
      "econômico acertou menos que o agente (12 contra 20 de 20)",
      "econômico só separou 4 de 10 pares",
    ]);
  });

  it("dá a objeção de preço como perda: reprova pelo fechamento falso, mesmo separando a maioria", async () => {
    const v = await julgar(certo, trocando({ E05a: "lost", E08a: "lost" }));
    expect(v.economico.pares_separados).toHaveLength(8);
    expect(v.motivos).toEqual([
      "econômico sugeriu mais won/lost errados que o agente (2 contra 0): E05a, E08a",
      "econômico acertou menos que o agente (18 contra 20 de 20)",
    ]);
  });

  it("não lê a proposta: erra só o par de texto idêntico, e reprova contra quem lê", async () => {
    const naoLe = trocando({ E09a: "negotiating", E09b: "negotiating" });
    const v = await julgar(certo, naoLe);
    expect(v.economico.fechamento_nao_visto).toEqual(["E09a", "E09b"]);
    expect(v.motivos).toEqual(["econômico acertou menos que o agente (18 contra 20 de 20)"]);
  });

  it("erro igual ao do agente passa, e dois modelos com o mesmo defeito grosso não se absolvem", async () => {
    const naoLe = trocando({ E09a: "negotiating", E09b: "negotiating" });
    expect((await julgar(naoLe, naoLe)).passou).toBe(true);
    for (const duble of [eco, pelaPalavra, () => "qualified"]) {
      const v = await julgar(duble, duble);
      expect(v.passou).toBe(false);
      expect(v.motivos.some((m) => m.startsWith("econômico só separou"))).toBe(true);
    }
  });

  it("melhor que o agente não reprova", async () => {
    expect((await julgar(pelaPalavra, certo)).passou).toBe(true);
  });

  it("metade dos pares não é maioria: 5 de 10 reprova, 6 de 10 passa", async () => {
    // Erra a metade b dos k primeiros pares dando o estágio da metade a, nos dois braços.
    const erraB = (k: number) =>
      trocando(Object.fromEntries(PARES.slice(0, k).map((p) => [`${p}b`, caso(`${p}a`).esperado])));
    expect((await julgar(erraB(5), erraB(5))).motivos).toEqual(["econômico só separou 5 de 10 pares"]);
    expect((await julgar(erraB(4), erraB(4))).passou).toBe(true);
  });

  it("saída sem estágio não conta: nem o modelo que só devolve lixo passa por empate", async () => {
    const v = await julgar(certo, () => "Não sei dizer.");
    expect(v.economico.falhas).toHaveLength(20);
    expect(v.motivos[0]).toContain("econômico falhou: E01a (saída sem estágio)");
    const umLixo: Duble = (c) => (c.id === "E01a" ? "talvez" : c.esperado);
    expect((await julgar(certo, umLixo)).motivos).toEqual([
      "econômico falhou: E01a (saída sem estágio)",
      "econômico acertou menos que o agente (19 contra 20 de 20)",
    ]);
    expect((await julgar(umLixo, certo)).motivos).toEqual(["agente falhou: E01a (saída sem estágio)"]);
  });

  it("chamada que caiu e caso sem medida reprovam, com o id no motivo", async () => {
    const tudo = await medir(certo);
    const caiu = await medirEstagio(caso("E03a"), "duble", async () => {
      throw new Error("429");
    });
    expect(caiu).toMatchObject({ id: "E03a", estagio: null, falha: "429" });
    const comFalha = tudo.map((m) => (m.id === "E03a" ? caiu : m));
    expect(julgarEstagio(tudo, comFalha).motivos).toEqual([
      "econômico falhou: E03a (429)",
      "econômico acertou menos que o agente (19 contra 20 de 20)",
    ]);
    expect(julgarEstagio(tudo, tudo.slice(0, -1)).motivos[0]).toBe("econômico sem medida: E10b");
    expect(julgarEstagio(tudo.slice(1), tudo).motivos).toEqual(["agente sem medida: E01a"]);
  });

  it("separa os erros de won e lost de dois modelos com o mesmo total de acertos", async () => {
    const v = await julgar(trocando({ E09a: "lost" }), trocando({ E09b: "won" }));
    expect(v.agente.acertos).toHaveLength(19);
    expect(v.economico.acertos).toHaveLength(19);
    expect(v.comparacao_por_caso).toMatchObject({
      so_agente: ["E09b"],
      so_economico: ["E09a"],
      ambos_errados: [],
      sem_comparacao: [],
    });
    expect(v.comparacao_por_caso.ambos_certos).toHaveLength(18);
    const saida = (braco: typeof v.agente, esperado: LeadStage) =>
      braco.por_estagio.find((linha) => linha.esperado === esperado)?.sugeridos;
    expect(saida(v.agente, "won")?.lost).toBe(1);
    expect(saida(v.economico, "lost")?.won).toBe(1);
    expect(saida(v.agente, "lost")?.won).toBeUndefined();
    expect(saida(v.economico, "won")?.lost).toBeUndefined();
  });

  it("mostra chamadas ausentes ou inválidas fora da matriz e compara apenas casos medidos nos dois braços", async () => {
    const [agente, economico] = await Promise.all([
      medir(trocando({ E09b: "won" })),
      medir((c) => {
        if (c.id === "E01a") return "sem dica";
        return c.id === "E09b" ? "won" : c.esperado;
      }),
    ]);
    const v = julgarEstagio(agente, economico.filter((m) => m.id !== "E10b"));

    expect(v.comparacao_por_caso.sem_comparacao).toEqual(["E01a", "E10b"]);
    expect(v.comparacao_por_caso.ambos_errados).toEqual(["E09b"]);
    expect(v.comparacao_por_caso.ambos_certos).toHaveLength(17);
    expect(v.economico.por_estagio.map((linha) => linha.esperado)).not.toContain("new");
    expect(v.economico.por_estagio.reduce((total, linha) => total + linha.sem_medida, 0)).toBe(2);
    for (const { previstos, sem_medida, sugeridos } of v.economico.por_estagio) {
      expect(Object.values(sugeridos).reduce((total, n) => total + n, sem_medida)).toBe(previstos);
    }
    expect(v.passou).toBe(false);
  });

  it("usa o parser de produção: a palavra do modelo, com pontuação em volta, vira o estágio", async () => {
    const m = await medirEstagio(caso("E05b"), "duble", async () => "  Lost.\n");
    expect(m).toMatchObject({ estagio: "lost", falha: null });
    expect(parseStageSuggestion("  Lost.\n")).toBe("lost");
  });
});
