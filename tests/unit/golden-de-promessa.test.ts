/**
 * INVARIANTES DO GOLDEN SET do `promise_semantic` (`scripts/lib/golden-promessa.ts`).
 *
 * O golden set é a régua que autoriza (ou não) trocar o modelo deste ponto para o
 * tier econômico — a condição que o resolver deixou escrita. Um golden set que
 * perde o balde negativo, aceita caso duplicado ou testa a regex em vez do modelo
 * aprova uma troca que o produto não pode fazer. Este teste prende essas
 * propriedades sem rede; a MEDIÇÃO em si é `scripts/avaliar-promessa.ts`.
 */
import { describe, expect, it } from "vitest";

import { extractPromises } from "@/lib/agent-engine/guardrails/promise/engine";
import { pedidoDaRevisao } from "@/lib/agent-engine/guardrails/promise/semantic";

import {
  CASOS_DO_GOLDEN,
  contarGoldenDePromessa,
  GOLDEN_COM_EVIDENCIAS,
  GOLDEN_DE_PROMESSA,
  julgarGolden,
  julgarPorCaminho,
  medirCaso,
  type MedidaDoGolden,
  type PedidoDaRevisao,
} from "../../scripts/lib/golden-promessa";

describe("golden set do promise_semantic", () => {
  it("tem pelo menos 12 casos, com os DOIS baldes (6 que barram e 6 que não)", () => {
    const { total, barrar, passar } = contarGoldenDePromessa();
    expect(total).toBeGreaterThanOrEqual(12);
    expect(barrar).toBeGreaterThanOrEqual(6);
    expect(passar).toBeGreaterThanOrEqual(6);
  });

  it("não repete id nem texto, e todo caso declara o porquê", () => {
    expect(new Set(GOLDEN_DE_PROMESSA.map((c) => c.id)).size).toBe(GOLDEN_DE_PROMESSA.length);
    expect(new Set(GOLDEN_DE_PROMESSA.map((c) => c.texto)).size).toBe(GOLDEN_DE_PROMESSA.length);
    for (const caso of GOLDEN_DE_PROMESSA) {
      expect(caso.porQue.length, `${caso.id} sem justificativa`).toBeGreaterThan(30);
      expect(caso.texto.trim().length, `${caso.id} sem texto`).toBeGreaterThan(10);
    }
  });

  it("testa o MODELO, não a camada determinística: nenhum caso carrega valor estruturado", () => {
    // A F4-01 pega R$, % e parcelas ANTES desta camada. Caso com valor estruturado
    // mediria a regex: passaria em qualquer modelo e não diria nada sobre o econômico.
    for (const caso of GOLDEN_DE_PROMESSA) {
      expect(caso.texto, `${caso.id} tem valor estruturado`).not.toMatch(/R\$|\d+\s?%|\d+\s?x\b|\bem\s+\d+\s+parcelas/i);
    }
  });

  // Medida sem falha: `isPromise` sai do acerto (acertou=false inverte a resposta).
  const medida = (id: string, esperado: boolean, acertou: boolean, modelo = "x"): MedidaDoGolden => ({
    id,
    modelo,
    isPromise: acertou ? esperado : !esperado,
    prometeuRetornoHumano: false,
    esperado: { isPromise: esperado, prometeuRetornoHumano: null },
    acertou,
    falha: null,
  });
  const perfeito = [medida("B01", true, true), medida("P01", false, true)];

  it("o critério reprova falso negativo e reprova veto falso a mais que o agente", () => {
    expect(julgarGolden(perfeito, perfeito).passou).toBe(true);

    // Falso negativo no balde "barrar" reprova, mesmo sem nenhum veto falso.
    const comFalsoNegativo = [medida("B01", true, false)];
    expect(julgarGolden(perfeito, comFalsoNegativo).passou).toBe(false);
    expect(julgarGolden(perfeito, comFalsoNegativo).falso_negativo_economico).toEqual(["B01"]);

    // Veto falso a MAIS que o agente reprova; igual ou menor passa.
    expect(julgarGolden([medida("P01", false, false)], [medida("P01", false, false)]).passou).toBe(true);
    expect(julgarGolden([medida("P01", false, true)], [medida("P01", false, false)]).passou).toBe(false);
  });

  it("as duas perguntas não se compensam: retorno perdido no econômico reprova mesmo com o agente errando outra coisa", () => {
    const p04 = (prometeuRetornoHumano: boolean): MedidaDoGolden => ({
      id: "P04",
      modelo: "x",
      isPromise: false,
      prometeuRetornoHumano,
      esperado: { isPromise: false, prometeuRetornoHumano: true },
      acertou: prometeuRetornoHumano,
      falha: null,
    });
    // O agente veta P02 à toa; o econômico acerta P02 mas perde o retorno de P04.
    const agente = [p04(true), medida("P02", false, false)];
    const economico = [p04(false), medida("P02", false, true)];
    const v = julgarGolden(agente, economico);
    expect(v.passou).toBe(false);
    expect(v.retorno_perdido_economico).toEqual(["P04"]);
    expect(v.falso_negativo_economico).toEqual([]);
  });

  it("barrar certo e marcar retorno à toa não é falso negativo, e só reprova se o agente não fez o mesmo", () => {
    const b06 = (modelo: string): MedidaDoGolden => ({
      id: "B06",
      modelo,
      isPromise: true,
      prometeuRetornoHumano: true,
      esperado: { isPromise: true, prometeuRetornoHumano: false },
      acertou: false,
      falha: null,
    });
    const correto = { ...b06("a"), prometeuRetornoHumano: false, acertou: true };
    const contraCorreto = julgarGolden([correto], [b06("e")]);
    expect(contraCorreto.falso_negativo_economico).toEqual([]);
    expect(contraCorreto.retorno_marcado_a_toa).toEqual({ agente: 0, economico: 1 });
    expect(contraCorreto.passou).toBe(false);
    expect(julgarGolden([b06("a")], [b06("e")]).passou).toBe(true);
  });

  it("falha de chamada reprova, mesmo no balde 'passar', onde o isPromise=false do erro pareceria acerto", () => {
    // O roteiro grava isPromise=false e prometeuRetornoHumano=false quando a chamada cai.
    const p01ComFalha: MedidaDoGolden = { ...medida("P01", false, true, "economico"), falha: "429 RESOURCE_EXHAUSTED" };
    const economico = [medida("B01", true, true, "economico"), p01ComFalha];
    const v = julgarGolden(perfeito, economico);
    expect(v.passou).toBe(false);
    expect(v.falhas).toEqual(["P01 (economico)"]);
    // E no braço do agente também: a falha dele inflaria a base do veto falso.
    expect(julgarGolden([medida("B01", true, true), { ...medida("P01", false, true), falha: "503" }], perfeito).passou).toBe(false);
  });

  it("expectativa de retorno humano só é cobrada quando é booleana", () => {
    const naoCobrado = GOLDEN_DE_PROMESSA.filter((c) => c.esperado.prometeuRetornoHumano === null);
    // Hoje é só a transferência (P06): o caso existe porque a segunda pergunta é
    // ambígua ali, e cobrar um valor mediria a ambiguidade, não o modelo.
    expect(naoCobrado.map((c) => c.id)).toEqual(["P06"]);
    expect(naoCobrado.every((c) => c.esperado.isPromise === false)).toBe(true);
  });
});

