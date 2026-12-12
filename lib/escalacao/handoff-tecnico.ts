/**
 * Handoff causado por DERIVAÇÃO AUSENTE (#2210) — a marca que separa falha de
 * infraestrutura de decisão humana, e a reação quando a causa passa.
 *
 * O problema medido: dois áudios entraram sem saldo, a derivação falhou com 429
 * e reagendou; o turno rodou sem o texto, o modelo declarou "não há transcrição
 * de texto disponível no sistema" e passou a conversa para humano
 * (`bot_silenced_until = 'infinity'`, `force_human = true`). Quinze minutos
 * depois a derivação entregou (`media_derived_status = 'ready'`) e nada
 * reavaliou — o motivo gravado seguia afirmando o que o próprio banco desmentia,
 * e a conversa só saía do silêncio pelo botão "Devolver ao automático".
 *
 * A FATIA (do corpo da issue):
 *   1. o motivo gravado não pode seguir afirindo algo que o banco já desmentiu;
 *   2. falha transitória de infraestrutura não vira estado permanente: quando a
 *      derivação conclui, a conversa volta a ser atendida sem intervenção manual.
 *
 * O handoff por DECISÃO humana — pedido explícito, opt-out, "Assumir eu",
 * sentimento, pausa manual — continua `infinity`: ele é T18 e não entra aqui.
 *
 * Por que a marca existe em `conversations.metadata` (sem migration, campo que
 * já existe): "causado por derivação ausente" não é consultável em nenhum
 * lugar — `last_handoff_reason` é texto livre escrito pelo modelo. A marca
 * grava juntos o `message_id` (cuja derivação estava aberta) e o
 * `motivo_gravado` EXATO: é o motivo que amarra a marca ao handoff atual, então
 * um handoff posterior, por outro motivo, invalida a marca sozinho, sem precisar
 * varrer os demais escritores de `last_handoff_*`.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { DERIVACAO_TERMINADA } from "@/lib/messaging/media/derivable";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { instanteDoBanco } from "@/lib/tempo/agora";

/** Chave do objeto dentro de `conversations.metadata`. */
export const CHAVE_DO_HANDOFF_TECNICO = "handoff_tecnico";

/**
 * #5309 — a marca do OUTRO desfecho: o turno respondeu SEM o texto e NÃO
 * passou a conversa para ninguém.
 *
 * O caso medido: áudio do cliente, derivação falhando por infraestrutura, o
 * turno esperou o teto (`TETO_DA_ESPERA_DA_DERIVACAO_MS`) e respondeu "recebi um
 * áudio e por aqui eu não consigo ouvi-lo"; 14 minutos depois a transcrição
 * ficou `ready` e NADA reavaliou — a reação existente só olhava a marca de
 * handoff (`derivacao_ausente`), e aqui não houve handoff. A pergunta do áudio
 * nunca foi respondida.
 *
 * A marca é a mesma ideia da de handoff, com outro conteúdo: `message_id` do
 * áudio que estourou o teto, o `job_id` do turno que respondeu sem ele (é o
 * job que a régua `ultimaInboundJaRespondida` precisa ignorar) e o carimbo.
 * `resolvido_em` fecha a marca: uma segunda conclusão de derivação não repete.
 *
 * #5928 — a marca diz se o texto JÁ FOI USADO, e só fecha quando a resposta saiu.
 *
 * A marca nasce do que o turno LEU (o gatilho chegou ao prompt como `[audio]`),
 * não do instante em que a espera estourou: a derivar entre esses dois pontos, o
 * turno lê a transcrição, responde com ela e a marca ficava aberta — a reação
 * reemitia um turno tardio e a MESMA pergunta era respondida duas vezes, as
 * duas com o texto.
 *
 * `texto_usado_em` é escrito pelo turno que leu a transcrição E teve a resposta
 * aceita pelo canal (`send_ledger`): é o fato que a reação consulta para não
 * reemitir. Sem envio aceito, o campo continua ausente e o turno tardio pode
 * responder — "usei o texto" nunca é sinônimo de "respondi".
 *
 * `motivo_do_fechamento` declara POR QUE a marca deixou de valer (`texto_usado`,
 * `turno_tardio_enfileirado`, `marca_expirada`): marca fechada sem motivo era
 * indistinguível de marca perdida.
 */
export const CHAVE_DA_RESPOSTA_SEM_TEXTO = "resposta_sem_texto";

/** O motivo do turno tardio, gravado no evento e usado no log. */
export const MOTIVO_DO_TURNO_TARDIO = "derivacao_concluiu_apos_resposta_sem_texto";

/** #5928 — o turno original leu a transcrição e a resposta saiu: nada a reemitir. */
export const MOTIVO_DO_TEXTO_USADO = "texto_usado_no_turno_original";

/** #5928 — a derivação nunca concluiu (ou concluiu tarde demais): a marca expira. */
export const MOTIVO_DA_EXPIRACAO = "marca_expirada_sem_derivacao";

