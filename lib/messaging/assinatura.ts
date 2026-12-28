/**
 * Assinatura do emissor nas mensagens enviadas ao cliente (issue #2066).
 *
 * Quando uma mensagem é enviada ao WhatsApp, quem fala aparece em negrito na
 * linha de cima (`*Nome*\n`), com o texto logo abaixo — para o cliente saber
 * com quem está falando quando a conversa passa de um atendente para outro ou
 * para a IA.
 *
 * ## Config é OPT-IN, e só o `true` LIGA
 *
 * Moram em `organizations.settings.assinatura_mensagens`:
 *
 * ```json
 * {
 *   "assinatura_mensagens": {
 *     "humanos": true,
 *     "ia": true,
 *     "nome_ia": "Assistente Virtual",
 *     "por_agente": false
 *   }
 * }
 * ```
 *
 * Seguindo a régua da casa (ver `colegasPodemMexerNaAgendaLigado` em
 * `lib/schemas/settings.ts`), **só o booleano `true` liga**: ausente, `false`,
 * a string `"true"` ou qualquer lixo é desligado — e, sendo o default `{}`
 * (tudo desligado), toda organização que já existia antes ganha o recurso sem
 * comportamento novo até um admin ligar. É decisão deliberada: uma assinatura
 * automática que o operador não pediu seria a mesma classe de surpresa que
 * quem liga a feature não controla.
 *
 * `por_agente` (#3310) segue a mesma régua: desligado, a IA assina com
 * `nome_ia`, como sempre; ligado, assina com o nome de cada agente que enviou
 * (`nome_ia` vira a reserva). Decisão do dono (doc 191, opção B): o nome que o
 * operador escolheu não muda sozinho numa atualização.
 *
 * ## O que este módulo NÃO decide
 *
 * Este módulo é puro (não toca banco nem rede): a decisão de LER o settings,
 * resolver o nome do atendente (`nomesDosAtendentes`) e aplicar a assinatura
 * SÓ ao texto que vai ao canal (nunca ao `messages.body` gravado) é do
 * chamador — `app/api/v1/messages/_handler.ts`.
 */
import { z } from "zod";

import { ehCodigoPix } from "./codigo-pix";

export interface ConfigAssinatura {
  /** Assina as mensagens de atendentes humanos quando `true`. */
  humanos: boolean;
  /** Assina as mensagens da IA quando `true`. */
  ia: boolean;
  /** O nome configurável da IA (ex.: "Assistente Virtual" ou o nome do agente). */
  nomeIa: string;
  /** A IA assina com o nome de cada agente que enviou quando `true` (#3310). */
  porAgente: boolean;
}

const assinaturaSchema = z
  .object({
    humanos: z.boolean().catch(false),
    ia: z.boolean().catch(false),
    nome_ia: z.string().trim().min(1).max(120).catch("Assistente Virtual"),
    por_agente: z.boolean().catch(false),
  })
  .catch({ humanos: false, ia: false, nome_ia: "Assistente Virtual", por_agente: false });

/**
 * Lê a config de `organizations.settings`. Nunca lança: um jsonb torto não pode
 * derrubar um envio — degrada para o padrão (tudo desligado).
 */
export function configAssinatura(settings: unknown): ConfigAssinatura {
  const raiz =
    settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : undefined;
  const parsed = assinaturaSchema.parse(raiz?.assinatura_mensagens ?? {});
  return { humanos: parsed.humanos, ia: parsed.ia, nomeIa: parsed.nome_ia, porAgente: parsed.por_agente };
}

/**
 * As "iniciais em maiúsculo" do relato: a primeira letra de cada palavra em
 * maiúscula, o resto como veio. Não usa o title-case do JS porque ele rebaixa
 * "da" / "de" / "do" — e o relato pede iniciais, não um título próprio.
 */
export function capitalizarIniciais(nome: string): string {
  return nome
    .split(/\s+/)
    .filter(Boolean)
    .map((palavra) => palavra.charAt(0).toUpperCase() + palavra.slice(1))
    .join(" ");
}

/**
 * A linha de assinatura em negrito (`*Nome*\n`) que abre o que vai ao canal,
 * ou `null` quando não há o que assinar (config desligada para esta origem, ou
 * — no humano — o nome não pôde ser resolvido).
 *
 * A origem cobre só humano e IA: automação e sistemas externos ficam de fora,
 * como o relato pede.
 */
export function linhaDeAssinatura(
  config: ConfigAssinatura,
  origem: "user" | "ai",
  nomeHumano?: string | null,
  /**
   * O nome do AGENTE que enviou (#3310) — só para a IA, só com `porAgente`
   * ligado, e só quando existe. Ausente/`null` = `nome_ia`, como antes.
   */
  nomeDoAgente?: string | null,
): string | null {
  if (origem === "ai") {
    if (!config.ia) return null;
    // Para a IA o relato não pede capitalização — o nome é o que a organização
    // configurou ("Assistente Virtual", o nome do agente, uma marca).
    return `*${config.porAgente ? nomeDaAssinaturaDaIA(config, nomeDoAgente) : config.nomeIa}*\n`;
  }
  if (!config.humanos) return null;
  const nome = nomeHumano?.trim();
  if (!nome) return null;
  return `*${capitalizarIniciais(nome)}*\n`;
}

