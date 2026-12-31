import type { FormatoDaVoz } from '@/lib/ai/voz/formato';
import type { MotivoDaVoz } from '@/lib/ai/voz/motivo';
import type { AgentOperationContext } from '@/lib/ai/agents/operation';
import type { JobClaim } from './queue/claim';
// Tipo SÓ (erased no build): o vocabulário de mídia do passo automático vem da
// régua única (`lib/messaging/media/midia-com-legenda.ts`) — e é `import type`
// para este contrato continuar puro, sem dependência de runtime.
import type { TipoDeMidiaComLegenda } from '@/lib/messaging/media/midia-com-legenda';
import type { TipoDaMidiaEnviada } from '@/lib/messaging/media/enviar-como';
/**
 * Contrato agnóstico de canal (F2-25; blueprint risco nº 1 + veredito executivo).
 *
 * O RUNTIME e os guardrails falam com o canal de mensagens SÓ por esta interface.
 * Na v1 há um único adapter — WAHA-via-CRM (F2-06/F2-14), em
 * daemon/src/edge/channel/. A migração para a WhatsApp Cloud API troca a
 * IMPLEMENTAÇÃO sem tocar o runtime; o mapa método-a-método, os pré-requisitos de
 * migração e o plano estão em docs/architecture/channel-adapter.md.
 *
 * Tipos PUROS de propósito: sem dependência de pg/runtime (é contrato
 * compartilhável entre daemon e web). A validação de payload acontece nas bordas
 * concretas (o sink do CRM valida o envio; o watchdog valida o status) — não aqui.
 */