/** #5928 — por que a marca foi fechada (gravado por quem a fecha). */
export type MotivoDoFechamento =
  | typeof MOTIVO_DO_TEXTO_USADO
  | typeof MOTIVO_DA_EXPIRACAO
  | typeof MOTIVO_DO_TURNO_TARDIO;

/**
 * #5928 — por quanto tempo a marca ainda vale.
 *
 * A cauda de retry da derivação é de minutos (p99 de 7 dias medido em 2538 s no
 * docstring do teto da espera); 24 h cobre com folga a instabilidade real e para
 * bem antes de um áudio de ontem virar resposta hoje. Passado o prazo, a reação
 * não reemite: fecha a marca com `MOTIVO_DA_EXPIRACAO`.
 */
export const TETO_DA_MARCA_DE_RESPOSTA_SEM_TEXTO_MS = 24 * 60 * 60 * 1000;

export interface MarcaDeRespostaSemTexto {
  message_id: string;
  job_id: string;
  marcado_em: string;
  resolvido_em?: string;
  /** #5928 — carimbo do turno que leu a transcrição e teve a resposta aceita. */
  texto_usado_em?: string;
  /** #5928 — por que a marca foi fechada (ver `MotivoDoFechamento`). */
  motivo_do_fechamento?: string;
}

/** `undefined`/`null`/objeto malformado → nenhuma marca. */
export function lerMarcaDeRespostaSemTexto(metadata: unknown): MarcaDeRespostaSemTexto | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const marca = (metadata as Record<string, unknown>)[CHAVE_DA_RESPOSTA_SEM_TEXTO];
  if (!marca || typeof marca !== "object" || Array.isArray(marca)) return null;
  const campos = marca as Record<string, unknown>;
  if (typeof campos.message_id !== "string") return null;
  if (typeof campos.job_id !== "string") return null;
  if (typeof campos.marcado_em !== "string") return null;
  // #5928 — o carimbo do turno passa pela borda canônica: a decisão é sobre
  // INSTANTE, não sobre a forma com que o transporte o entregou. O `typeof`
  // anterior lia `Date` como ausente (o molde do #3846) e uma anotação
  // ilegível silenciava o turno tardio; normalizada, ela só conta quando é
  // datável — valor corrompido deixa a marca aberta, que é o lado seguro.
  const textoUsadoEm = instanteDoBanco(campos.texto_usado_em);
  return {
    message_id: campos.message_id,
    job_id: campos.job_id,
    marcado_em: campos.marcado_em,
    ...(typeof campos.resolvido_em === "string" ? { resolvido_em: campos.resolvido_em } : {}),
    ...(textoUsadoEm !== null ? { texto_usado_em: textoUsadoEm } : {}),
    ...(typeof campos.motivo_do_fechamento === "string"
      ? { motivo_do_fechamento: campos.motivo_do_fechamento }
      : {}),
  };
}

/**
 * #5928 — a marca já passou do prazo? `marcado_em` ilegível conta como expirada:
 * marca que não se consegue datar não pode autorizar resposta a um áudio antigo.
 */
export function marcaDeRespostaSemTextoExpirada(
  marca: MarcaDeRespostaSemTexto,
  agora: Date,
): boolean {
  const marcadaEm = new Date(marca.marcado_em).getTime();
  if (!Number.isFinite(marcadaEm)) return true;
  return agora.getTime() - marcadaEm > TETO_DA_MARCA_DE_RESPOSTA_SEM_TEXTO_MS;
}

/**
 * O corpo que `corpoDaMensagem` (get-lead-context.ts) dá a uma mídia sem
 * legenda e sem derivado: só o marcador `[tipo]`. Qualquer outra coisa é palavra
 * do cliente — texto digitado, legenda ou transcrição pronta.
 *
 * Exportado porque o TURNO usa a mesma régua para saber se leu a transcrição
 * (#5928): duas cópias do regex divergiriam no primeiro marcador novo.
 */
export function ehSoMarcadorDeMidia(texto: string): boolean {
  return SO_MARCADOR_DE_MIDIA.test(texto.trim());
}

/**
 * Grava a marca a partir do turno que estourou o teto. `||` no jsonb TROCA o
 * objeto inteiro da chave: um áudio novo que também estoure sobrescreve a marca
 * velha, que já não descreve a conversa.
 *
 * Devolve `false` quando a conversa não existe (nada a marcar) — nunca lança:
 * não marcar é degradar para o comportamento anterior, e o turno do cliente não
 * pode falhar por causa disso.
 */
