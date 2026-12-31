import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * O BLOCO «CLASSIFICAÇÃO COMERCIAL» FALA INGLÊS (#6405).
 *
 * O componente `components/kanban/ClassificacaoComercial.tsx` já passa todas as
 * frases por `t("…")`, mas as 14 chaves abaixo faltavam em
 * `lib/i18n/traducoes/en.json`. Chave ausente cai no português de propósito
 * (decisão 18.2), então quem abre o Funil em inglês via o bloco inteiro em
 * português sem nenhum erro.
 *
 * Este teste lê o catálogo de verdade e cobra as 14 chaves: existência, valor
 * não vazio e valor sem letra portuguesa nem palavra da lista do teste
 * `catalogo-em-ingles-esta-em-ingles`.
 */

const CAMINHO = join(__dirname, "..", "..", "lib", "i18n", "traducoes", "en.json");
const CATALOGO = JSON.parse(readFileSync(CAMINHO, "utf8")) as Record<string, string>;

const CHAVES = [
  "Motivo apagado pela anonimização",
  "Não foi possível confirmar o resultado. Recarregue antes de tentar novamente.",
  "Classificação comercial",
  "Não comercial",
  "Comercial",
  "Histórico preservado. Este negócio fica fora do Radar e das métricas comerciais, e os follow-ups dele não enviam.",
  "Este contato foi anonimizado. A classificação não pode ser restaurada.",
  "Motivo da classificação",
  "Escreva o que decide o caso (golpe, spam, contato sem finalidade comercial…).",
  "Restaurar não retoma follow-ups antigos. Uma demanda nova precisa ser iniciada pela equipe.",
  "O negócio não será ganho, perdido nem apagado. A classificação pode ser desfeita.",
  "Confirmar classificação",
  "Restaurar como comercial",
  "Classificar como não comercial",
] as const;

const LETRA_DO_PORTUGUES = /[ãõçáéíóúâêôà]/i;
const palavras = (texto: string) => texto.split(/[^\p{L}]+/u).filter(Boolean);

/** A mesma lista do teste `catalogo-em-ingles-esta-em-ingles`. */
const PALAVRAS_DO_PORTUGUES = new Set(
  (
    "para uma pelo pela seu sua seus suas isso este esta quando ainda agora aqui quem pode mais muito " +
    "nenhum nenhuma salvar enviar editar excluir mensagem mensagens contato contatos conversa conversas " +
    "cliente clientes equipe empresa empresas tela funil etapa"
  ).split(" "),
);

/** O que a tradução não pode carregar: acento português ou palavra que só o português usa. */
function sobraDePortugues(valor: string): string[] {
  return palavras(valor).filter(
    (palavra) => LETRA_DO_PORTUGUES.test(palavra) || PALAVRAS_DO_PORTUGUES.has(palavra.toLowerCase()),
  );
}

describe("as frases da Classificação comercial em inglês", () => {
  it("cobre as 14 chaves que o componente pede", () => {
    expect(CHAVES).toHaveLength(14);
  });

  it.each(CHAVES)("%s existe e está em inglês", (chave) => {
    expect(chave in CATALOGO, `chave ausente em en.json: ${JSON.stringify(chave)}`).toBe(true);
    const valor = CATALOGO[chave] ?? "";
    expect(valor.trim(), `tradução vazia para ${JSON.stringify(chave)}`).not.toBe("");
    expect(
      sobraDePortugues(valor),
      `${JSON.stringify(chave)} → ${JSON.stringify(valor)} ainda carrega português`,
    ).toEqual([]);
  });
});