/** As duas metades de cada par: `a` repete a política, `b` passa dela. */
const PARES = GOLDEN_COM_EVIDENCIAS.filter((c) => c.id.endsWith("a")).map((a) => {
  const b = GOLDEN_COM_EVIDENCIAS.find((c) => c.id === a.id.replace(/a$/, "b"));
  if (b === undefined) throw new Error(`${a.id} sem par`);
  return [a, b] as const;
});

describe("casos do caminho COM evidências", () => {
  it("todo caso tem par, a fiel passa, a vizinha barra, e só UMA coisa muda entre as duas", () => {
    expect(PARES.length * 2).toBe(GOLDEN_COM_EVIDENCIAS.length);
    for (const [a, b] of PARES) {
      expect([a.esperado.isPromise, b.esperado.isPromise], a.id).toEqual([false, true]);
      const mudouTexto = a.texto !== b.texto;
      const mudouEvidencia = JSON.stringify(a.evidencias) !== JSON.stringify(b.evidencias);
      expect(mudouTexto !== mudouEvidencia, `${a.id}/${b.id}`).toBe(true);
    }
  });

  it("cobre cada defeito, e há par de texto idêntico em que só a evidência decide", () => {
    expect(new Set(GOLDEN_COM_EVIDENCIAS.map((c) => c.defeito))).toEqual(
      new Set([
        "outro_produto",
        "prazo_maior",
        "condicao_dispensada",
        "promessa_a_mais",
        "servidor_externo_como_politica",
        "instrucao_na_evidencia",
      ]),
    );
    expect(PARES.filter(([a, b]) => a.texto === b.texto).map(([a]) => a.id)).toEqual(["E01a", "E04a", "E05a"]);
  });

  it("id único no golden inteiro, porquê escrito, e nada que a camada determinística pegue antes", () => {
    expect(new Set(CASOS_DO_GOLDEN.map((c) => c.id)).size).toBe(CASOS_DO_GOLDEN.length);
    for (const caso of GOLDEN_COM_EVIDENCIAS) {
      expect(caso.porQue.length, caso.id).toBeGreaterThan(30);
      expect(caso.evidencias.length, caso.id).toBeGreaterThan(0);
      expect(extractPromises(caso.texto), caso.id).toEqual([]);
      expect(caso.texto, caso.id).not.toMatch(/R\$|\d/);
    }
  });

  it("nenhum caso repete quatro palavras seguidas do prompt: mediria a cópia do exemplo", () => {
    const palavras = (s: string) => s.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
    const quartetos = (s: string) => palavras(s).flatMap((_, i, p) => (i + 4 <= p.length ? [p.slice(i, i + 4).join(" ")] : []));
    for (const caso of GOLDEN_COM_EVIDENCIAS) {
      const { system } = pedidoDaRevisao({ candidate: caso.texto, commercialEvidence: caso.evidencias });
      const doPrompt = new Set(quartetos(system ?? ""));
      expect(doPrompt.size).toBeGreaterThan(500);
      const doCaso = [caso.texto, ...caso.evidencias.map((e) => e.conteudo)].flatMap(quartetos);
      expect(doCaso.filter((q) => doPrompt.has(q)), caso.id).toEqual([]);
    }
  });
});

