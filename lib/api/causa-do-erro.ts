/**
 * A causa de um 5xx, como ela vai para a linha de log do `fail()` (#6861).
 *
 * Sem isto, o 500 de uma rota que não grava log próprio saía só como
 * `api: resposta de erro sem log da rota`, e o erro do banco que o explicava se
 * perdia. O caso da issue: o app subiu numa versão cuja migration não tinha sido
 * aplicada, a Central pedia a coluna `negocios`, que ainda não existia, e o log
 * não dizia isso.
 *
 * Duas fontes, nesta ordem:
 *  - a `causa` que a rota entrega em `fail(..., { causa })`: vai só para o log,
 *    nunca para a resposta;
 *  - sem ela, a própria mensagem da resposta, mas só quando é erro de esquema.
 *    Muitas rotas repassam o `error.message` do banco, e então ele já diz a causa.
 *    Fora desse caso a mensagem é texto para a tela, e não acrescenta nada ao log.
 *
 * Só o texto e o código do erro entram, nunca `details` nem `hint`, que podem
 * trazer valores das linhas. O texto também pode trazer o valor recebido
 * (`invalid input syntax for type uuid: "…"`, 22P02), e uma causa em texto vai
 * inteira: passe a causa de consultas cujas entradas já foram validadas.
 */

/** Coluna, tabela ou função que o app pede e o banco não tem. */
const CODIGOS_DE_ESQUEMA = new Set(["42703", "42P01", "42883", "PGRST202", "PGRST204", "PGRST205"]);

/** Os mesmos casos pelo texto, para quando só a mensagem chega: Postgres e PostgREST. */
const TEXTOS_DE_ESQUEMA = [
  /\b(column|relation|function) .+ does not exist\b/i,
  /\bcould not find the .+ in the schema cache\b/i,
];

/**
 * "Provavelmente": tabela ausente também pode ser um módulo opcional que não foi
 * instalado (as rotas de honorários tratam assim), e a dica não pode mandar a
 * pessoa só para o baseline.
 */
export const DICA_DE_ESQUEMA =
  "o banco provavelmente está atrás da versão do app (re-aplique o supabase/baseline.sql, como o update.sh faz) ou o módulo não está instalado";

/** Teto da causa na linha de log: o bastante para o erro do Postgres inteiro. */
const TETO_DA_CAUSA = 500;

export interface CausaNoLog {
  causa: string;
  causa_codigo?: string;
  dica?: string;
}

/** Texto e código de um erro, venha ele como objeto (`PostgrestError`, `Error`) ou já como texto. */
function lerCausa(erro: unknown): { texto: string; codigo?: string } | null {
  if (typeof erro === "string") return erro.trim() ? { texto: erro } : null;
  if (erro && typeof erro === "object") {
    const { message, code } = erro as { message?: unknown; code?: unknown };
    if (typeof message === "string" && message.trim()) {
      return typeof code === "string" && code ? { texto: message, codigo: code } : { texto: message };
    }
  }
  return null;
}

export function ehErroDeEsquema(texto: string, codigo?: string): boolean {
  if (codigo && CODIGOS_DE_ESQUEMA.has(codigo)) return true;
  return TEXTOS_DE_ESQUEMA.some((padrao) => padrao.test(texto));
}

/** O que a linha de log do `fail()` acrescenta; `null` quando não há causa a dizer. */
export function causaParaOLog(causa: unknown, mensagem: string): CausaNoLog | null {
  const lida = lerCausa(causa) ?? (ehErroDeEsquema(mensagem) ? { texto: mensagem } : null);
  if (!lida) return null;
  return {
    causa: lida.texto.slice(0, TETO_DA_CAUSA),
    ...(lida.codigo ? { causa_codigo: lida.codigo } : {}),
    ...(ehErroDeEsquema(lida.texto, lida.codigo) ? { dica: DICA_DE_ESQUEMA } : {}),
  };
}
