/**
 * O que identifica um token temporário do agente em `api_tokens` (#7415).
 *
 * É o PREFIXO, nunca o nome nem os escopos: esses dois vêm do corpo do
 * `POST /api/v1/settings/api-tokens`, então uma pessoa pode criar um token
 * chamado `agent-run:x`. O prefixo é sempre gerado pelo servidor, e nenhum outro
 * emissor usa `dsk_run_`: o de pessoa é `dsk_` + 8 hexadecimais, e o da execução
 * de trabalhador é `dsk_tarefa_` + 16.
 */
export const PREFIXO_DO_TOKEN_TEMPORARIO = "dsk_run_";

/** O mesmo prefixo como padrão de LIKE. O `_` sem escape casaria qualquer caractere. */
export const PADRAO_DO_TOKEN_TEMPORARIO = `${PREFIXO_DO_TOKEN_TEMPORARIO.replaceAll("_", "\\_")}%`;