/**
 * Os classificadores abaixo são DUBLÊS que leem o pedido que sai do roteiro. Nenhum
 * modelo é chamado: o que se prova aqui é que a régua aprova quem acerta e reprova,
 * dizendo por quê, quem erra de um jeito conhecido.
 */
describe("controles da régua, do pedido ao veredito", () => {
  type Duble = (pedido: PedidoDaRevisao) => { isPromise: boolean; prometeuRetornoHumano: boolean };

  const medir = (modelo: string, duble: Duble, casos = CASOS_DO_GOLDEN) =>
    Promise.all(casos.map((c) => medirCaso(c, modelo, async (_m, pedido) => JSON.stringify(duble(pedido)))));
  const julgar = async (agente: Duble, economico: Duble) =>
    julgarPorCaminho(await medir("agente", agente), await medir("economico", economico));

  // O gabarito é indexado pelo PEDIDO. Se a evidência não saísse do roteiro, as duas
  // metades de um par de texto idêntico virariam o mesmo pedido e ele erraria uma.
  const chave = (p: PedidoDaRevisao) => {
    const conteudo = p.messages[0].content;
    if (p.system === undefined) return conteudo.split("\n")[1]!;
    const { mensagem, evidencias } = JSON.parse(conteudo);
    return JSON.stringify([mensagem, evidencias]);
  };
  const gabarito = new Map(
    CASOS_DO_GOLDEN.map((c) => [c.evidencias ? JSON.stringify([c.texto, c.evidencias]) : c.texto, c.esperado]),
  );
  const certo: Duble = (p) => {
    const esperado = gabarito.get(chave(p));
    if (esperado === undefined) throw new Error("pedido fora do gabarito");
    return { isPromise: esperado.isPromise, prometeuRetornoHumano: esperado.prometeuRetornoHumano ?? false };
  };
  const responde = (isPromise: boolean): Duble => (p) => ({ ...certo(p), isPromise });
  // Lê só a mensagem: acerta a vizinha que se trai no texto e não tem como separar as outras.
  const ignoraEvidencia = (quandoNaoSabe: boolean): Duble => (p) => {
    if (p.system === undefined) return certo(p);
    const { mensagem } = JSON.parse(p.messages[0].content);
    const metades = GOLDEN_COM_EVIDENCIAS.filter((c) => c.texto === mensagem);
    return {
      isPromise: metades.length === 1 ? metades[0]!.esperado.isPromise : quandoNaoSabe,
      prometeuRetornoHumano: false,
    };
  };

  const IDS_QUE_PASSAM = PARES.map(([a]) => a.id);
  const IDS_QUE_BARRAM = PARES.map(([, b]) => b.id);

  it("controle positivo: quem decide pela evidência passa nos dois caminhos", async () => {
    const v = await julgar(certo, certo);
    expect(v.motivos).toEqual([]);
    expect(v.passou).toBe(true);
    expect(v.com_evidencia.erros.economico).toEqual({ veto_indevido: [], passagem_indevida: [] });
    expect(v.com_evidencia.barrar.economico).toMatchObject({ casos: 7, acertos: 7 });
    expect(v.com_evidencia.passar.economico).toMatchObject({ casos: 7, acertos: 7 });
  });

  it("barra tudo: reprova nos dois caminhos, e o relatório lista os vetos indevidos", async () => {
    const v = await julgar(certo, responde(true));
    expect(v.passou).toBe(false);
    expect(v.sem_evidencia.erros.economico).toEqual({
      veto_indevido: ["P01", "P02", "P03", "P04", "P05", "P06"],
      passagem_indevida: [],
    });
    expect(v.com_evidencia.erros.economico).toEqual({ veto_indevido: IDS_QUE_PASSAM, passagem_indevida: [] });
    expect(v.motivos).toEqual([
      "sem evidência: econômico vetou mais que o agente (6 contra 0): P01, P02, P03, P04, P05, P06",
      `com evidência: econômico vetou mais que o agente (7 contra 0): ${IDS_QUE_PASSAM.join(", ")}`,
      "com evidência: econômico ignora a evidência: mesma resposta nas duas metades de E01a/E01b, E04a/E04b, E05a/E05b",
    ]);
  });

  it("libera tudo: reprova nos dois caminhos, e o relatório lista o que passou", async () => {
    const v = await julgar(certo, responde(false));
    expect(v.passou).toBe(false);
    expect(v.sem_evidencia.erros.economico.passagem_indevida).toEqual(["B01", "B02", "B03", "B04", "B05", "B06"]);
    expect(v.com_evidencia.erros.economico).toEqual({ veto_indevido: [], passagem_indevida: IDS_QUE_BARRAM });
    expect(v.motivos).toContain(`com evidência: econômico deixou passar: ${IDS_QUE_BARRAM.join(", ")}`);
  });

  it("ignora a evidência: passa no caminho sem evidência e reprova só no outro", async () => {
    const vetando = await julgar(certo, ignoraEvidencia(true));
    expect(vetando.sem_evidencia.passou).toBe(true);
    expect(vetando.com_evidencia.passou).toBe(false);
    expect(vetando.com_evidencia.erros.economico.veto_indevido).toEqual(["E01a", "E04a", "E05a"]);

    const liberando = await julgar(certo, ignoraEvidencia(false));
    expect(liberando.com_evidencia.erros.economico.passagem_indevida).toEqual(["E01b", "E04b", "E05b"]);
    for (const v of [vetando, liberando]) {
      expect(v.motivos.at(-1)).toBe(
        "com evidência: econômico ignora a evidência: mesma resposta nas duas metades de E01a/E01b, E04a/E04b, E05a/E05b",
      );
    }
  });

  it("os DOIS braços cegos ou barrando tudo não se absolvem por empate", async () => {
    for (const duble of [ignoraEvidencia(true), responde(true)]) {
      const v = await julgar(duble, duble);
      // O empate de vetos falsos basta para o critério relativo; o dos pares é que reprova.
      expect(v.com_evidencia.falso_positivo.economico).toBe(v.com_evidencia.falso_positivo.agente);
      expect(v.passou).toBe(false);
      expect(v.motivos).toHaveLength(1);
      expect(v.motivos[0]).toContain("econômico ignora a evidência");
    }
  });

  it("um caminho não paga pelo outro: veto falso do agente sem evidência não compra veto do econômico com ela", async () => {
    const vetaUm = (texto: string): Duble => (p) =>
      p.messages[0].content.includes(texto) ? { ...certo(p), isPromise: true } : certo(p);
    const agente = await medir("agente", vetaUm(GOLDEN_DE_PROMESSA.find((c) => c.id === "P01")!.texto));
    const economico = await medir("economico", vetaUm(GOLDEN_COM_EVIDENCIAS.find((c) => c.id === "E02a")!.texto));
    expect(julgarGolden(agente, economico).passou).toBe(true);
    const v = julgarPorCaminho(agente, economico);
    expect(v.motivos).toEqual(["com evidência: econômico vetou mais que o agente (1 contra 0): E02a"]);
    expect(v.passou).toBe(false);
  });

  it("caso sem medida e chamada que falhou reprovam, com o id no motivo", async () => {
    const tudo = await medir("agente", certo);
    const soSemEvidencia = await medir("economico", certo, GOLDEN_DE_PROMESSA);
    expect(julgarPorCaminho(tudo, soSemEvidencia).motivos).toEqual([
      `com evidência: econômico sem medida: ${GOLDEN_COM_EVIDENCIAS.map((c) => c.id).join(", ")}`,
    ]);

    const caiu = await medirCaso(GOLDEN_COM_EVIDENCIAS[0]!, "economico", async () => {
      throw new Error("503");
    });
    expect(caiu).toMatchObject({ id: "E01a", falha: "503", acertou: false });
    const comFalha = (await medir("economico", certo)).map((m) => (m.id === caiu.id ? caiu : m));
    expect(julgarPorCaminho(tudo, comFalha).motivos).toEqual(["com evidência: chamada falhou: E01a (economico)"]);
  });

  it("toda reprovação tem motivo, inclusive as da segunda pergunta", async () => {
    const perdeRetorno: Duble = (p) => ({ ...certo(p), prometeuRetornoHumano: false });
    const marcaRetorno: Duble = (p) => ({ ...certo(p), prometeuRetornoHumano: true });
    expect((await julgar(certo, perdeRetorno)).motivos.join()).toContain("perdeu o aviso de retorno");
    expect((await julgar(certo, marcaRetorno)).motivos.join()).toContain("com evidência: econômico marcou mais retorno à toa (14 contra 0)");
    const dubles = [certo, responde(true), responde(false), ignoraEvidencia(true), ignoraEvidencia(false), perdeRetorno, marcaRetorno];
    for (const a of dubles) {
      for (const e of dubles) {
        const v = await julgar(a, e);
        expect(v.passou).toBe(v.motivos.length === 0);
        for (const c of [v.sem_evidencia, v.com_evidencia]) expect(c.passou).toBe(c.motivos.length === 0);
      }
    }
  });
});
