import { termoSemAcento } from "@/lib/inbox/termo-de-busca";

/** Quem é o cliente do negócio, para a linha sob o título do card. */
export interface IdentidadeDoCard {
  empresa: string | null;
  contato: string | null;
}

/** Sem acento, sem caixa, sem pontuação, espaços colapsados. */
function normalizar(texto: string): string {
  return termoSemAcento(texto)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** `parte` aparece em `titulo` como PALAVRAS INTEIRAS ("Ana" não está em "Mariana"). */
function tituloJaDiz(tituloNormalizado: string, parte: string): boolean {
  return ` ${tituloNormalizado} `.includes(` ${parte} `);
}

/**
 * O que o card diz sobre o cliente, tirando o que o título já diz.
 *
 * - a empresa some se vazia ou se o título já a contém (palavras inteiras);
 * - o contato some se vazio, se o título já o contém, ou se é igual à empresa
 *   (prospecção: o `display_name` do contato é o nome da empresa);
 * - sobrou nada → `null`: o card fica exatamente como era.
 *
 * "Ana" no título NÃO esconde "Ana Souza" (o título não contém o nome inteiro);
 * "Ana Souza Silva" no título esconde "Ana Souza".
 */
export function identidadeDoCard(
  titulo: string,
  empresa?: string | null,
  contato?: string | null,
): IdentidadeDoCard | null {
  const t = normalizar(titulo);
  const e = normalizar(empresa ?? "");
  const c = normalizar(contato ?? "");

  const empresaVisivel = e !== "" && !tituloJaDiz(t, e);
  const contatoVisivel = c !== "" && !tituloJaDiz(t, c) && c !== e;

  if (!empresaVisivel && !contatoVisivel) return null;
  return {
    empresa: empresaVisivel ? (empresa ?? "").trim() : null,
    contato: contatoVisivel ? (contato ?? "").trim() : null,
  };
}

/** "ACME · Ana Souza" — para o tooltip, o aria-label e o modo compacto. */
export function textoDaIdentidade(identidade: IdentidadeDoCard | null | undefined): string {
  if (!identidade) return "";
  return [identidade.empresa, identidade.contato].filter((p): p is string => !!p).join(" · ");
}
