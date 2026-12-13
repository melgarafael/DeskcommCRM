/**
 * A PROMESSA DE PASSAGEM RETIDA (#5525).
 *
 * ## O que este módulo guarda, e por quê
 *
 * Com os casos desligados, o `casePromiseGate` (`before-send.ts`) veta a fala do
 * modelo que anuncia a passagem para humano sem `request_human_handoff` no turno
 * — e devolve o motivo ao modelo para ele chamar a tool. Mas a frase não é lixo:
 * ela é o aviso que o cliente devia ler, e a ordem que o produto prescreve é
 * avisar ANTES e só então passar (`request_human_handoff` grava `force_human`, e
 * o `stopGate` cala todo envio depois dela). Então o corpo vetado fica AQUI e sai
 * na hora da passagem, pela cadeia do aviso de escalação, antes do `force_human`.
 *
 * ## As duas metades que este arquivo torna testáveis
 *
 * O `execute` de `request_human_handoff` mora dentro de `runAgentTurn` — a função
 * monolítica sem seam de teste (o mesmo motivo que `parada-apos-envio.ts` saiu de
 * lá). A retenção em si é pequena e exata, então ela mora aqui:
 *
 *   1. `reterPromessaDePassagem` — só o veto DA PASSAGEM guarda corpo; veto de
 *      outra família não toca no que já estava retido;
 *   2. `decidirAvisoAntesDaPassagem` — a decisão de o que sai antes da passagem
 *      (texto retido × piso determinístico × nada), de consumo ÚNICO.
 *
 * ## O que NÃO existe aqui, de propósito
 *
 * Não há `flush`, timer, callback de envio nem gancho de fim de turno. A única
 * leitura do corpo retido é a decisão acima, chamada DENTRO do `execute` da tool
 * — se o modelo nunca chamar a tool, o corpo morre com o closure do turno e o
 * cliente não ouve promessa que ninguém cumpriu. Um "despejo" automático aqui
 * seria um segundo caminho de envio para o mesmo texto, e é exatamente o que
 * faria a promessa sair sozinha outra vez.
 */

/** O `code` do veto do `casePromiseGate` que produz a retenção (#5525). */
export const CODIGO_DA_PROMESSA_RETIDA = 'handoff_promise_without_handoff';

/** Um corpo, no máximo — a promessa pendente do turno. */
export type AvisoDePassagemPendente = { corpo: string | null };

export function criarAvisoDePassagemPendente(): AvisoDePassagemPendente {
  return { corpo: null };
}

/**
 * Retém o corpo vetado quando o veto é o da passagem.
 *
 * Devolve `true` quando reteve — o chamador usa isso para registrar no log do
 * turno. Veto de outra família (`followup_promise_without_followup`, `spinning`…)
 * devolve `false` e NÃO apaga o que já estava retido: um veto posterior qualquer
 * não pode custar a fala que o modelo já tinha escrito.
 */
export function reterPromessaDePassagem(
  pendente: AvisoDePassagemPendente,
  codigo: string | undefined,
  corpo: string,
): boolean {
  if (codigo !== CODIGO_DA_PROMESSA_RETIDA) return false;
  if (corpo.trim() === '') return false;
  pendente.corpo = corpo;
  return true;
}

/** O que pode sair antes de a passagem gravar `force_human`. */
export type AvisoAntesDaPassagem = {
  /** A fala do modelo que o gate barrou neste turno — sai PRIMEIRO, se existir. */
  corpoRetido: string | null;
  /** O piso determinístico (frase do sistema) só entra quando o modelo não falou. */
  piso: boolean;
  /**
   * `true` quando `corpoRetido` é a frase do TENANT (não a fala do modelo): ela é texto
   * do produto e passa só pelo teto de respostas, não pelas travas de conteúdo do modelo.
   * Ausente nos demais casos.
   */
  daFraseConfigurada?: true;
};

/**
 * Decide o aviso que antecede a passagem, consumindo o corpo retido (uma vez só:
 * uma segunda passagem no mesmo turno não repete a fala do modelo).
 *
 * A ordem é a do comportamento medido: o texto do modelo vence o piso genérico
 * mesmo quando ele já falou no turno — ele é a fala que o modelo escreveu PARA
 * esta passagem e que o gate barrou. Sem texto retido, o piso só entra quando o
 * modelo não disse nada (`jaFalouNoTurno === false`), como era antes do #5525.
 *
 * FRASE CONFIGURADA (`ai_agents.config.aviso_de_handoff` e chaves irmãs, lidas por
 * `lerFraseDoAvisoConfigurada`): quando o tenant escreveu a frase do aviso, é ELA que
 * o cliente lê no lugar da fala retida do modelo — o texto do modelo é descartado
 * (consumido, nunca enviado). A frase ocupa o MESMO lugar do corpo retido, então sai
 * pela mesma via e com o teto de respostas dele (#5530); as travas de CONTEÚDO do
 * modelo não se aplicam a ela (`daFraseConfigurada`). O piso de reserva continua o
 * mesmo: se a frase for barrada e o modelo não tinha falado, o piso sai.
 * Sem isso, a fala do modelo ("vou chamar alguém da equipe…", induzida pela própria
 * descrição da ferramenta) vencia a frase que o tenant escolheu de propósito.
 * Sem frase configurada (`null`/ausente), nada muda.
 */
export function decidirAvisoAntesDaPassagem(
  pendente: AvisoDePassagemPendente,
  jaFalouNoTurno: boolean,
  fraseConfigurada: string | null = null,
): AvisoAntesDaPassagem {
  const corpoRetido = pendente.corpo;
  pendente.corpo = null;
  if (corpoRetido !== null && fraseConfigurada !== null) {
    return { corpoRetido: fraseConfigurada, piso: !jaFalouNoTurno, daFraseConfigurada: true };
  }
  return { corpoRetido, piso: !jaFalouNoTurno };
}
