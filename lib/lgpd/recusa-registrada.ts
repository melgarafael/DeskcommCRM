/**
 * A RECUSA REGISTRADA de uma finalidade de `contacts.consent`, nos DOIS formatos que o banco tem.
 *
 * `contacts.consent` é um mapa de finalidades (`marketing`, `transactional`, `profiling`; regra L-05), e cada finalidade
 * chega por dois escritores com grafias diferentes:
 *
 * - a CAPTAÇÃO (o webhook do Respondi e `fn_consentimento_fundido`) grava a recusa como `declined_at`, com a hora;
 * - a FICHA do contato (o PATCH, e a fila de confirmação de dado que passa por ele) grava `{ granted: false }`, o formato que
 *   o export de LGPD lê.
 *
 * As guardas de envio liam só `declined_at`: uma revogação feita pela ficha não bloqueava nada — a automação, o e-mail, a
 * campanha e a prospecção seguiam mandando para quem a empresa registrou que disse não. Esta função é a régua única, e as
 * quatro a chamam; uma guarda nova que leia `declined_at` direto repete o defeito (« conserto por instância », o mesmo
 * aviso do cabeçalho de `lib/automation/guarda-do-contato.ts`).
 *
 * O que NÃO é recusa, de propósito: a ausência (o DEFAULT da coluna, « ninguém perguntou ») e `granted: null`. Bloquear por
 * ausência pararia toda automação de lead que nunca passou por um formulário com a pergunta.
 */
export type FinalidadeDaRecusa = "marketing" | "transactional" | "profiling";

/**
 * O motivo com que a devolução ao agente recusa quando o titular recusou o atendimento automatizado
 * (`consent.automated_service`). Constante, e não texto solto: quem devolve (`lib/escalacao/retomada.ts`), quem trata a
 * recusa (rota, cron) e a tela que a explica comparam contra o MESMO valor.
 */
export const RECUSA_DO_ATENDIMENTO_AUTOMATIZADO = "titular_recusou_atendimento_automatizado" as const;

export function recusaRegistrada(consent: unknown, finalidade: FinalidadeDaRecusa = "marketing"): boolean {
  if (!consent || typeof consent !== "object") return false;
  const f = (consent as Record<string, unknown>)[finalidade];
  if (!f || typeof f !== "object") return false;
  const r = f as Record<string, unknown>;
  return !!r.declined_at || r.granted === false;
}

/**
 * O titular recusou o atendimento automatizado (`consent.automated_service`)?
 *
 * Régua PRÓPRIA, e mais dura que `recusaRegistrada`, de propósito: aqui a pergunta é se o agente pode voltar a atender, e
 * na dúvida a resposta é não. Com o campo presente, só a concessão explícita e bem formada (`{ granted: true }`, sem
 * `declined_at`) libera; qualquer outra forma (booleano solto, `granted` em texto, objeto vazio) conta como recusa.
 *
 * Campo ausente ou nulo não é recusa: é « ninguém perguntou », o estado de toda instalação que não usa a pergunta.
 */
export function recusouAtendimentoAutomatizado(consent: unknown): boolean {
  if (!consent || typeof consent !== "object") return false;
  const f = (consent as Record<string, unknown>).automated_service;
  if (f === undefined || f === null) return false;
  if (typeof f !== "object" || Array.isArray(f)) return true;
  const r = f as Record<string, unknown>;
  return !!r.declined_at || r.granted !== true;
}

/**
 * REGRAVAR O CONSENTIMENTO NÃO REMOVE A RECUSA DO ATENDIMENTO AUTOMATIZADO.
 *
 * Quem regrava `contacts.consent` por outro motivo — o envio seguinte de um formulário, que só afirma `marketing`, e a
 * edição do contato — devolve por aqui o objeto que vai gravar: havendo recusa no consentimento ANTERIOR, a finalidade
 * `automated_service` sai como estava, e as demais saem como o chamador mandou.
 *
 * A régua é a MESMA da devolução ao agente (`recusouAtendimentoAutomatizado`, a dura): o que lá conta como recusa é o
 * que aqui permanece, formato inesperado incluído.
 *
 * Sem a finalidade no anterior, ou com a concessão explícita, devolve `novo` intocado: é o contato de toda instalação
 * que nunca fez a pergunta.
 */
export function preservarRecusaDoAtendimentoAutomatizado<T extends Record<string, unknown>>(
  anterior: unknown,
  novo: T,
): T {
  if (!recusouAtendimentoAutomatizado(anterior)) return novo;
  return { ...novo, automated_service: (anterior as Record<string, unknown>).automated_service };
}

/**
 * O EFEITO DA RECUSA DO ATENDIMENTO AUTOMATIZADO É O MESMO POR ONDE ELA FOR REGISTRADA.
 *
 * O formulário de captação (`fn_authorize_ai_form_capture`) registra a recusa e, no mesmo ato, liga a trava de
 * atendimento humano e retira a autorização de IA do contato. Quem grava `contacts.consent` por outro caminho — a edição
 * do contato — soma ao que vai gravar o que esta função devolve: os mesmos três campos quando o consentimento a gravar
 * tem a recusa (a régua é `recusouAtendimentoAutomatizado`), e nada quando não tem.
 */
export function efeitoDaRecusaDoAtendimentoAutomatizado(
  consent: unknown,
): { force_human: true; ai_authorized_at: null; ai_authorized_reason: null } | Record<string, never> {
  if (!recusouAtendimentoAutomatizado(consent)) return {};
  return { force_human: true, ai_authorized_at: null, ai_authorized_reason: null };
}
