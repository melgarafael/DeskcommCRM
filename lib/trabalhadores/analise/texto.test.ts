import { describe, expect, it } from "vitest";

import { taxaDoFunil } from "@/lib/metrics/taxa-do-funil";

import { concluir } from "../avaliacao/concluir";
import { METRICAS } from "../contratos";
import { DEFINICAO, RESSALVA } from "../metricas/definicoes";
import { comValores, problemaDoTexto } from "./texto";
import { montarSelecao } from "./universo";

const ID = "00000000-0000-4000-8000-000000000001";

describe("número escrito pelo modelo", () => {
  it.each([
    ["Foram 12 clientes", ""], ["Quase metade desistiu", ""], ["Três pediram desconto", ""], ["Cresceu muito %", ""],
    ["Custa 1.500", "custa 1500"], ["Trezentos reais", "300"],
  ])("recusa: %s", (texto, fala) => expect(problemaDoTexto(texto, fala)).toBe("numero_sem_medida"));
  it.each([
    ["Vários clientes pediram desconto", ""], ["Perguntou se custa 1.500", "custa 1.500?"], [`Foram {{metrica:${ID}}} conversas`, ""],
    ["Uma cliente reclamou", ""],
  ])("aceita: %s", (texto, fala) => expect(problemaDoTexto(texto, fala)).toBeNull());
  it.each(["fale com ana@exemplo.test", "veja www.exemplo.test", "ligue (32) 99999-0000"])("dado de contato, nem copiado da conversa: %s", (texto) =>
    expect(problemaDoTexto(texto, texto)).toBe("dado_de_contato"));

  it("não medido nunca vira zero", () => {
    const troca = (valor: number | null, unidade: "contagem" | "proporcao" | "segundos") => comValores(`{{metrica:${ID}}}`, new Map([[ID, { valor, unidade }]]));
    expect([troca(null, "contagem"), troca(0, "contagem"), troca(0.125, "proporcao"), troca(3900, "segundos")]).toEqual(["não medido", "0", "12,5%", "1 h 05 min"]);
    expect(taxaDoFunil({ criados: 0, ganhos: 0, truncado: false })).toBeNull();
    expect(taxaDoFunil({ criados: 5000, ganhos: 10, truncado: true })).toBeNull();
  });
});

it("toda métrica tem definição, e a tela recebe frase sem algarismo", () => {
  expect(Object.keys(DEFINICAO).sort()).toEqual([...METRICAS].sort());
  for (const frase of [...Object.values(DEFINICAO).map((d) => d.texto), ...Object.values(RESSALVA)]) expect(frase).not.toMatch(/\d/);
});

describe("amostra", () => {
  // 01h UTC do dia 11 ainda é dia 10 em São Paulo.
  const conversas = Array.from({ length: 200 }, (_, i) => ({ conversation_id: `c${i}`, em: i < 100 ? "2026-03-11T01:00:00Z" : "2026-03-15T12:00:00Z" }));
  const dentro = (tarefa: string) => montarSelecao(conversas, "rapida", tarefa, "America/Sao_Paulo").filter((l) => l.situacao === "pendente").map((l) => l.conversation_id);
  it("sessenta, espalhadas pelos dias, iguais ao refazer e diferentes em outra tarefa", () => {
    const uma = dentro("t1");
    expect(uma).toHaveLength(60);
    expect(uma.filter((c) => Number(c.slice(1)) < 100)).toHaveLength(30);
    expect(dentro("t1")).toEqual(uma);
    expect(dentro("t2")).not.toEqual(uma);
  });
  it("completa não corta", () => expect(montarSelecao(conversas, "completa", "t", "UTC").every((l) => l.situacao === "pendente")).toBe(true));
});

