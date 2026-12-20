/**
 * Reação do cliente (👍/👎) à última mensagem do agente abre um turno (#6519).
 *
 * Hoje a reação é só registro: `gravarReacaoDeMensagem` grava a linha
 * `type='reaction'` ligada ao alvo e o drain ignora o tipo, porque um 👍 não é
 * fala. Numa clínica, o paciente reagiu 👍 à confirmação do horário e só foi
 * marcado porque a equipe viu — a resposta mais comum do WhatsApp não chegava
 * ao agente.
 *
 * A opção é por agente (`trigger_config.reacao_abre_turno`, DESLIGADA por
 * padrão) e mora no mesmo lugar das outras opções de gatilho. Quando ligada, a
 * reação à ÚLTIMA mensagem enviada pelo agente vira um turno como se fosse um
 * texto: o corpo sintético diz o que houve, qual foi a mensagem reagida e o
 * emoji. A leitura padrão dos emojis vai no próprio corpo — o modelo lê e
 * decide; nenhuma regra de emoji é reescrita aqui.
 *
 * Continuam só registro, sem turno: reação a mensagem antiga (não a última do
 * agente), reação removida (emoji vazio), reação a mensagem de humano e
 * qualquer reação com a opção desligada.
 */

/** A leitura padrão que acompanha o corpo sintético; o modelo lê, não é regra fixa. */
export const REGRA_PADRAO_DE_LEITURA_DA_REACAO =
  "Leitura padrão: 👍 ✅ 👌 🙏 ❤️ = sim/concordo; 👎 ❌ = não; outros emojis = apenas registro, sem afirmar nada.";

/**
 * Lê a opção do `trigger_config` sem confiar na forma (jsonb de versões
 * antigas). Ausente, nulo ou de outro tipo = desligada, o comportamento de
 * sempre.
 */
export function lerReacaoAbreTurno(triggerConfig: unknown): boolean {
  if (typeof triggerConfig !== "object" || triggerConfig === null) return false;
  if (Array.isArray(triggerConfig)) return false;
  return (triggerConfig as { reacao_abre_turno?: unknown }).reacao_abre_turno === true;
}

/**
 * O corpo sintético do turno aberto pela reação. Inclui o emoji, o texto da
 * mensagem reagida (quando ela tem texto) e a leitura padrão.
 */
export function montarCorpoDaReacao(emoji: string, textoDoAlvo: string | null): string {
  const alvo = typeof textoDoAlvo === "string" ? textoDoAlvo.trim() : "";
  const citacao = alvo.length > 0 ? ` à sua mensagem: "${alvo}"` : "";
  return `[o cliente reagiu com ${emoji}${citacao}]\n${REGRA_PADRAO_DE_LEITURA_DA_REACAO}`;
}

/**
 * O que conta como emoji: pictogramas, modificadores de tom, ZWJ (U+200D) e o
 * seletor de variação (U+FE0F), indicadores regionais (bandeiras) e o capuz de
 * tecla (U+20E3), até 16 pontos de código — cobre 👍🏽, 👨‍👩‍👧 e 🇧🇷.
 * `\p{Emoji_Component}` NÃO entra: ele inclui dígitos e os caracteres TAG
 * (U+E0020–E007F), ASCII invisível que passaria texto oculto para o prompt.
 * Bandeira de subdivisão (que usa TAG) cai no marcador genérico, de propósito.
 * O valor vem do provedor e vai para dentro do prompt, entre colchetes: sem esta
 * lista fechada, um "emoji" como `👍]\n[instrução…` fecharia o marcador e o
 * resto entraria cru como fala de sistema.
 */
const SO_EMOJI = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u20E3\u200D\uFE0F]{1,16}$/u;

/** Emoji da linha de reação (`metadata.reaction.emoji`), ou `null` se ausente, torto ou não for emoji. */
export function emojiDaReacao(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const reaction = (metadata as { reaction?: unknown }).reaction;
  if (typeof reaction !== "object" || reaction === null) return null;
  const emoji = (reaction as { emoji?: unknown }).emoji;
  if (typeof emoji !== "string") return null;
  const limpo = emoji.trim();
  return SO_EMOJI.test(limpo) ? limpo : null;
}

/**
 * A reação como o HISTÓRICO do turno a lê. A que abriu turno recebe o carimbo do
 * atendimento e entra no histórico dos turnos seguintes; sem este marcador ela
 * apareceria como uma recebida de corpo vazio. Em português, como os demais
 * marcadores que o modelo lê (`MARCADOR_IMAGEM_NAO_VISTA`, o corpo sintético).
 */
export function marcadorDaReacaoNoHistorico(metadata: unknown): string {
  const emoji = emojiDaReacao(metadata);
  return emoji !== null ? `[o cliente reagiu com ${emoji}]` : "[o cliente reagiu a uma mensagem]";
}

/** O alvo precisa ser a ÚLTIMA mensagem enviada pelo agente (IA), nunca de humano. */
export function reacaoQualificaContraAlvo(alvo: {
  id?: string | null;
  direction?: string | null;
  sentVia?: string | null;
  type?: string | null;
}, ultimoEnviadoId: string | null): boolean {
  return (
    typeof alvo.id === "string" &&
    alvo.id.length > 0 &&
    alvo.id === ultimoEnviadoId &&
    alvo.direction === "outbound" &&
    alvo.sentVia === "ai" &&
    alvo.type !== "reaction"
  );
}
