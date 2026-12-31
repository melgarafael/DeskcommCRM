/**
 * A RÉGUA ÚNICA DAS OPÇÕES DE PROVEDOR (#5910) — o valor gravado nunca some.
 *
 * O que se mede aqui é a função que o painel de Provedores e o onboarding
 * passaram a dividir. O caso real que ela fecha: organização com
 * `settings.llm.provider = "openai-assinatura"` e o módulo `login_codex`
 * desligado — a lista do servidor não traz a assinatura, o `<Select>` não achava
 * o valor salvo e a caixa "Provedor" abria EM BRANCO.
 *
 * A segunda metade do arquivo é uma CERCA: os dois seletores têm de continuar
 * chamando esta função. Voltar a montar a lista no componente (com o filtro
 * `|| p.id === provedor` copiado à mão) foi o defeito original, e o conserto de
 * uma tela só deixaria a outra mentindo.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { opcoesDeProvedor } from "@/lib/ai/opcoes-de-provedor";

const OFERECIDOS: readonly { id: string; rotulo: string }[] = [
  { id: "anthropic", rotulo: "Anthropic (Claude)" },
  { id: "deepseek", rotulo: "DeepSeek" },
];

describe("opcoesDeProvedor — a lista oferecida mais o valor gravado", () => {
  it("provedor oferecido continua exatamente como veio", () => {
    expect(opcoesDeProvedor(OFERECIDOS, "anthropic")).toEqual([
      { id: "anthropic", rotulo: "Anthropic (Claude)", oferecido: true },
      { id: "deepseek", rotulo: "DeepSeek", oferecido: true },
    ]);
  });

  it("valor gravado fora da lista entra no fim, pelo NOME do vocabulário", () => {
    // É o caso da issue: a assinatura gravada e fora do GET.
    const opcoes = opcoesDeProvedor(OFERECIDOS, "openai-assinatura");
    expect(opcoes).toHaveLength(3);
    expect(opcoes.at(-1)).toEqual({
      id: "openai-assinatura",
      rotulo: "OpenAI pela assinatura (ChatGPT)",
      oferecido: false,
    });
  });

  it("id que o vocabulário não conhece aparece CRU — nunca em branco", () => {
    expect(opcoesDeProvedor(OFERECIDOS, "gateway-da-casa").at(-1)).toEqual({
      id: "gateway-da-casa",
      rotulo: "gateway-da-casa",
      oferecido: false,
    });
  });

  it("sem valor gravado não nasce opção fantasma", () => {
    expect(opcoesDeProvedor(OFERECIDOS, null)).toHaveLength(2);
    expect(opcoesDeProvedor(OFERECIDOS, undefined)).toHaveLength(2);
    expect(opcoesDeProvedor(OFERECIDOS, "   ")).toHaveLength(2);
  });

  it("instalação sem nenhum provedor oferecido ainda mostra o gravado", () => {
    expect(opcoesDeProvedor([], "openai-assinatura")).toEqual([
      { id: "openai-assinatura", rotulo: "OpenAI pela assinatura (ChatGPT)", oferecido: false },
    ]);
  });

  it("não muta a lista recebida nem duplica o valor gravado", () => {
    const entrada = OFERECIDOS.map((p) => ({ ...p }));
    const antes = JSON.stringify(entrada);
    opcoesDeProvedor(entrada, "deepseek");
    expect(JSON.stringify(entrada)).toBe(antes);
    expect(opcoesDeProvedor(entrada, "deepseek")).toHaveLength(2);
  });
});

/**
 * A CERCA DA FONTE ÚNICA. As duas telas têm de perguntar à MESMA função de onde
 * vêm as opções — e nenhuma delas pode voltar a filtrar o provedor gravado à
 * mão, que foi como a do onboarding e a do painel divergiram.
 */
describe("as duas telas bebem da mesma função", () => {
  const raiz = join(__dirname, "..", "..");
  const telas = [
    "app/app/ai/providers/_components/PainelDeProvedores.tsx",
    "app/onboarding/setup-ai/_inteligencia.tsx",
  ];

  it.each(telas)("%s usa opcoesDeProvedor", (caminho) => {
    const fonte = readFileSync(join(raiz, caminho), "utf8");
    expect(fonte).toContain('from "@/lib/ai/opcoes-de-provedor"');
    expect(fonte).toContain("opcoesDeProvedor(");
  });

  it.each(telas)("%s não filtra o provedor gravado à mão", (caminho) => {
    const fonte = readFileSync(join(raiz, caminho), "utf8");
    // O idioma que divergiu: `PROVEDORES.filter((p) => p.id !== ASSINATURA || p.id === provedor)`.
    expect(fonte).not.toMatch(/\|\|\s*p\.id === provedor/);
    expect(fonte).not.toMatch(/dados\.provedores\.map\(/);
  });
});
