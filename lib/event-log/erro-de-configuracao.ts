/**
 * FALTA DE CREDENCIAL NÃO MELHORA COM ESPERA (#5862).
 *
 * ─── O defeito medido ────────────────────────────────────────────────────────
 *
 * Numa organização nova, `settings.llm` nasceu apontando para `anthropic` /
 * `claude-sonnet-5` e a única credencial ativa era uma `custom`. Toda foto
 * levava ~2min20s para receber resposta (texto e áudio: 20s) e a Central ficava
 * vazia. O caminho: o worker de mídia chamava `resolveOrgLlmConfig`, que lança
 * `LlmNotConfiguredError`; para imagem o erro subia, o handler devolvia
 * `error` e o dreno reagendava em 2^n minutos (`drain.ts`, `backoffAt`). Só na
 * QUINTA tentativa o worker gravava `failed` e avisava — e, nesse meio-tempo,
 * `media_derived_status` ficava nulo, que a régua do turno conta como pendente
 * (`lib/agent-engine/edge/crm/midia-derivavel.ts`), segurando a resposta até o
 * teto de espera.
 *
 * ─── A regra, e onde ela mora ────────────────────────────────────────────────
 *
 * Credencial ausente é erro PERMANENTE: tentar de novo não muda o desfecho, só
 * adia o aviso que libera o turno. Erro de rede/5xx continua retentável com a
 * escada de 2^n de hoje. Quem decide isso é ESTE predicado — um só, usado pelo
 * worker (que encerra a derivação na primeira tentativa) e pela ponte do
 * dispatcher, que leva o veredito ao dreno no `HandlerResult.permanent`.
 *
 * ─── Por que `name` e não `instanceof` ───────────────────────────────────────
 *
 * `LlmNotConfiguredError` mora em `lib/agent-engine/edge/llm/credentials.ts`,
 * que arrasta `pg`, `zod`, o cofre AES e o client do Supabase. O dreno é
 * importado pelo cron de `event_log`; um `import` só para ler o `name` de uma
 * exceção é carga que não paga por si — e `instanceof` já mente quando dois
 * carregamentos do módulo convivem no mesmo processo (worker tsx × app Next).
 * O nome da classe é `override readonly name = 'llm_not_configured'`, ou seja,
 * é contrato: `tests/unit/erro-de-configuracao.test.ts` monta a INSTÂNCIA real
 * e exige que este predicado a reconheça, então renomear a classe sem atualizar
 * aqui derruba a suíte.
 *
 * ─── O que NÃO entra aqui (e por quê) ────────────────────────────────────────
 *
 * Os irmãos de configuração — `LlmModelNotEnabledError`,
 * `LlmProviderUnknownError`, `LlmEnderecoExigeChaveDaEmpresaError` — ficam de
 * fora DE PROPÓSITO. `run-model-call.ts` documenta a decisão do dono do
 * produto para eles: a fila tenta de novo com espera crescente porque quem
 * corrige a configuração nesse intervalo tem a conversa respondida. O caso do
 * #5862 é diferente — não existe turno esperando a correção, e cada tentativa
 * custa minutos de resposta atrasada em TODA foto da organização.
 */

/** O `name` que `LlmNotConfiguredError` carrega (`credentials.ts`). */
const NOME_DA_CREDENCIAL_AUSENTE = "llm_not_configured";

/**
 * O recibo estável que o handler devolve quando encerra por falta de
 * configuração — o `detail` do `skipped`, que o dreno grava em `last_error` e
 * o resumo expõe (`pulados`). Não é frase para a Central: é código de leitura.
 */
export const DETALHE_CREDENCIAL_AUSENTE = "credencial_ausente";

/**
 * A configuração que falta é o desfecho, não a causa de uma nova tentativa?
 *
 * Puro e sem I/O: recebe o que foi lançado e responde. Nunca lança — o dreno e
 * o worker chamam isto DENTRO de um `catch`, e um predicado que estoura ali
 * apagaria o erro original.
 */
export function erroDeConfiguracao(erro: unknown): boolean {
  if (typeof erro !== "object" || erro === null) return false;
  return (erro as { name?: unknown }).name === NOME_DA_CREDENCIAL_AUSENTE;
}
