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
  const r = (metrica: (typeof METRICAS)[number], numerador: number, denominador: number | null, unidade: "contagem" | "proporcao" = "contagem") => ({
    metrica, unidade, numerador, denominador, valor: unidade === "proporcao" && denominador ? numerador / denominador : numerador,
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
    return [c.recomendacao, c.efeito, c.ressalvas[0]];
  };
  const PIOROU = ["reverter", "piorou", "sem_causa"];
  const MELHOROU = ["manter", "melhorou", "sem_causa"];
  const IGUAL = ["manter", null, "sem_causa"];
  const ACASO = ["esperar", null, "pode_ser_acaso"];
  const SEM_BASE = ["esperar", null, "sem_base"];
  const DA_PESSOA = [null, null, "sem_teste"];
  it.each<[string, (typeof METRICAS)[number], Par, Par, unknown[]]>([
    ["um lado só com base não basta", "faltas_na_agenda", [1, 10], [1, 2], SEM_BASE],
    ["nem quando o lado pequeno é o de antes", "passados_para_pessoa", [1, 2], [1, 10], SEM_BASE],
    ["nenhum atendimento depois", "passados_para_pessoa", [10, 50], [0, 0], SEM_BASE],
    ["variação grande em poucos casos", "faltas_na_agenda", [2, 10], [5, 10], ACASO],
    ["melhora que também cabe no acaso", "faltas_na_agenda", [5, 10], [2, 10], ACASO],
    ["variação grande em mais casos", "passados_para_pessoa", [10, 50], [13, 50], ACASO],
    ["a mesma variação com muitos casos", "passados_para_pessoa", [1000, 5000], [1300, 5000], PIOROU],
    ["abaixo do limite, mesmo sem ser acaso", "passados_para_pessoa", [1000, 5000], [1150, 5000], IGUAL],
    ["mais passagens do que atendimentos", "passados_para_pessoa", [10, 20], [40, 20], PIOROU],
    ["menos faltas é melhor", "faltas_na_agenda", [20, 40], [8, 40], MELHOROU],
    ["mais conversão é melhor", "conversao_dos_criados", [8, 40], [20, 40], MELHOROU],
    ["menos conversão é pior", "conversao_dos_criados", [20, 40], [8, 40], PIOROU],
    ["zero antes, um depois", "faltas_na_agenda", [0, 20], [1, 20], ACASO],
    ["zero antes, muitos depois", "faltas_na_agenda", [0, 20], [8, 20], PIOROU],
    ["muitos antes, zero depois", "passados_para_pessoa", [12, 40], [0, 40], MELHOROU],
    ["zero dos dois lados", "faltas_na_agenda", [0, 20], [0, 20], IGUAL],
    ["contagem que some", "negocios_criados", [30, null], [0, null], PIOROU],
    ["contagem que cabe no acaso", "negocios_criados", [10, null], [7, null], ACASO],
    ["contagem pequena", "perdidos_no_periodo", [0, null], [6, null], SEM_BASE],
    ["fila do momento não tem teste", "clientes_aguardando", [5, null], [50, null], DA_PESSOA],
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
    const espera = (valor: number) => ({ metrica: "espera_por_resposta_p90" as const, unidade: "segundos" as const, valor, numerador: null, denominador: 80 });
    expect(concluir(espera(7200), espera(600), true)).toEqual({
      situacao: "medida", grau: "observado", recomendacao: null, efeito: null, ressalvas: ["sem_teste", "sem_causa"],
    });
  });

  it("grupo: só o descadastro bem acima do limite é piora afirmada", () => {
    const efeito = (m: (typeof METRICAS)[number], n: number, d: number) => concluir(r(m, n, d, "proporcao"), null, true).efeito;
    expect([efeito("descadastros_no_grupo", 1, 11), efeito("descadastros_no_grupo", 3, 11), efeito("responderam_no_grupo", 0, 10)]).toEqual([null, "piorou", null]);
  });
  it("sem comparação não recomenda, salvo sinal claramente ruim", () => {
    expect(diz({ ...r("faltas_na_agenda", 0, 0), valor: null }, r("faltas_na_agenda", 5, 20), true)).toBe("sem_dado/insuficiente/esperar");
    expect(diz(r("faltas_na_agenda", 5, 20), null, true)).toBe("medida/observado/null");
    expect(diz(r("faltas_na_agenda", 3, 5), r("faltas_na_agenda", 1, 5), true)).toBe("medida/insuficiente/esperar");
    expect(diz(r("responderam_no_grupo", 0, 9, "proporcao"), null, true)).toBe("medida/insuficiente/null");
    expect(diz(r("responderam_no_grupo", 0, 10, "proporcao"), null, true)).toBe("medida/observado/ajustar");
    expect(diz(r("responderam_no_grupo", 1, 28, "proporcao"), null, true)).toBe("medida/observado/null");
    expect(diz(r("descadastros_no_grupo", 0, 28, "proporcao"), null, true)).toBe("medida/observado/null");
    expect(diz(r("descadastros_no_grupo", 2, 28, "proporcao"), null, true)).toBe("medida/observado/ajustar");
  });
});