/** Uma mensagem de texto a enviar ao lead. Identidade da intenção = (jobId, seq). */
export interface ChannelSendInput {
  agentOperation?: AgentOperationContext;
  jobClaim?: JobClaim;
  tenantId: string;
  leadId: string | null;
  jobId: string;
  /** posição da mensagem no turno (1..n) — com jobId forma a chave de idempotência */
  seq: number;
  /**
   * `seq` da PRIMEIRA mensagem física do ENVIO a que esta pertence (#4370).
   *
   * O `seq` é o contador do TURNO: entre dois `send_message` do mesmo job ele
   * continua crescendo, então sozinho ele não diz onde um envio termina. Quem
   * conhece a fronteira é quem chama (`agent/inbound-turn.ts`), e ela vai para o
   * `send_ledger.envio_seq` na MESMA escrita da linha — o reprocesso da saída
   * configurável lê as bolhas do envio por ela. Opcional: um adapter que a
   * ignore continua enviando (e o ledger grava NULL, que é a régua anterior).
   */
  envioSeq?: number;
  /** referência da conversa no canal (conversation_id do CRM na v1) */
  conversationId: string;
  body: string;
  /**
   * Presente = este envio é um TEMPLATE aprovado, não texto livre.
   *
   * Opcional de propósito: o contrato continua válido para todo canal que só sabe
   * texto, e um adapter que ignore o campo envia o `body` — que já é o template
   * RENDERIZADO (ver `lib/channels/meta/render-template.ts`). Degrada para texto em
   * vez de estourar, e o `body` renderizado é o que os gates de conteúdo avaliaram.
   */
  template?: {
    name: string;
    language: string;
    /** Valor por slot, chaveado por `slotKey` — a mesma chave da tela. */
    values: Record<string, string>;
  };
  /**
   * Presente = este envio é uma NOTA DE VOZ (Fase 6b do plano de voz,
   * `docs/superpowers/plans/2026-10-29-voz-elevenlabs.md`), não texto.
   *
   * Opcional pela MESMA razão do `template` acima: um adapter que ignore o
   * campo manda `body` como texto — degrada, não quebra. Hoje só o adapter
   * WAHA-via-CRM o lê (repassa direto a `SendMessageInput.voz`, mesmo shape).
   */
  voz?: {
    textoOriginal: string;
    motivo: MotivoDaVoz;
    apiKey: string;
    voiceId: string;
    modelId?: string;
    /** mp3 (canal que converte) ou ogg/opus (canal oficial) — `lib/ai/voz/formato.ts`. */
    formato?: FormatoDaVoz;
    upload: (audio: Buffer, mimeType: string) => Promise<string>;
  };
  /**
   * Presente = este envio é uma MÍDIA e o `body` é a legenda (pode ser vazio).
   *
   * Duas procedências, um caminho só: `storagePath` é a imagem ou o áudio que já mora no
   * Storage da conversa (hoje só a foto do catálogo usa — `agent/fotos-do-produto.ts`);
   * `url` é a mídia de um passo automático (#2734), apontada direto pelo operador.
   * Caminho, nunca bytes: quem assina a URL curta para o canal é o handler de
   * mensagens, como em toda mídia — e é ele que confere a URL antes de buscar.
   */
  media?:
    | {
        storagePath: string;
        mime: string;
        /**
         * Áudio × imagem de um arquivo que já mora na pasta da conversa (catálogo,
         * apresentação). Ausente nas fotos do produto, que sempre foram imagem.
         */
        kind?: 'audio' | 'image';
        /**
         * Presente só quando o arquivo da conversa NÃO é imagem: material da
         * empresa (#4129) pode ser PDF/planilha (documento) ou vídeo MP4 (#5326).
         * Ausente = imagem, o comportamento de sempre das fotos do produto — um
         * agente antigo, recompilado, continua enviando foto como foto.
         */
        type?: TipoDeMidiaComLegenda;
        /** Nome do documento para o cliente; ausente = o basename do arquivo. */
        filename?: string;
      }
    | {
        url: string;
        mime: string;
        /** `sticker` só quando o passo pediu figurinha (`aplicarEnviarComo`). */
        type: TipoDaMidiaEnviada;
        /** Vídeo como nota de vídeo (o "vídeo bolinha"); o canal decide se honra. */
        comoNotaDeVideo?: true;
      };
  /**
   * O material da empresa que ESTA mensagem carrega (#4129), quando houver.
   *
   * Vai ao `metadata` da linha gravada pelo handler, e é por ele que os freios
   * de reenvio contam (7 dias / 3 em 24 h) e que o Inbox mostra o documento da
   * IA. Opcional pela mesma razão de `template`/`voz`: um adapter que o ignore
   * ainda envia a mensagem — degrada, não quebra.
   */
  materialId?: string;
  /**
   * A cobrança que ESTA mensagem entrega (ADR-0009): vira o ponteiro no `metadata`
   * da linha, de onde a conversa desenha o cartão. Só o servidor a preenche.
   */
  cobrancaId?: string;
  /**
   * A mensagem que ESTA resposta CITA (#4880, ponto 2) — o NOSSO id
   * (`messages.id`), não o do provider.
   *
   * Quem traduz para o id que a plataforma conhece é o handler de mensagens
   * (`reply_to_message_id` → `citada.external_id` → `replyToExternalId`), pela
   * mesma divisão do `OutboundEnvelope`: o runtime não conhece vocabulário de
   * canal e o adapter não lê banco.
   *
   * OPCIONAL pela mesma razão de `template`/`voz`/`materialId`: ausente = envio
   * idêntico ao de hoje, e canal cujo adapter não lê a citação envia solto.
   */
  replyToMessageId?: string;
}

/**
 * Desfecho do envio de UMA mensagem. Entrega at-least-once, intenção exactly-once:
 * o adapter é idempotente por (jobId, seq) + idempotencyKey. Espelha os estados do
 * sink F2-06 num vocabulário agnóstico de canal.
 */
