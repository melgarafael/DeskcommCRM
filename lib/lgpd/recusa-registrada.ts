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
 * REGRAVAR O CONSENTIMENTO NÃO REMOVE A RECUSA DO ATENDIMENTO AUTOMATIZADO, E A RECUSA NOVA LEVA A HORA DO SERVIDOR.
 *
 * Quem regrava `contacts.consent` — o envio seguinte de um formulário, que só afirma `marketing`, e a edição do
 * contato — devolve por aqui o objeto que vai gravar:
 *
 * - havendo recusa no consentimento ANTERIOR e nenhuma recusa NOVA no que veio, `automated_service` sai como estava;
 * - a recusa NOVA (o que veio é recusa e difere do registro anterior) é gravada com `declined_at` = agora, a hora do
 *   SERVIDOR, nunca a de quem mandou, e com `declined_phone` = o telefone da ficha nesse momento: são esses dois que
 *   o reaceite do titular pelo formulário (`fn_reconsentir_atendimento_automatizado`) confere. Uma recusa nova com a
 *   data velha perderia para um aceite assinado antes dela; sem o telefone, o formulário não a desfaz;
 * - com as duas, a anterior sem hora utilizável vence sempre (falha fechada: o formulário não desfaz recusa sem hora);
 *   com hora, a recusa nova avança `declined_at` e mantém o `declined_phone` da ANTERIOR — o telefone é o da primeira
 *   recusa e não muda depois, nem quando era nulo ou ausente. Recusar de novo depois de trocar o telefone não pode
 *   abrir o reaceite para o número novo.
 *
 * A régua da recusa é a MESMA da devolução ao agente (`recusouAtendimentoAutomatizado`, a dura).
 *
 * Sem recusa no anterior nem no que veio, devolve `novo` intocado: é o contato de toda instalação que nunca fez a
 * pergunta.
 */
const HORA_UTILIZAVEL = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/;

function horaDaRecusa(finalidade: unknown): number | null {
  if (!finalidade || typeof finalidade !== "object") return null;
  const d = (finalidade as Record<string, unknown>).declined_at;
  if (typeof d !== "string" || !HORA_UTILIZAVEL.test(d)) return null;
  const t = Date.parse(d);
  return Number.isFinite(t) ? t : null;
}

export function preservarRecusaDoAtendimentoAutomatizado<T extends Record<string, unknown>>(
  anterior: unknown,
  novo: T,
  telefoneDaFicha: string | null = null,
  agora: Date = new Date(),
): T {
  const recusaAnterior = recusouAtendimentoAutomatizado(anterior)
    ? (anterior as Record<string, unknown>).automated_service
    : undefined;
  const veio = novo.automated_service;
  if (!recusouAtendimentoAutomatizado(novo) || JSON.stringify(veio) === JSON.stringify(recusaAnterior)) {
    return recusaAnterior === undefined ? novo : { ...novo, automated_service: recusaAnterior };
  }
  // O que veio é uma recusa NOVA. `declined_phone` mandado por quem chama nunca vale.
  const veioSemTelefone: Record<string, unknown> =
    veio && typeof veio === "object" && !Array.isArray(veio) ? { ...(veio as Record<string, unknown>) } : { granted: false };
  delete veioSemTelefone.declined_phone;
  if (recusaAnterior === undefined) {
    return {
      ...novo,
      automated_service: { ...veioSemTelefone, declined_at: agora.toISOString(), declined_phone: telefoneDaFicha },
    };
  }
  const horaAnterior = horaDaRecusa(recusaAnterior);
  if (horaAnterior === null || horaAnterior > agora.getTime()) return { ...novo, automated_service: recusaAnterior };
  const anterior_ = recusaAnterior as Record<string, unknown>;
  return {
    ...novo,
    automated_service: {
      ...veioSemTelefone,
      declined_at: agora.toISOString(),
      ...("declined_phone" in anterior_ ? { declined_phone: anterior_.declined_phone } : {}),
    },
  };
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
