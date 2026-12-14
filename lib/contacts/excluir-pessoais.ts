/**
 * A RÉGUA ÚNICA DE "ESCONDER O PESSOAL SEM SUMIR COM O SEM-CONTATO" (spec 21).
 *
 * ─── Por que este arquivo existe ────────────────────────────────────────────
 *
 * A spec 21 manda esconder da operação o que é de alguém (contato marcado como
 * pessoal). Quem monta a consulta traduz isso para um filtro do PostgREST — e a
 * tradução ingênua, `contact_id not in (<pessoais>)`, está ERRADA para toda
 * linha cujo `contact_id` é NULO:
 *
 *     NULL NOT IN (...)  →  NULL   (e a cláusula WHERE só deixa passar TRUE)
 *
 * Ou seja: a partir do primeiro contato pessoal, `voice_calls` de número que
 * ainda não virou contato e `crm_leads` sem contato somem junto — o oposto do
 * que a operação pediu. Medido contra PostgREST real (#6013): org com 1 pessoal
 * e 3 chamadas devolvia 1 linha em vez de 2.
 *
 * A forma correta é um `OR` explícito que preserve o nulo:
 *
 *     contact_id.is.null, contact_id.not.in.(<pessoais>)
 *
 * ─── Por que uma função, e não o filtro copiado ─────────────────────────────
 *
 * A regra já esteve escrita à mão em três lugares (histórico de chamadas,
 * histórico de voz e a lista/contagem de negócios) e nasceu com o mesmo defeito
 * nos três. Uma segunda cópia divergiria na primeira mudança — e a que ficasse
 * para trás seria justamente a que mostra menos do que existe (chamada que
 * sumiu do histórico) ou mais (contato pessoal na lista).
 *
 * O filtro viaja como EXPRESSÃO do PostgREST (`.or(...)`) e não como `query.not`
 * porque só o `OR` sabe dizer "nulo OU fora da lista". `pessoais` vazio é
 * no-op: sem ninguém marcado não há o que esconder, e um filtro com lista vazia
 * é SQL inválido (`in ()`) que faria a tela responder 500.
 *
 * ─── O que NÃO mora aqui ────────────────────────────────────────────────────
 *
 * Quem são os pessoais. Isso é `idsDeContatosPessoais` (em
 * `app/api/v1/conversations/_handler.ts`, com o teto de URL), e cada chamador
 * continua obrigado a passar os ids ESCOPADOS pela organização — a função é
 * cega para tenant de propósito, porque no ramo do token o cliente é service
 * role e a RLS não protege mais.
 */

/**
 * O mínimo que a função precisa de uma consulta do `supabase-js`: o `or`, que
 * devolve a MESMA consulta (imutável na prática — o retorno é o que se usa).
 *
 * Estrutural, não nominal: serve tanto ao `PostgrestFilterBuilder` da lista
 * quanto ao da contagem (`count: "exact", head: true`), sem importar o tipo
 * interno do `supabase-js` (que muda entre versões menores).
 */
export interface ConsultaQueAceitaOu<T> {
  or(filtro: string): T;
}

/**
 * Aplica a exclusão de pessoais preservando as linhas SEM contato.
 *
 * Devolve a consulta recebida quando não há pessoais — quem chama não precisa
 * (e não deve) repetir esse `if`, que é justamente onde a regra se perde.
 */
export function excluirContatosPessoais<T extends ConsultaQueAceitaOu<T>>(
  consulta: T,
  pessoais: readonly string[],
): T {
  if (pessoais.length === 0) return consulta;
  return consulta.or(`contact_id.is.null,contact_id.not.in.(${pessoais.join(",")})`);
}