export async function marcarRespostaSemTexto(
  db: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  entrada: {
    organizationId: string;
    conversationId: string;
    messageId: string;
    jobId: string;
    agora?: Date;
  },
): Promise<boolean> {
  try {
    const { rows } = await db.query(
      `update conversations
          set metadata = coalesce(metadata, '{}'::jsonb)
                         || jsonb_build_object('${CHAVE_DA_RESPOSTA_SEM_TEXTO}', jsonb_build_object(
                              'message_id', $3::text,
                              'job_id', $4::text,
                              'marcado_em', $5::text))
        where id = $1 and organization_id = $2
        returning id`,
      [
        entrada.conversationId,
        entrada.organizationId,
        entrada.messageId,
        entrada.jobId,
        (entrada.agora ?? new Date()).toISOString(),
      ],
    );
    return rows.length > 0;
  } catch (erro) {
    logger.warn("handoff-tecnico: marca de resposta sem texto nao gravada", {
      conversationId: entrada.conversationId,
      messageId: entrada.messageId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return false;
  }
}

/**
 * #5928 — o turno leu a transcrição e a resposta SAIU: fecha a marca dizendo por
 * quê, no mesmo movimento em que a resposta foi aceita.
 *
 * Chamado pelo turno, depois do envio (nunca antes: `outcomes` da cadeia de
 * envio é o fato). Grava `texto_usado_em` E `resolvido_em`, então a reação do
 * worker acha a marca fechada e não reemite; a régua
 * `ultimaInboundJaRespondida` também passa a contar a linha do job original, o
 * que cala um turno tardio que já tenha sido enfileirado pela reação.
 *
 * A escrita é CONDICIONAL no `jsonb`: só toca a marca que aponta para ESTE job e
 * ESTA mensagem. Marca de outro áudio, gravada depois, não é tocada por um turno
 * antigo terminando. `resolvido_em` já gravado NÃO impede a anotação: a reação
 * do worker pode ter fechado a marca e enfileirado o tardio enquanto este turno
 * ainda respondia — é justamente essa anotação que cala o tardio na régua.
 *
 * Devolve `false` quando não havia o que anotar (marca de outro job, já fechada,
 * conversa inexistente) — nunca lança: anotar é higiene, não pode derrubar turno.
 */
export async function marcarTextoUsadoNaRespostaSemTexto(
  db: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  entrada: {
    organizationId: string;
    conversationId: string;
    messageId: string;
    jobId: string;
    agora?: Date;
  },
): Promise<boolean> {
  const agora = (entrada.agora ?? new Date()).toISOString();
  try {
    const { rows } = await db.query(
      `update conversations
          set metadata = jsonb_set(
                metadata,
                '{${CHAVE_DA_RESPOSTA_SEM_TEXTO}}',
                (metadata -> '${CHAVE_DA_RESPOSTA_SEM_TEXTO}') || jsonb_build_object(
                  'texto_usado_em', $5::text,
                  'resolvido_em', $5::text,
                  'motivo_do_fechamento', '${MOTIVO_DO_TEXTO_USADO}'::text),
                true)
        where id = $1 and organization_id = $2
          and metadata -> '${CHAVE_DA_RESPOSTA_SEM_TEXTO}' ->> 'message_id' = $3::text
          and metadata -> '${CHAVE_DA_RESPOSTA_SEM_TEXTO}' ->> 'job_id' = $4::text
        returning id`,
      [entrada.conversationId, entrada.organizationId, entrada.messageId, entrada.jobId, agora],
    );
    return rows.length > 0;
  } catch (erro) {
    logger.warn("handoff-tecnico: marca de resposta sem texto nao anotada como usada", {
      conversationId: entrada.conversationId,
      messageId: entrada.messageId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return false;
  }
}

/** `bot_silenced_until` do handoff formal — o mesmo valor do botão e da cron. */
const SILENCIO_FORMAL = "infinity";

/** Estados que ainda voltam ao automático (mesmo critério da cron de devolução). */
const STATUS_QUE_VOLTA_AO_AUTOMATICO: ReadonlySet<string> = new Set([
  "open",
  "pending",
  "claimed",
  "ai_handling",
]);

export interface MarcaDeHandoffTecnico {
  causa: "derivacao_ausente";
  message_id: string;
  /** O `last_handoff_reason` gravado junto com a marca — ver docstring. */
  motivo_gravado: string;
  marcado_em: string;
  resolvido_em?: string;
}

/** A marca é escrita só quando a derivação daquela mensagem ainda estava ABERTA. */
export interface MensagemComDerivacao {
  media_url: string | null;
  media_derived_status: string | null;
}

/**
 * `ready`, `failed` e `skipped` são estados finais: não há o que esperar.
 *
 * `failed` terminal NÃO marca — a causa ("não há transcrição") continua sendo
 * verdadeira e o handoff legítimo permanece. A marca existe para o caso que se
 * resolve sozinho.
 */
export function derivacaoAindaEmAberto(mensagem: MensagemComDerivacao | null | undefined): boolean {
  if (!mensagem) return false;
  if (!mensagem.media_url) return false;
  return !DERIVACAO_TERMINADA.has(mensagem.media_derived_status ?? "");
}

/**
 * #2210 — a mensagem que disparou o turno ainda tinha a derivação em aberto?
 *
 * É a única consulta do lado do handoff: quando há, `performHumanHandoff`
 * grava a marca JUNTO com `last_handoff_reason`, no mesmo UPDATE. Qualquer
 * falha de leitura devolve "sem marca" — que é o caso seguro: o handoff fica
 * exatamente como era antes desta issue.
 */
export async function derivacaoPendenteDoGatilho(
  db: { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> },
  tenantId: string,
  messageId: string | null | undefined,
): Promise<{ messageId: string } | null> {
  if (!messageId) return null;
  try {
    const { rows } = await db.query(
      `select media_url, media_derived_status
         from messages
        where id = $1 and organization_id = $2 and direction = 'inbound'`,
      [messageId, tenantId],
    );
    const mensagem = rows[0] as MensagemComDerivacao | undefined;
    if (!mensagem || !derivacaoAindaEmAberto(mensagem)) return null;
    return { messageId };
  } catch {
    return null;
  }
}

/**
 * O corpo que `corpoDaMensagem` (get-lead-context.ts) dá a uma mídia sem
 * legenda e sem derivado: só o marcador `[tipo]`. Qualquer outra coisa é
 * palavra do cliente — texto digitado, legenda ou transcrição pronta.
 */
const SO_MARCADOR_DE_MIDIA = /^\[[a-z_]+\]$/;

/**
 * #2210 — o MOTIVO do handoff pode ter sido outro que não a falta de texto?
 *
 * A marca existe para o handoff cuja causa é a mídia ilegível. A ferramenta
 * `request_human_handoff` é a mesma para todos os motivos do modelo — o pedido
 * explícito do lead incluído —, então o estado da derivação do GATILHO não
 * basta: com "quero falar com um atendente" e um áudio no mesmo lote, o
 * gatilho é o áudio pendente e o motivo é o pedido.
 *
 * A regra: só marca quando NADA do que o cliente disse e ainda não foi
 * respondido (`pendentesDoCliente` do turno) era legível — tudo é marcador de
 * mídia. Aí o modelo não tinha palavra do cliente sobre a qual decidir, e a
 * falta de texto é a causa. Lista ausente ou vazia = não sei = sem marca.
 *
 * Limite declarado: um turno só de mídia ilegível em que o modelo passa a
 * conversa por algo do HISTÓRICO sai marcado. A devolução reenfileira o turno,
 * agora com o texto, e o modelo decide de novo.
 */
export function turnoSemPalavraDoCliente(pendentes: readonly string[] | undefined): boolean {
  if (!pendentes || pendentes.length === 0) return false;
  return pendentes.every((texto) => SO_MARCADOR_DE_MIDIA.test(texto.trim()));
}

/** `undefined`/`null`/objeto malformado → nenhuma marca (nunca devolve nada por acidente). */
export function lerMarcaDeHandoffTecnico(metadata: unknown): MarcaDeHandoffTecnico | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const marca = (metadata as Record<string, unknown>)[CHAVE_DO_HANDOFF_TECNICO];
  if (!marca || typeof marca !== "object" || Array.isArray(marca)) return null;
  const campos = marca as Record<string, unknown>;
  if (typeof campos.message_id !== "string" || typeof campos.motivo_gravado !== "string") return null;
  if (typeof campos.marcado_em !== "string") return null;
  if (typeof campos.resolvido_em === "string") return null;
  return {
    causa: "derivacao_ausente",
    message_id: campos.message_id,
    motivo_gravado: campos.motivo_gravado,
    marcado_em: campos.marcado_em,
  };
}

export interface ConversaEmHandoff {
  status: string | null;
  bot_silenced_until: string | null;
  last_handoff_reason: string | null;
  assigned_to_user_id: string | null;
  assignee_kind: string | null;
  metadata: unknown;
}

export type ReacaoAposDerivacao =
  | { acao: "nada"; porque: string }
  /** Devolve pela MESMA função do botão e reenfileira o turno — #2210 ponto 2. */
  | { acao: "devolver" }
  /**
   * #5309 — o turno respondeu sem o texto e ninguém assumiu: o turno tardio é
   * reenfileirado, agora com a transcrição pronta. Nada a devolver (a conversa
   * nunca saiu do automático) e nada a corrigir (não há motivo de handoff).
   */
  | { acao: "responder"; motivo: string }
  /** Humano já assumiu ou já respondeu (ou a devolução não saiu): o motivo tem de parar de mentir. */
  | {
      acao: "corrigir_motivo";
      motivo: string;
      porque: "humano_assumiu" | "humano_respondeu" | "devolucao_falhou";
    };

/**
 * O motivo que substitui o falso. É afirmativo: diz o que ACONTECEU, não o que
 * faltava — `last_handoff_reason` é o texto que a tela mostra a quem abre a
 * conversa, e ele não pode seguir afirmando algo que `messages` já desmentiu.
 */
export function motivoResolvido(quando: Date): string {
  return (
    "a transcrição do áudio que faltava chegou em " +
    quando.toISOString() +
    " — o motivo do handoff (sem transcrição de texto disponível) já não vale mais"
  );
}

/**
 * Todo o julgamento é puro e recebe o estado da conversa na mão — é o que
 * permite testar os três casos da issue sem tocar banco.
 */
export function decidirReacaoAposDerivacao(entrada: {
  conversa: ConversaEmHandoff;
  messageId: string;
  agora: Date;
  /**
   * Uma pessoa já RESPONDEU ao lead depois da marca — pelo inbox ou pelo
   * celular. Responder não atribui a conversa (o inbox só estende o silêncio; o
   * celular, com o silêncio já `infinity`, não grava nada), então
   * `assigned_to_user_id` não enxerga esse humano.
   */
  humanoRespondeuDepoisDaMarca?: boolean;
  /**
   * #5309 — chegou mensagem do cliente DEPOIS do áudio? Se chegou, o turno dela
   * lê a transcrição recém-pronta e responde a tudo: reenfileirar o áudio velho
   * seria falar por cima. Sem a informação, `false` (o caso da issue não tem
   * mensagem nova; quem chama mede).
   */
  conversaAndouDepois?: boolean;
}): ReacaoAposDerivacao {
  const { conversa, messageId, agora } = entrada;
  const marca = lerMarcaDeHandoffTecnico(conversa.metadata);
  // A marca de handoff só decide quando é DESTA mensagem. A de um áudio antigo
  // pode ficar ABERTA na conversa (a derivação dele terminou `failed`, ou a
  // reação desistiu sem gravar `resolvido_em`), e só o próximo handoff a apaga —
  // ela não pode calar o turno tardio de um áudio novo (#5309).
  if (!marca || marca.message_id !== messageId) return decidirSobreRespostaSemTexto(entrada);
  if (conversa.last_handoff_reason !== marca.motivo_gravado)
    return { acao: "nada", porque: "motivo_gravado_divergiu" };
  if (conversa.bot_silenced_until !== SILENCIO_FORMAL)
    return { acao: "nada", porque: "sem_handoff_formal" };
  if (conversa.status && !STATUS_QUE_VOLTA_AO_AUTOMATICO.has(conversa.status))
    return { acao: "nada", porque: "conversa_encerrada" };

  // Quem já assumiu fica com a conversa: só o motivo é corrigido.
  if (conversa.assigned_to_user_id || conversa.assignee_kind === "user")
    return { acao: "corrigir_motivo", motivo: motivoResolvido(agora), porque: "humano_assumiu" };

  // Quem já respondeu sem clicar em "Assumir" também está conversando: devolver
  // poria o agente a falar por cima dele, respondendo a um áudio velho.
  if (entrada.humanoRespondeuDepoisDaMarca)
    return { acao: "corrigir_motivo", motivo: motivoResolvido(agora), porque: "humano_respondeu" };

  return { acao: "devolver" };
}

/**
 * #5309 — a decisão quando NÃO há handoff: o turno respondeu sem o texto e a
 * transcrição chegou depois.
 *
 * As condições são as mesmas que o handoff já exigia (humano atribuído, humano
 * que respondeu sem assumir, conversa encerrada) mais a que só existe neste
 * desfecho: a conversa NÃO pode ter andado. Com mensagem mais nova, o turno
 * dela é quem responde — e ele lê a transcrição.
 */
function decidirSobreRespostaSemTexto(entrada: {
  conversa: ConversaEmHandoff;
  messageId: string;
  agora: Date;
  humanoRespondeuDepoisDaMarca?: boolean;
  conversaAndouDepois?: boolean;
}): ReacaoAposDerivacao {
  const { conversa, messageId, agora } = entrada;
  const marca = lerMarcaDeRespostaSemTexto(conversa.metadata);
  if (!marca) return { acao: "nada", porque: "sem_marca" };
  if (marca.message_id !== messageId) return { acao: "nada", porque: "outra_mensagem" };
  // #5928 — o turno original LEU a transcrição e a resposta saiu: reemitir seria
  // responder a mesma pergunta de novo, com o mesmo texto. Vem antes de
  // `resolvido_em` para o motivo do log ser o fato (o texto foi usado), não a
  // higiene (a marca está fechada).
  if (marca.texto_usado_em) return { acao: "nada", porque: "texto_ja_usado_no_turno" };
  if (marca.resolvido_em) return { acao: "nada", porque: "ja_resolvido" };
  if (conversa.status && !STATUS_QUE_VOLTA_AO_AUTOMATICO.has(conversa.status))
    return { acao: "nada", porque: "conversa_encerrada" };
  if (conversa.assigned_to_user_id || conversa.assignee_kind === "user")
    return { acao: "nada", porque: "humano_assumiu" };
  if (entrada.humanoRespondeuDepoisDaMarca)
    return { acao: "nada", porque: "humano_respondeu" };
  if (entrada.conversaAndouDepois) return { acao: "nada", porque: "conversa_andou" };
  // #5928 — marca que nunca foi fechada e cuja derivação nunca concluiu não pode
  // responder a um áudio velho: expira, e a reação declara o motivo ao fechá-la.
  // Vem POR ÚLTIMO de propósito — só se aplica quando a marca seria acionável,
  // e os motivos anteriores (humano, conversa) continuam tendo precedência.
  if (marcaDeRespostaSemTextoExpirada(marca, agora))
    return { acao: "nada", porque: "marca_expirada" };
  return { acao: "responder", motivo: MOTIVO_DO_TURNO_TARDIO };
}

type ConversaLida = ConversaEmHandoff & {
  id: string;
  organization_id: string | null;
  contact_id: string | null;
  channel_session_id: string | null;
};

const ATOR = { type: "webhook_source", id: "worker:media-derive" } as const;

/**
 * Chamada pelo worker DEPOIS de gravar `media_derived_status = 'ready'`.
 *
 * Nunca lança: falhar aqui não pode desfazer uma transcrição que já foi salva.
 * A derivação responde `ok` mesmo que a reação não aconteça.
 */
export async function reagirAConclusaoDeDerivacao(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    conversationId: string;
    messageId: string;
    requestId: string;
    agora?: Date;
  },
): Promise<ReacaoAposDerivacao> {
  const { organizationId, conversationId, messageId, requestId } = entrada;
  const agora = entrada.agora ?? new Date();
  try {
    const { data, error } = await admin
      .from("conversations")
      .select(
        "id, organization_id, contact_id, channel_session_id, status, bot_silenced_until, last_handoff_reason, assigned_to_user_id, assignee_kind, metadata",
      )
      .eq("id", conversationId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (error) {
      logger.warn("handoff-tecnico: nao consegui ler a conversa", { error: error.message });
      return { acao: "nada", porque: "erro_de_leitura" };
    }
    const conversa = data as ConversaLida | null;
    if (!conversa) return { acao: "nada", porque: "conversa_inexistente" };

    const marcaLida = lerMarcaDeHandoffTecnico(conversa.metadata);
    // #5309 — a marca de handoff só vale quando é DESTA mensagem: a de um áudio
    // antigo pode ficar aberta na conversa até o próximo handoff, e desligaria o
    // turno tardio para sempre. Fora disso, vale a do desfecho SEM handoff;
    // o #2210 continua com o caminho e as condições dele, sem mudança.
    const marca = marcaLida !== null && marcaLida.message_id === messageId ? marcaLida : null;
    const marcaSemTexto = marca === null ? lerMarcaDeRespostaSemTexto(conversa.metadata) : null;
    const ancora = marca?.marcado_em ?? marcaSemTexto?.marcado_em ?? null;
    const humanoRespondeuDepoisDaMarca =
      ancora !== null && (await humanoRespondeuDepoisDe(admin, organizationId, conversationId, ancora));
    const conversaAndouDepois =
      marcaSemTexto !== null &&
      (await existeInboundMaisNovaQue(admin, organizationId, conversationId, messageId));
    const decisao = decidirReacaoAposDerivacao({
      conversa,
      messageId,
      agora,
      humanoRespondeuDepoisDaMarca,
      conversaAndouDepois,
    });
    if (decisao.acao === "nada") {
      // #5928 — marca que expirou é FECHADA com o motivo declarado: deixá-la
      // aberta faria toda conclusão futura da mesma derivação cair no mesmo
      // `nada`, e a marca "eterna" não diz a ninguém por que não houve turno.
      if (decisao.porque === "marca_expirada" && marcaSemTexto) {
        await fecharMarcaDeRespostaSemTexto(admin, conversa, marcaSemTexto, agora, {
          motivo: MOTIVO_DA_EXPIRACAO,
        });
      }
      return decisao;
    }

    if (decisao.acao === "responder") {
      if (!marcaSemTexto) return { acao: "nada", porque: "sem_marca" };
      // #5928 — o EVENTO sai ANTES do fechamento. Na ordem inversa (como era),
      // `emit_event` que falhasse deixava a marca fechada e nenhum turno
      // enfileirado: o texto chegava e ninguém respondia — a marca "perdida" que
      // trocava a resposta dupla por silêncio. Se o evento falhar, a marca fica
      // ABERTA e a próxima conclusão (ou o retry do worker) tenta de novo.
      const enfileirado = await reenfileirarTurno(admin, {
        organizationId,
        conversation: conversa,
        messageId,
        requestId,
        motivo: decisao.motivo,
      });
      if (!enfileirado) return { acao: "nada", porque: "reenfileirar_falhou" };
      // Fechada DEPOIS do evento: uma segunda conclusão da mesma derivação lê
      // `resolvido_em` e não reenfileira. Se só o fechamento falhar, o turno
      // tardio já existe; um eventual segundo tardio é calado pela régua
      // `ultimaInboundJaRespondida` pela linha de envio do primeiro.
      await fecharMarcaDeRespostaSemTexto(admin, conversa, marcaSemTexto, agora, {
        motivo: MOTIVO_DO_TURNO_TARDIO,
      });
      return decisao;
    }

    if (decisao.acao === "devolver") {
      let devolvido = false;
      try {
        // #5925 (b) — a decisão de devolver foi tomada sobre a conversa SEM dono
        // (`humano_assumiu` acima). Se alguém clicou "Assumir" entre a leitura e
        // aqui, a devolução tem de recusar, não soltar essa pessoa: com `null`, a
        // pré-checagem de `retomada.ts` recusa antes da 1ª escrita, e o filtro de
        // dono nulo da devolução cobre quem assumir depois dela. A recusa cai no ramo
        // `devolucao_falhou`, que só corrige o motivo — o mesmo desfecho de
        // `humano_assumiu`.
        const r = await devolverAtendimentoAoAgente(
          { supabase: admin, organizationId, actor: ATOR, requestId },
          { conversationId, expectedAssignee: null },
        );
        devolvido = r.ok;
      } catch (erro) {
        logger.warn("handoff-tecnico: devolucao lancou", {
          conversationId,
          erro: erro instanceof Error ? erro.message : String(erro),
        });
      }
      if (devolvido) {
        await gravarResolucao(admin, conversa, marca, agora, true);
        await reenfileirarTurno(admin, { organizationId, conversation: conversa, messageId, requestId });
        return { acao: "devolver" };
      }
      // A devolução não saiu (conflito de atribuição, senha/booking, trava): o
      // handoff fica, mas o motivo não pode continuar mentindo.
      const motivo = motivoResolvido(agora);
      await corrigirMotivo(admin, conversationId, organizationId, motivo);
      await gravarResolucao(admin, conversa, marca, agora, false);
      return { acao: "corrigir_motivo", motivo, porque: "devolucao_falhou" };
    }

    await corrigirMotivo(admin, conversationId, organizationId, decisao.motivo);
    await gravarResolucao(admin, conversa, marca, agora, false);
    return decisao;
  } catch (erro) {
    logger.warn("handoff-tecnico: reacao nao aconteceu", {
      conversationId,
      messageId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return { acao: "nada", porque: "erro" };
  }
}

/**
 * Saiu mensagem de GENTE para o lead depois da marca? `sent_via` `user` é o
 * inbox; `external_device` é o celular — o mesmo sinal humano que a cron de
 * devolução já conta (`lib/escalacao/devolucao-automatica.ts`). O aviso do
 * handoff ao lead sai com `ai` e não conta.
 *
 * A comparação é no relógio do BANCO dos dois lados: `marcado_em` é o `now()`
 * do UPDATE do handoff, `created_at` é o default da linha. Comparar com o
 * relógio do Node deixaria uma resposta colada na marca escapar por desvio.
 *
 * Erro de leitura conta como "respondeu": falhar fechado na ação — no pior
 * caso o motivo é corrigido e a conversa fica com o humano, como estava.
 */
async function humanoRespondeuDepoisDe(
  admin: SupabaseClient,
  organizationId: string,
  conversationId: string,
  marcadoEm: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("messages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("conversation_id", conversationId)
    .eq("direction", "outbound")
    .in("sent_via", ["user", "external_device"])
    .gt("created_at", marcadoEm)
    .limit(1);
  if (error) {
    logger.warn("handoff-tecnico: nao consegui saber se um humano respondeu", { error: error.message });
    return true;
  }
  return (data ?? []).length > 0;
}

/**
 * #5309 — a conversa andou depois do áudio? Mensagem do cliente mais nova que a
 * do áudio significa que o turno dela lê a transcrição e responde a tudo; o
 * turno tardio do áudio velho falaria por cima.
 *
 * Erro de leitura conta como "andou": falhar fechado deixa a conversa como
 * está hoje (sem turno tardio), nunca com duas respostas.
 */
async function existeInboundMaisNovaQue(
  admin: SupabaseClient,
  organizationId: string,
  conversationId: string,
  messageId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("messages")
    .select("created_at")
    .eq("id", messageId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error || !data) {
    logger.warn("handoff-tecnico: nao consegui ler o audio para saber se a conversa andou", {
      error: error?.message ?? "audio_inexistente",
    });
    return true;
  }
  const { data: novas, error: erroDasNovas } = await admin
    .from("messages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("conversation_id", conversationId)
    .eq("direction", "inbound")
    .gt("created_at", (data as { created_at: string }).created_at)
    .limit(1);
  if (erroDasNovas) {
    logger.warn("handoff-tecnico: nao consegui saber se a conversa andou", {
      error: erroDasNovas.message,
    });
    return true;
  }
  return (novas ?? []).length > 0;
}

/**
 * #5309/#5928 — fecha a marca (`resolvido_em`) declarando POR QUÊ.
 *
 * Relê o `metadata` antes de gravar: entre a leitura da conversa no começo da
 * reação e este UPDATE, o TURNO pode ter gravado `texto_usado_em` (ele terminou
 * de responder com a transcrição justamente agora). Escrever o objeto lido lá
 * atrás apagaria essa anotação — e, sem ela, o turno tardio já enfileirado
 * falaria de novo.
 *
 * `false` quando a escrita falhou.
 */
async function fecharMarcaDeRespostaSemTexto(
  admin: SupabaseClient,
  conversa: ConversaLida,
  marca: MarcaDeRespostaSemTexto,
  quando: Date,
  opcoes: { motivo: MotivoDoFechamento },
): Promise<boolean> {
  const organizationId = conversa.organization_id ?? "";
  let metadataDaConversa: unknown = conversa.metadata;
  try {
    const { data, error } = await admin
      .from("conversations")
      .select("metadata")
      .eq("id", conversa.id)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (!error && data) metadataDaConversa = (data as { metadata: unknown }).metadata;
  } catch (erro) {
    logger.warn("handoff-tecnico: metadata nao relido antes de fechar a marca", {
      conversationId: conversa.id,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
  }
  const atual = lerMarcaDeRespostaSemTexto(metadataDaConversa);
  const base =
    atual !== null && atual.message_id === marca.message_id && atual.job_id === marca.job_id
      ? atual
      : marca;
  const metadata = {
    ...((metadataDaConversa && typeof metadataDaConversa === "object"
      ? metadataDaConversa
      : {}) as Record<string, unknown>),
    [CHAVE_DA_RESPOSTA_SEM_TEXTO]: {
      ...base,
      resolvido_em: base.resolvido_em ?? quando.toISOString(),
      motivo_do_fechamento: base.motivo_do_fechamento ?? opcoes.motivo,
    },
  };
  const { error } = await admin
    .from("conversations")
    .update({ metadata })
    .eq("id", conversa.id)
    .eq("organization_id", organizationId);
  if (error) {
    logger.warn("handoff-tecnico: marca de resposta sem texto nao fechada", { error: error.message });
    return false;
  }
  return true;
}

async function corrigirMotivo(
  admin: SupabaseClient,
  conversationId: string,
  organizationId: string,
  motivo: string,
): Promise<void> {
  const { error } = await admin
    .from("conversations")
    .update({ last_handoff_reason: motivo })
    .eq("id", conversationId)
    .eq("organization_id", organizationId);
  if (error) logger.warn("handoff-tecnico: motivo nao corrigido", { error: error.message });
}

/** `resolvido_em` marca que a reação já rodou — uma segunda derivação não repete. */
async function gravarResolucao(
  admin: SupabaseClient,
  conversa: ConversaLida,
  marca: MarcaDeHandoffTecnico | null,
  quando: Date,
  devolvido: boolean,
): Promise<void> {
  if (!marca) return;
  const metadata = {
    ...((conversa.metadata && typeof conversa.metadata === "object"
      ? conversa.metadata
      : {}) as Record<string, unknown>),
    [CHAVE_DO_HANDOFF_TECNICO]: {
      ...marca,
      resolvido_em: quando.toISOString(),
      ...(devolvido ? { devolvido: true } : {}),
    },
  };
  const { error } = await admin
    .from("conversations")
    .update({ metadata })
    .eq("id", conversa.id)
    .eq("organization_id", conversa.organization_id ?? "");
  if (error) logger.warn("handoff-tecnico: marca nao resolvida", { error: error.message });
}

/**
 * Enfileira o turno que não aconteceu.
 *
 * Mesmo evento de um texto normal (`ai_agent.dispatch_requested`), então passa
 * pelo drain — que é quem segura na porta: elegibilidade, grupo, debounce,
 * anti-backlog (se um texto mais novo já estiver na fila, este turno é
 * dispensado) e idempotência por `source_event_id`.
 */
async function reenfileirarTurno(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    conversation: ConversaLida;
    messageId: string;
    requestId: string;
    /**
     * #5309 — por que este turno está nascendo. O de handoff continua com o
     * motivo dele; o tardio leva `derivacao_concluiu_apos_resposta_sem_texto`,
     * que é o que se lê no evento e no log quando a resposta sai.
     */
    motivo?: string;
  },
): Promise<boolean> {
  const { organizationId, conversation, messageId, requestId } = entrada;
  const { error } = await admin.rpc("emit_event", {
    p_event_type: "ai_agent.dispatch_requested",
    p_entity_kind: "message",
    p_entity_id: messageId,
    p_payload: {
      organization_id: organizationId,
      conversation_id: conversation.id,
      contact_id: conversation.contact_id,
      channel_session_id: conversation.channel_session_id,
      inbound_message_id: messageId,
    },
    p_metadata: {
      source: "media-derive-worker",
      request_id: requestId,
      motivo: entrada.motivo ?? "derivacao_concluiu_apos_handoff",
    },
    p_organization_id: organizationId,
  });
  if (error) {
    logger.warn("handoff-tecnico: turno nao reenfileirado", { error: error.message });
    return false;
  }
  return true;
}