export type ChannelSendResult =
  /** enviada agora — messageId é o id da mensagem no canal/CRM */
  | { kind: 'sent'; idempotencyKey: string; messageId: string }
  /** replay pós-crash: já estava aceita, nada reenviado */
  | { kind: 'already_sent'; idempotencyKey: string; messageId: string | null }
  /** canal aceitou e SEGURA (sessão fora do ar) — reagendar, nunca dropar */
  | { kind: 'queued'; idempotencyKey: string; messageId: string | null }
  /** veto PERMANENTE de negócio (opt-out/is_blocked, irrevogável — regra dura nº 2) */
  | { kind: 'blocked'; idempotencyKey: string }
  /**
   * o canal registrou a mensagem como falha. `permanente` = recusa definitiva
   * deste conteúdo (4xx do provedor): o turno encerra sem retry. Ausente/false =
   * transitória: o retry consome tentativa, como sempre. `incerto` (sempre com
   * `permanente`) = o canal não confirmou e a mensagem pode ter saído.
   */
  | { kind: 'failed'; idempotencyKey: string; messageId: string | null; permanente?: boolean; incerto?: true }
  /** transporte/tool indisponível (transiente) — o job re-tenta com a MESMA key */
  | { kind: 'unavailable'; reason: string };

/** Saúde da sessão do número no canal (o "session health" do adapter). */
export interface ChannelSessionHealth {
  /** true só quando o canal pode enviar agora (WAHA: sessão WORKING) */
  healthy: boolean;
  /** status cru do canal, para observabilidade (ex.: WORKING, SCAN_QR_CODE) */
  status: string;
  /** desde quando está neste status (epoch ms), quando conhecido */
  since: number | null;
}

/** O que o canal suporta — determina o que o runtime/guardrails podem assumir. */
export interface ChannelCapabilities {
  /**
   * true = texto livre a qualquer hora (WAHA); false = exige template aprovado
   * fora da janela de serviço (WhatsApp Cloud API).
   */
  freeformAnytime: boolean;
  /** janela de serviço em horas (Cloud API = 24; WAHA não tem janela = null) */
  serviceWindowHours: number | null;
}

/** Custo do canal por mensagem, em centavos de dólar (custo é métrica de 1ª classe). */
export interface ChannelCost {
  /** custo por mensagem enviada; WAHA = 0 (flat/infra); Cloud API = per-message */
  perMessageUsdCents: number;
  /** modelo de cobrança, para a doc/telemetria distinguir os canais */
  model: 'flat' | 'per_message';
}

/**
 * Seam de canal. NADA fora de daemon/src/edge/channel/ instancia uma
 * implementação; o runtime recebe um ChannelAdapter e fala só com ele. O gate
 * mecânico é scripts/lint-channel-adapter.ts (encadeado em `pnpm lint`, no CI).
 */
export interface ChannelAdapter {
  /** id estável do canal, para log/telemetria (ex.: 'waha_via_crm'). */
  readonly channel: string;
  /** envia UMA mensagem pelo sink idempotente do canal. */
  send(input: ChannelSendInput): Promise<ChannelSendResult>;
  /**
   * saúde da sessão do número. Regra dura nº 4: message-plane NUNCA fala com o
   * canal direto — a implementação lê o espelho durável do watchdog (F2-14).
   */
  sessionHealth(channelSessionId: string): Promise<ChannelSessionHealth>;
  /**
   * Acende o "digitando…" na conversa, antes da 1ª mensagem do turno.
   *
   * OPCIONAL de propósito, por duas razões distintas. A primeira é de canal:
   * nem todo canal tem indicador de presença, e quem chama testa a presença do
   * método em vez de perguntar qual é. A segunda é de compatibilidade: os
   * dublês de `ChannelAdapter` espalhados pelos testes não precisam ganhar um
   * método por causa de um enfeite.
   *
   * Sinalizar é decoração — a espera proporcional que a acompanha
   * (`agent/atraso-humano.ts`) é o que conserta o "responde rápido demais".
   * Um canal sem presença ainda recebe o conserto inteiro menos o indicador.
   */
  signalTyping?(input: { tenantId: string; conversationId: string }): Promise<void>;
  /** o que o canal suporta agora (estático por canal na v1). */
  capabilities(): ChannelCapabilities;
  /** custo por mensagem do canal. */
  costPerMessage(): ChannelCost;
}
