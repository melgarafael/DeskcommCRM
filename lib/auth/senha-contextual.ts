import { marcaDaSaida } from "@/lib/branding/saida";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO, normalizarIdioma, type Idioma } from "@/lib/i18n/idiomas";

/**
 * Mensagem exibida quando a senha escolhida contém o nome da marca resolvida
 * (da instalação ou da organização) ou a parte local do e-mail da conta (#6142).
 *
 * A chave em português é traduzida via `traduzir()` no servidor (e também no
 * cliente, quando reexibida pela tela), seguindo o contrato de `lib/i18n/dicionario.ts`.
 */
export const MENSAGEM_DA_SENHA_CONTEXTUAL =
  "A senha não pode conter o nome da marca ou o seu e-mail";

/** Comprimento mínimo da parte local do e-mail para recusar na senha (#6142). */
const MINIMO_PARTE_LOCAL_EMAIL = 4;

/** Comprimento mínimo do nome da marca para evitar falsos positivos em nomes de 1–2 caracteres. */
const MINIMO_NOME_MARCA = 3;

function normalizar(valor: string): string {
  return valor.trim().toLowerCase();
}

function extrairParteLocalDoEmail(email: string | null | undefined): string {
  if (!email) return "";
  const limpo = normalizar(email);
  const arroba = limpo.indexOf("@");
  if (arroba <= 0) return "";
  return limpo.slice(0, arroba);
}

/**
 * Regra pura de contexto pessoal/marca da senha escolhida (#6142).
 *
 * Recusa a senha quando, após normalização (minúsculas e sem espaços nas pontas),
 * ela contém:
 * - o nome da marca resolvida (da instalação ou da organização, com qualquer prefixo/sufixo;
 *   também compara sem espaços quando a marca tem múltiplas palavras), ou
 * - a parte local do e-mail da pessoa (antes do `@`), quando ela tem 4 caracteres ou mais.
 *
 * Mantida fora do schema Zod compartilhado porque a marca da instalação/organização
 * vem do banco em runtime (`marcaDaSaida`) e não existe de forma estática no bundle do cliente.
 */
export function senhaContemContextoPessoal(
  senha: string,
  contexto: { marca?: string | null; email?: string | null },
): boolean {
  const normalizada = normalizar(senha);
  if (!normalizada) return false;

  const marca = contexto.marca ? normalizar(contexto.marca) : "";
  if (marca.length >= MINIMO_NOME_MARCA) {
    if (normalizada.includes(marca)) return true;
    const marcaCompacta = marca.replace(/\s+/g, "");
    if (
      marcaCompacta !== marca &&
      marcaCompacta.length >= MINIMO_NOME_MARCA &&
      normalizada.replace(/\s+/g, "").includes(marcaCompacta)
    ) {
      return true;
    }
  }

  const parteLocal = extrairParteLocalDoEmail(contexto.email);
  if (parteLocal.length >= MINIMO_PARTE_LOCAL_EMAIL && normalizada.includes(parteLocal)) {
    return true;
  }

  return false;
}

/**
 * Valida a senha escolhida contra a marca resolvida (`marcaDaSaida`) e o e-mail
 * da conta. Devolve a mensagem já traduzida via `traduzir()` quando recusada,
 * ou `null` quando aprovada.
 *
 * `marcaDaSaida` nunca lança (degrada para o padrão da instalação em falha de banco).
 */
export async function validarSenhaComContexto(params: {
  senha: string;
  email?: string | null;
  organizationId?: string | null;
  idioma?: Idioma | string | null;
}): Promise<string | null> {
  const marca = await marcaDaSaida(params.organizationId ?? null);
  if (!senhaContemContextoPessoal(params.senha, { marca: marca.nome, email: params.email })) {
    return null;
  }
  const idioma = params.idioma ? normalizarIdioma(params.idioma) : IDIOMA_PADRAO;
  return traduzir(MENSAGEM_DA_SENHA_CONTEXTUAL, idioma);
}
