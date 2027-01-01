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
    expect(diz(r("passados_para_pessoa", 13, 50), r("passados_para_pessoa", 10, 50), true)).toBe("medida/comparado/reverter");
    expect(diz(r("passados_para_pessoa", 13, 50), r("passados_para_pessoa", 10, 50), false)).toBe("medida/comparado/ajustar");
  });
  it("o sentido depende do número: menos fechamento é pior", () => {
    expect(diz(r("taxa_de_fechamento", 5, 20, "proporcao"), r("taxa_de_fechamento", 10, 20, "proporcao"), true)).toBe("medida/comparado/reverter");
    expect(diz(r("taxa_de_fechamento", 10, 20, "proporcao"), r("taxa_de_fechamento", 5, 20, "proporcao"), true)).toBe("medida/comparado/manter");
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