/**
 * Aplica a linha de assinatura sobre o texto que sai ao canal. Com assinatura
 * ausente ou texto vazio/nulo devolve o texto como veio — uma mídia sem legenda
 * não ganha uma linha de nome solta.
 *
 * **Código Pix não é assinado (#6441).** Quando a mensagem é só um código Pix
 * copia e cola, o cliente a copia inteira: com o nome na primeira linha, o
 * código não cola no banco. A regra mora AQUI porque esta função é o único
 * ponto por onde a assinatura entra — no envio (os dois reenvios passam por
 * ele) e na edição da mensagem.
 */
export function aplicarAssinatura(
  assinatura: string | null,
  texto: string | null | undefined,
): string | null | undefined {
  if (!assinatura || !texto || ehCodigoPix(texto)) return texto;
  return assinatura + texto;
}

/**
 * O que a porta de Configurações aceita gravar. O nome da IA não leva `*` nem
 * quebra de linha: qualquer um dos dois desmonta a linha `*Nome*\n` — o
 * negrito sai torto para o cliente e `semAssinatura` deixa de reconhecê-la.
 */
export const assinaturaEntradaSchema = z
  .object({
    humanos: z.boolean(),
    ia: z.boolean(),
    nome_ia: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^*\r\n]+$/),
    /** Ausente = mantém o que está gravado (cliente da API anterior ao #3310). */
    por_agente: z.boolean().optional(),
  })
  .strict();

const LINHA_DE_ASSINATURA = /^\*[^*\n]+\*\n/;

/**
 * O nome com que a IA assina quando `por_agente` está ligado (#3310).
 *
 * **O do AGENTE que enviou, e `nome_ia` como RESERVA.** `nome_ia` é um nome só
 * para a organização: numa conta com dois agentes no mesmo número (roteador de
 * intenção) o cliente lia o nome da agente A numa mensagem que a agente B
 * escreveu — e a conversa seguia com outra pessoa. A reserva vale para a
 * mensagem SEM agente (aviso do sistema, automação) e para quando a leitura do
 * nome falha; assinatura genérica é melhor que assinatura nenhuma, e muito
 * melhor que a errada.
 *
 * O nome do agente passa pela MESMA régua do `nome_ia` (`assinaturaEntradaSchema`):
 * `*` ou quebra de linha desmontam a linha `*Nome*\n` — o negrito sai torto para
 * o cliente e `semAssinatura` deixa de reconhecê-la na guarda de eco. A régua do
 * cadastro não alcança o nome do agente, então ela é aplicada na hora de assinar.
 */
export function nomeDaAssinaturaDaIA(
  config: ConfigAssinatura,
  nomeDoAgente?: string | null,
): string {
  const doAgente = nomeDoAgente?.trim();
  if (!doAgente || NOME_QUE_DESMONTA_A_LINHA.test(doAgente)) return config.nomeIa;
  return doAgente;
}

/** `*` ou quebra de linha: qualquer um dos dois atrapalha a linha `*Nome*\n`. */
const NOME_QUE_DESMONTA_A_LINHA = /[*\r\n]/;

/**
 * O texto sem a linha de assinatura do começo, se houver. Quem precisa é a
 * guarda de eco da ingestão do canal: o eco devolve o que SAIU
 * (`*Nome*\ntexto`), e `messages.body` guarda só `texto`.
 */
export function semAssinatura(texto: string): string {
  return texto.replace(LINHA_DE_ASSINATURA, "");
}

/**
 * A marca, em `messages.metadata`, de que o atendente mandou ESTA mensagem sem
 * assinatura (#6541) — gravada pelo `sendMessageHandler`, só pelo servidor.
 *
 * **Por que a escolha fica gravada.** O #6679 nasceu com `sem_assinatura` só no
 * pedido, sem nada na linha. Mas três caminhos montam de novo, a partir da
 * linha, o texto que vai ao canal, e cada um voltava a assinar: a edição
 * (`app/api/v1/messages/[id]/route.ts`), o botão de reenviar
 * (`app/api/v1/messages/[id]/retry/route.ts`) e o reenvio automático quando o
 * canal pede para ir devagar (`lib/messaging/reenvio-desacelerado.handler.ts`).
 * O cupom mandado sem assinatura e corrigido em seguida sairia com o nome na
 * frente. Os três leem esta marca com `enviadaSemAssinatura`.
 */
export const CHAVE_SEM_ASSINATURA = "sem_assinatura";

/** `true` só quando a linha traz a marca gravada pelo envio (o booleano `true`). */
export function enviadaSemAssinatura(metadata: unknown): boolean {
  return (
    !!metadata &&
    typeof metadata === "object" &&
    (metadata as Record<string, unknown>)[CHAVE_SEM_ASSINATURA] === true
  );
}