describe("conclusão da avaliação", () => {
  const SEMANA = { de: "2026-03-10T12:00:00.000Z", ate: "2026-03-17T12:00:00.000Z" };
  const r = (metrica: (typeof METRICAS)[number], numerador: number, denominador: number | null, unidade: "contagem" | "proporcao" = "contagem") => ({
    metrica, unidade, numerador, denominador, conversas: numerador, ...SEMANA, ressalvas: [], valor: unidade === "proporcao" && denominador ? numerador / denominador : numerador,
  });
  const diz = (...a: Parameters<typeof concluir>) => {
    const c = concluir(...a);
    expect(c.ressalvas).toContain("sem_causa");
    return `${c.situacao}/${c.grau}/${c.recomendacao}`;
  };
  it("compara taxa com taxa: semana mais cheia não é pior", () => {
    expect(diz(r("passados_para_pessoa", 20, 100), r("passados_para_pessoa", 10, 50), true)).toBe("medida/comparado/manter");
    expect(diz(r("passados_para_pessoa", 30, 50), r("passados_para_pessoa", 10, 50), true)).toBe("medida/comparado/reverter");
    expect(diz(r("passados_para_pessoa", 30, 50), r("passados_para_pessoa", 10, 50), false)).toBe("medida/comparado/ajustar");
  });
  it("o sentido depende do número: menos fechamento é pior", () => {
    expect(diz(r("taxa_de_fechamento", 10, 40, "proporcao"), r("taxa_de_fechamento", 20, 40, "proporcao"), true)).toBe("medida/comparado/reverter");
    expect(diz(r("taxa_de_fechamento", 20, 40, "proporcao"), r("taxa_de_fechamento", 10, 40, "proporcao"), true)).toBe("medida/comparado/manter");
  });

  type Par = [numerador: number, denominador: number | null];
  const compara = (metrica: (typeof METRICAS)[number], antes: Par, depois: Par) => {
    const c = concluir(r(metrica, ...depois), r(metrica, ...antes), true);
    return [c.recomendacao, c.piorou, c.ressalvas[0]];
  };
  const PIOROU = ["reverter", true, "sem_causa"];
  /** Melhorou ou ficou igual: a recomendação é a mesma. */
  const MANTER = ["manter", false, "sem_causa"];
  const ACASO = ["esperar", false, "pode_ser_acaso"];
  const SEM_BASE = ["esperar", false, "sem_base"];
  const DA_PESSOA = [null, false, "sem_teste"];
  it.each<[string, (typeof METRICAS)[number], Par, Par, unknown[]]>([
    ["um lado só com base não basta", "faltas_na_agenda", [1, 10], [1, 2], SEM_BASE],
    ["nem quando o lado pequeno é o de antes", "passados_para_pessoa", [1, 2], [1, 10], SEM_BASE],
    ["nenhum atendimento depois", "passados_para_pessoa", [10, 50], [0, 0], SEM_BASE],
    ["variação grande em poucos casos", "faltas_na_agenda", [2, 10], [5, 10], ACASO],
    ["melhora que também cabe no acaso", "faltas_na_agenda", [5, 10], [2, 10], ACASO],
    ["variação grande em mais casos", "passados_para_pessoa", [10, 50], [13, 50], ACASO],
    ["a mesma variação com muitos casos", "passados_para_pessoa", [1000, 5000], [1300, 5000], PIOROU],
    ["abaixo do limite, mesmo sem ser acaso", "passados_para_pessoa", [1000, 5000], [1150, 5000], MANTER],
    ["mais passagens do que atendimentos", "passados_para_pessoa", [10, 20], [40, 20], PIOROU],
    ["menos faltas é melhor", "faltas_na_agenda", [20, 40], [8, 40], MANTER],
    ["mais conversão é melhor", "conversao_dos_criados", [8, 40], [20, 40], MANTER],
    ["menos conversão é pior", "conversao_dos_criados", [20, 40], [8, 40], PIOROU],
    ["zero antes, um depois", "faltas_na_agenda", [0, 20], [1, 20], ACASO],
    ["zero antes, muitos depois", "faltas_na_agenda", [0, 20], [8, 20], PIOROU],
    ["muitos antes, zero depois", "passados_para_pessoa", [12, 40], [0, 40], MANTER],
    ["zero dos dois lados", "faltas_na_agenda", [0, 20], [0, 20], MANTER],
    ["contagem que some", "negocios_criados", [30, null], [0, null], PIOROU],
    ["contagem que cabe no acaso", "negocios_criados", [10, null], [7, null], ACASO],
    ["contagem pequena", "perdidos_no_periodo", [0, null], [6, null], SEM_BASE],
    ["fila do momento não tem teste", "clientes_aguardando", [5, null], [50, null], DA_PESSOA],
    ["o que é do momento não tem antes", "negocios_sem_proximo_passo", [40, 40], [5, 40], DA_PESSOA],
    ["passagens sem o total de atendimentos", "passados_para_pessoa", [10, 50], [40, null], DA_PESSOA],
  ])("acaso: %s", (_, metrica, antes, depois, esperado) => expect(compara(metrica, antes, depois)).toEqual(esperado));

  it("a conta do acaso é a dos testes exatos conhecidos, com o corte em um para vinte", () => {
    // Fisher unilateral: 3 em 10 contra 8 em 10 = 0,0349; contra 7 em 10 = 0,0894.
    expect(compara("faltas_na_agenda", [3, 10], [8, 10])).toEqual(PIOROU);
    expect(compara("faltas_na_agenda", [3, 10], [7, 10])).toEqual(ACASO);
    // Duas contagens: 5 contra 13 = 0,0481; 5 contra 12 = 0,0717.
    expect(compara("negocios_criados", [13, null], [5, null])).toEqual(PIOROU);
    expect(compara("negocios_criados", [12, null], [5, null])).toEqual(ACASO);
  });

  it("tempo: só há o percentil, então mostra o número e a decisão é da pessoa", () => {
    const espera = (valor: number) => ({ metrica: "espera_por_resposta_p90" as const, unidade: "segundos" as const, valor, numerador: null, denominador: 80, ...SEMANA, ressalvas: [] });
    expect(concluir(espera(7200), espera(600), true)).toEqual({
      situacao: "medida", grau: "observado", recomendacao: null, piorou: false, ressalvas: ["sem_teste", "sem_causa"],
    });
  });

  it("grupo: só o descadastro bem acima do limite é piora afirmada", () => {
    const piorou = (m: (typeof METRICAS)[number], n: number, d: number) => concluir(r(m, n, d, "proporcao"), null, true).piorou;
    expect([piorou("descadastros_no_grupo", 1, 11), piorou("descadastros_no_grupo", 3, 11), piorou("responderam_no_grupo", 0, 30)]).toEqual([false, true, false]);
  });

  it("passagem repetida da mesma conversa não vira certeza", () => {
    const passagens = (vezes: number, conversas: number | null) => ({ ...r("passados_para_pessoa", vezes, 100), conversas });
    const c = (antes: [number, number | null], depois: [number, number | null]) => concluir(passagens(...depois), passagens(...antes), true);
    expect(c([10, 10], [40, 40])).toMatchObject({ recomendacao: "reverter", piorou: true });
    expect(c([10, 10], [40, 12])).toMatchObject({ recomendacao: "esperar", piorou: false, ressalvas: ["pode_ser_acaso", "sem_causa"] });
    // Mais vezes em menos conversas; com muitos casos, a conta não pode estourar para "certeza".
    expect(c([10, 10], [40, 8])).toMatchObject({ recomendacao: "esperar", piorou: false });
    expect(c([5000, 5000], [9000, 100])).toMatchObject({ recomendacao: "esperar", piorou: false });
    expect(c([10, null], [40, 40])).toMatchObject({ recomendacao: null, ressalvas: ["sem_teste", "sem_causa"] });
  });

  it("contagem sem total só se compara em semanas inteiras; com total, em qualquer prazo", () => {
    const em = (metrica: (typeof METRICAS)[number], dias: number, antes: Par, depois: Par) => {
      const prazo = { de: SEMANA.de, ate: new Date(Date.parse(SEMANA.de) + dias * 86_400_000).toISOString() };
      return concluir({ ...r(metrica, ...depois), ...prazo }, { ...r(metrica, ...antes), ...prazo }, true);
    };
    for (const dias of [7, 14]) expect(em("atendimentos", dias, [40, null], [10, null])).toMatchObject({ recomendacao: "reverter" });
    for (const dias of [1, 3, 10]) {
      expect(em("atendimentos", dias, [40, null], [10, null])).toMatchObject({ grau: "observado", recomendacao: null, ressalvas: ["sem_teste", "sem_causa"] });
    }
    expect(em("faltas_na_agenda", 3, [2, 40], [20, 40])).toMatchObject({ recomendacao: "reverter" });
  });

  it("registro que começou no meio de um dos períodos não se compara", () => {
    const [antes, depois] = [r("passados_para_pessoa", 1, 50), r("passados_para_pessoa", 30, 50)];
    const cortado = { ressalvas: [RESSALVA.registro_comecou_depois] };
    for (const [d, a] of [[depois, { ...antes, ...cortado }], [{ ...depois, ...cortado }, antes]] as const) {
      expect(concluir(d, a, true)).toEqual({
        situacao: "medida", grau: "observado", recomendacao: null, piorou: false, ressalvas: ["registro_comecou_depois", "sem_causa"],
      });
    }
  });
  it("sem comparação não recomenda, salvo sinal claramente ruim", () => {
    expect(diz({ ...r("faltas_na_agenda", 0, 0), valor: null }, r("faltas_na_agenda", 5, 20), true)).toBe("sem_dado/insuficiente/esperar");
    expect(diz(r("faltas_na_agenda", 5, 20), null, true)).toBe("medida/observado/null");
    expect(diz(r("faltas_na_agenda", 3, 5), r("faltas_na_agenda", 1, 5), true)).toBe("medida/insuficiente/esperar");
    expect(diz(r("responderam_no_grupo", 0, 9, "proporcao"), null, true)).toBe("medida/insuficiente/null");
    expect(diz(r("responderam_no_grupo", 0, 29, "proporcao"), null, true)).toBe("medida/insuficiente/esperar");
    expect(diz(r("agendaram_no_grupo", 0, 30, "proporcao"), null, true)).toBe("medida/observado/ajustar");
    expect(diz(r("responderam_no_grupo", 1, 28, "proporcao"), null, true)).toBe("medida/observado/null");
    expect(diz(r("descadastros_no_grupo", 0, 28, "proporcao"), null, true)).toBe("medida/observado/null");
    expect(diz(r("descadastros_no_grupo", 2, 28, "proporcao"), null, true)).toBe("medida/insuficiente/esperar");
    expect(diz(r("descadastros_no_grupo", 5, 28, "proporcao"), null, true)).toBe("medida/observado/ajustar");
  });
});
