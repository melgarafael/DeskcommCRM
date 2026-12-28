import { describe, expect, it } from "vitest";
import { lerRespostaDeConfiguracao } from "./configurar-funil";

const quadro = {
  nome: "Orçamentos",
  etapas: [
    { nome: "Entrada", passo: "new" },
    { nome: "Orçamento enviado", passo: "negotiating" },
    { nome: "Fechado", passo: "won" },
    { nome: "Recusado", passo: "lost" },
  ],
};
describe("proposta da IA interna para o funil", () => {
  it("preserva a proposta válida que a pessoa poderá aprovar", () => {
    expect(lerRespostaDeConfiguracao(JSON.stringify({ quadro }))).toEqual({ quadro });
  });
  it("aceita uma pergunta de esclarecimento sem produzir um quadro", () => {
    const pergunta = "Em que momento sua equipe considera a venda fechada?";
    expect(lerRespostaDeConfiguracao(JSON.stringify({ pergunta }))).toEqual({ pergunta });
  });
  it.each([
    { quadro: { ...quadro, etapas: quadro.etapas.slice(0, 3) } },
    { quadro: { ...quadro, etapas: [...quadro.etapas, { nome: "ENTRADA", passo: null }] } },
    { quadro: { ...quadro, etapas: [...quadro.etapas, { nome: "Contato", passo: "new" }] } },
    { quadro: { ...quadro, etapas: [...quadro.etapas, { nome: " ", passo: null }] } },
    { quadro, publicar: true },
    { quadro, pergunta: "Confirma?" },
    { pergunta: " " },
    { quadro: { ...quadro, nome: "   " } },
  ])("recusa proposta inválida ou ação fora do escopo", (valor) => {
    expect(lerRespostaDeConfiguracao(JSON.stringify(valor))).toBeNull();
  });
});
