/**
 * MENSAGENS DO APARELHO A IGNORAR — a lista, por canal, de textos que NÃO contam
 * como "uma pessoa assumiu a conversa".
 *
 * ═══ O defeito que isto conserta ═══
 *
 * Todo `fromMe` que não é eco de envio nosso entra pela ingestão do WAHA como
 * `sent_via = external_device` e, desde o #521, PAUSA a IA (`bot_silenced_until`):
 * se saiu do celular, uma pessoa falou. Só que o celular pode estar ligado a OUTRO
 * sistema — um atendimento antigo que manda, segundos depois da 1ª mensagem de cada
 * contato novo, um aviso automático ("Acabamos de receber seu contato…"). Esse aviso
 * calava a IA antes de ela responder à 1ª mensagem, e o cliente do caso (AMS Home
 * Planejados) não consegue desligar só o aviso: só a integração inteira.
 *
 * ═══ O que a lista faz, e o que NÃO faz ═══
 *
 * Mensagem de saída do aparelho cujo texto casa com UMA entrada da lista:
 *   - continua gravada e visível no histórico e na pré-visualização;
 *   - é gravada como `sent_via = 'automation'`, e não `external_device`. É isso que
 *     tira o aviso de TODO leitor de "fala humana" de uma vez (rodízio, handoff
 *     técnico, retomada ao devolver, métricas de atrito — todos leem
 *     `user`/`crm`/`external_device`) sem remendar cada um;
 *   - NÃO pausa a IA nem mexe em `bot_silenced_until`/`force_human`.
 *
 * Lista vazia (o padrão de todo canal) = comportamento de sempre. Leitura que falha
 * também: calar a IA por engano é o defeito que o #534 pagou caro, mas IGNORAR uma
 * fala humana por engano seria o oposto, e pior — a IA falaria por cima da pessoa.
 * Na dúvida, não ignora.
 *
 * ═══ Limitação aceita ═══
 *
 * Uma pessoa que digite por acaso o trecho da lista também é ignorada. Por isso a
 * entrada deve ser específica ("Acabamos de receber seu contato", não "Olá").
 *
 * ═══ Onde mora ═══
 *
 * `channel_sessions.metadata.mensagens_do_aparelho_ignoradas`, escrito pela RPC
 * `fn_configurar_mensagens_do_aparelho_ignoradas` (atômica: não pisa nas demais chaves
 * do metadata). A forma é lida SÓ por aqui — a UI, a rota, a ferramenta MCP e a
 * ingestão passam por `lerMensagensDoAparelhoIgnoradas` (anti-pattern 6: jsonb sem
 * leitor central).
 */
import { z } from "zod";

export const CHAVE_MENSAGENS_DO_APARELHO_IGNORADAS = "mensagens_do_aparelho_ignoradas" as const;

/** Teto de entradas por canal. O mesmo teto vive na RPC. */
export const MAX_ENTRADAS_IGNORADAS = 20;
/** Teto de caracteres do texto de uma entrada. O mesmo teto vive na RPC. */
export const MAX_TEXTO_DA_ENTRADA = 300;
/** Quanto do corpo da mensagem entra na comparação. O aviso real tem poucas linhas. */
const MAX_CORPO_COMPARADO = 2000;

/**
 * Só `contem`, de propósito: cobre o aviso automático, que é o caso real. Um modo
 * `regex` ficou fora desta entrega e pode voltar num motor com tempo limite; o campo
 * `modo` fica para isso, e uma entrada de outro modo é descartada na leitura.
 */
export const MODOS_DE_CASAMENTO = ["contem"] as const;
export type ModoDeCasamento = (typeof MODOS_DE_CASAMENTO)[number];

export interface EntradaIgnorada {
  texto: string;
  modo: ModoDeCasamento;
}

/**
 * Espaços e quebras de linha viram UM espaço, pontas aparadas, caixa baixa. A
 * mensagem do cliente real tem muitos espaços e linhas em branco; sem isto o texto
 * da lista teria de reproduzi-los byte a byte.
 */
export function normalizarParaCasar(texto: string): string {
  return texto.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
}

const entradaSchema = z
  .object({
    texto: z
      .string()
      .transform((v) => v.trim())
      .pipe(z.string().min(1, "Escreva o texto.").max(MAX_TEXTO_DA_ENTRADA, "Texto longo demais.")),
    modo: z.enum(MODOS_DE_CASAMENTO).default("contem"),
  })
  .strict();

/** O corpo que a rota e a ferramenta MCP aceitam. `.strict()`: chave desconhecida é erro. */
export const mensagensDoAparelhoIgnoradasUpdateSchema = z
  .object({ ignorar: z.array(entradaSchema).max(MAX_ENTRADAS_IGNORADAS) })
  .strict()
  .superRefine((corpo, ctx) => {
    // Duas entradas iguais (mesmo texto normalizado) são ruído e esconderiam qual
    // delas a pessoa quis tirar.
    const vistos = new Set<string>();
    for (const [i, e] of corpo.ignorar.entries()) {
      const chave = normalizarParaCasar(e.texto);
      if (vistos.has(chave)) {
        ctx.addIssue({ code: "custom", path: ["ignorar", i], message: "Entrada repetida." });
      }
      vistos.add(chave);
    }
  });

export type MensagensDoAparelhoIgnoradasUpdate = z.infer<typeof mensagensDoAparelhoIgnoradasUpdateSchema>;

/**
 * Lê a lista do `metadata` do canal. TOLERANTE: o que está gravado pode ter vindo de
 * uma versão futura ou de uma edição à mão — entrada ilegível é descartada, nunca
 * lança. Uma entrada de modo que esta versão não aceita (ex.: `regex`) também é
 * descartada: a ingestão não roda o que a gravação recusaria.
 */
export function lerMensagensDoAparelhoIgnoradas(metadata: unknown): EntradaIgnorada[] {
  if (metadata === null || typeof metadata !== "object") return [];
  const bruto = (metadata as Record<string, unknown>)[CHAVE_MENSAGENS_DO_APARELHO_IGNORADAS];
  if (!Array.isArray(bruto)) return [];
  const lista: EntradaIgnorada[] = [];
  for (const item of bruto.slice(0, MAX_ENTRADAS_IGNORADAS)) {
    const lido = entradaSchema.safeParse(item);
    if (lido.success) lista.push(lido.data);
  }
  return lista;
}

/**
 * O corpo casa com alguma entrada? Pura e síncrona.
 *
 * `contem`: o texto normalizado da entrada está dentro do corpo normalizado.
 */
export function mensagemDoAparelhoIgnorada(lista: readonly EntradaIgnorada[], corpo: string | null | undefined): boolean {
  if (lista.length === 0 || !corpo) return false;
  const normalizado = normalizarParaCasar(corpo.slice(0, MAX_CORPO_COMPARADO));
  return lista.some((entrada) => {
    const alvo = normalizarParaCasar(entrada.texto);
    return alvo.length > 0 && normalizado.includes(alvo);
  });
}

/** O motivo que vai no `audit` (`pausa_pulada`) quando o aviso é ignorado. */
export const MOTIVO_PAUSA_PULADA_MENSAGEM_DO_APARELHO_IGNORADA = "mensagem_do_aparelho_ignorada";
