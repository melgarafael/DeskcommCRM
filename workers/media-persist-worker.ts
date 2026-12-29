/**
 * Consome `media.persist_requested`: baixa o binário da mídia (MediaSource
 * WAHA) e persiste no bucket privado `whatsapp-media`, preenchendo
 * media_storage_path/media_size_bytes na linha de `messages`.
 * Retry/backoff é responsabilidade do drain (`lib/event-log/drain.ts`), não
 * deste handler: aqui só retornamos `status:"error"` em falha. O drain conta
 * `attempts` e dead-letra a partir do próprio `MAX_ATTEMPTS`; espelhamos esse
 * valor localmente (`DRAIN_MAX_ATTEMPTS`) só para saber quando é a ÚLTIMA
 * tentativa que o drain vai permitir e marcar `metadata.media_status =
 * "failed"` na própria mensagem antes do dead-letter (Onda 3 poderá
 * reprocessar).
 */
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import {
  CHANNEL_SESSION_REF_COLUMNS,
  DEFAULT_CHANNEL_PROVIDER,
  getAdapter,
  resolveSessionRef,
  type ChannelProvider,
  type ChannelSessionRef,
} from "@/lib/channels";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { env } from "@/lib/env";
import {
  adiarSemLeitorLigado,
  CHAVE_ADIADA,
  haLeitorDaDescricao,
  MOTIVO_SEM_LEITOR,
} from "@/lib/messaging/media/leitura-adiada";
import { midiaVeioDoCanal } from "@/lib/messaging/media/midia-do-canal";
import { tipoCanonico } from "@/lib/messaging/media/tipo-canonico";
import { storagePathFor } from "@/lib/messaging/media/types";
import { MENSAGEM_REDIGIDA } from "@/lib/lgpd/cascata";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const MEDIA_PERSIST_CONSUMER_KEY = "media_persist_v1";
// Espelha MAX_ATTEMPTS de lib/event-log/drain.ts (não exportado de lá).
// `row.attempts` chega ao handler como a contagem ANTES do incremento do
// drain; o drain dead-letra quando `row.attempts + 1 >= DRAIN_MAX_ATTEMPTS`,
// ou seja, a última tentativa que o drain ainda vai permitir é
// `row.attempts === DRAIN_MAX_ATTEMPTS - 1`.
const DRAIN_MAX_ATTEMPTS = 5;

interface MessageMediaRow {
  channel_session_id: string;
  id: string;
  organization_id: string;
  conversation_id: string;
  type: string;
  media_url: string | null;
  media_mime: string | null;
  media_storage_path: string | null;
  metadata: Record<string, unknown> | null;
  direction: string | null;
  sent_via: string | null;
}

export async function persistMessageMedia(row: EventRow): Promise<HandlerResult> {
  const consumer_key = MEDIA_PERSIST_CONSUMER_KEY;
  const messageId = (row.payload.message_id as string | undefined) ?? row.entity_id;
  if (!messageId) return { consumer_key, status: "skipped", detail: "no message_id" };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("messages")
    // `channel_session_id` entra no select porque é ele que resolve QUEM baixa.
    // Sem a coluna, o worker não tem como pedir o adapter e voltaria a
    // depender de uma função fixa de um canal só.
    .select(
      "id, organization_id, conversation_id, channel_session_id, type, media_url, media_mime, media_storage_path, metadata, direction, sent_via",
    )
    .eq("id", messageId)
    .eq("organization_id", row.organization_id)
    .maybeSingle();
  if (error) return { consumer_key, status: "error", detail: error.message };

  const msg = data as MessageMediaRow | null;
  // A retenção marcou `metadata.media_status='expired'` (migration 0557): a mídia
  // foi retirada por política, nem `media_url` nem `media_storage_path` devem
  // voltar. NÃO tentar baixar de novo do provedor o que expirou (#1534). Vem
  // ANTES do `!media_url`: a poda anula a `media_url`, e depois dele esta guarda
  // nunca seria alcançada — o detalhe diria "no media_url" em vez do motivo real.
  if (msg?.metadata?.media_status === "expired") {
    return { consumer_key, status: "skipped", detail: "expired by retention" };
  }
  if (!msg?.media_url) return { consumer_key, status: "skipped", detail: "no media_url" };
  if (msg.media_storage_path) return { consumer_key, status: "skipped", detail: "already stored" };
  // Só há o que baixar do canal quando a mídia veio dele.
  if (!midiaVeioDoCanal(msg)) return { consumer_key, status: "skipped", detail: "midia_nao_veio_do_canal" };

  // `derivacao` é o item 2 da #2171: todo desfecho TERMINAL da derivação
  // grava `media_derived_status` junto do motivo, para a coluna nunca ficar
  // nula quando ninguém mais vai tentar. Sem isso "ninguém tentou" e
  // "tentou e não deu" eram o mesmo nulo — e o turno seguia com a mensagem
  // vazia.
  //
  // Devolve se a linha foi gravada. `metadata` aqui é a foto lida acima: se a
  // anonimização do contato roda entre essa leitura e esta escrita, a linha já
  // está redigida (body sentinela, metadata `{}`, mídia zerada) e regravá-la
  // devolveria o que a cascata LGPD apagou. A guarda é a mesma do
  // media-derive-worker (#1991), no próprio UPDATE — checar antes deixaria a
  // janela aberta. `isdistinct`, nunca `neq`: mídia sem legenda tem body NULL.
  const markStatus = async (
    media_status: "stored" | "failed",
    patch: Record<string, unknown> = {},
    derivacao: { status: "failed" | "skipped"; motivo: string; adiada?: true } | null = null,
  ): Promise<boolean> => {
    const metadata = {
      ...(msg.metadata ?? {}),
      media_status,
      ...(derivacao ? { media_derived_motivo: derivacao.motivo } : {}),
      ...(derivacao?.adiada ? { [CHAVE_ADIADA]: "sem_leitor" } : {}),
    };
    const { data: gravadas, error: updErr } = await admin
      .from("messages")
      .update({
        metadata,
        ...(derivacao ? { media_derived_status: derivacao.status } : {}),
        ...patch,
      })
      .eq("id", msg.id)
      .eq("organization_id", msg.organization_id)
      .filter("body", "isdistinct", MENSAGEM_REDIGIDA)
      .select("id");
    if (updErr) throw new Error(`message update failed: ${updErr.message}`);
    return (gravadas?.length ?? 0) > 0;
  };

  const isLastAttempt = row.attempts >= DRAIN_MAX_ATTEMPTS - 1;

  let media;
  try {
    // Pelo ADAPTER, não por uma função fixa. Antes esta linha era
    // `fetchWahaMedia(...)` direto: mídia recebida por qualquer outro canal
    // virava linha SEM bytes, e o atendente via "imagem" sem imagem. Medido em
    // produção: 423 persistências no canal por QR, ZERO no intermediado.
    //
    // O worker não pergunta QUAL canal é — o invariante 1 proíbe e o
    // `lint:channels` reprova. Ele pede a sessão, pede o adapter e testa a
    // presença do método.
    const { data: sessao, error: sessionErr } = await admin
      .from("channel_sessions")
      .select(`provider, ${CHANNEL_SESSION_REF_COLUMNS}`)
      .eq("organization_id", msg.organization_id)
      .eq("id", msg.channel_session_id)
      .maybeSingle();
    // Leitura que falhou não prova ausência de suporte a mídia. O catch mantém
    // as tentativas do dreno e só marca failed quando elas se esgotam.
    if (sessionErr) throw new Error(`session lookup failed: ${sessionErr.message}`);

    const adapter = getAdapter(
      ((sessao?.provider as string) ?? DEFAULT_CHANNEL_PROVIDER) as ChannelProvider,
    );
    const sessionRef = sessao ? resolveSessionRef(sessao as unknown as ChannelSessionRef) : null;
    if (!adapter.fetchInboundMedia || !sessionRef) {
      // Canal que não sabe baixar não é erro: é o estado normal de um canal sem
      // mídia de entrada. Marcar `failed` faria a Central acusar um defeito que
      // não existe.
      // `skipped` + motivo, não nulo: nada mais vai ser tentado para esta
      // linha, e a coluna não pode dizer "ainda estou esperando".
      // Escrita direta: `media_status` não muda aqui (os bytes nunca chegaram,
      // não houve defeito — é o estado normal do canal), e quem muda é só a
      // derivação, que não vai ser tentada de novo.
      const { error: updCanal } = await admin
        .from("messages")
        .update({
          media_derived_status: "skipped",
          metadata: {
            ...(msg.metadata ?? {}),
            media_derived_motivo:
              "o canal desta conversa não expõe download de mídia de entrada, então os bytes nunca vão chegar ao Storage",
          },
        })
        .eq("id", msg.id)
        .eq("organization_id", msg.organization_id)
        // Mesma guarda LGPD do `markStatus`: esta metadata também é a foto lida.
        .filter("body", "isdistinct", MENSAGEM_REDIGIDA);
      if (updCanal) throw new Error(`message update failed: ${updCanal.message}`);
      return { consumer_key, status: "skipped", detail: "canal_sem_midia_de_entrada" };
    }

    media = await adapter.fetchInboundMedia({
      organizationId: msg.organization_id,
      sessionRef,
      url: msg.media_url,
      hintMime: msg.media_mime,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (isLastAttempt) {
      logger.error("[media-persist] download failed permanently", { message_id: msg.id, detail });
      await markStatus("failed", {}, {
        status: "failed",
        motivo: `não consegui baixar a mídia em todas as tentativas: ${detail}`,
      });
    }
    return { consumer_key, status: "error", detail };
  }

  const mime = tipoCanonico(media.mime);
  const path = storagePathFor(msg.organization_id, msg.conversation_id, msg.id, mime);
  const { error: uploadErr } = await admin.storage
    .from("whatsapp-media")
    .upload(path, media.buffer, { contentType: mime, upsert: true });
  if (uploadErr) {
    if (isLastAttempt) {
      logger.error("[media-persist] upload failed permanently", {
        message_id: msg.id,
        detail: uploadErr.message,
      });
      await markStatus("failed", {}, {
        status: "failed",
        motivo: `não consegui salvar a mídia no Storage em todas as tentativas: ${uploadErr.message}`,
      });
    }
    return { consumer_key, status: "error", detail: uploadErr.message };
  }

  const gravada = await markStatus("stored", {
    media_storage_path: path,
    media_size_bytes: media.buffer.byteLength,
    media_mime: mime,
  });
  if (!gravada) {
    // A mensagem foi anonimizada enquanto a mídia descia. A cascata já apagou
    // do bucket o que existia quando ela rodou; o objeto que ACABOU de subir
    // nasceu depois e não seria alcançado por ninguém — sem esta remoção o
    // arquivo da pessoa anonimizada ficaria no Storage, órfão.
    const { error: rmErr } = await admin.storage.from("whatsapp-media").remove([path]);
    if (rmErr) {
      logger.error("[media-persist] mensagem anonimizada durante a persistência; remoção do objeto falhou", {
        message_id: msg.id,
        organization_id: msg.organization_id,
        detail: rmErr.message,
      });
    }
    return { consumer_key, status: "skipped", detail: "message_redacted" };
  }

  // Grupo nunca é derivado: a IA não serve grupos, e derivar custaria visão/
  // transcrição PAGA sem consumidor nenhum do outro lado — ninguém leria "o
  // agente não conseguiu ler o que o cliente mandou" numa conversa que a IA
  // nunca participa. A mídia FICA persistida (Storage, para quem abrir a
  // conversa na tela); só a derivação é pulada.
  const { data: conv, error: convErr } = await admin
    .from("conversations")
    .select("is_group")
    .eq("id", msg.conversation_id)
    .eq("organization_id", msg.organization_id)
    .maybeSingle();
  if (convErr) {
    // Fecha FECHADO, não aberto: sem saber se a conversa é de grupo, o erro
    // caro é pedir uma derivação PAGA (visão/transcrição) por engano numa
    // conversa de grupo — não pedir e alguém reprocessar à mão depois é o
    // lado barato de errar. A mídia já está `stored`; só a derivação fica de
    // fora desta rodada.
    logger.warn("[media-persist] leitura de conversations.is_group falhou — derivação NÃO pedida", {
      organization_id: msg.organization_id,
      conversation_id: msg.conversation_id,
      detail: convErr.message,
    });
    await markStatus("stored", {}, {
      status: "failed",
      motivo: `não consegui verificar se a conversa é de grupo, então a derivação não foi pedida: ${convErr.message}`,
    });
    return { consumer_key, status: "ok" };
  }
  const isGroup = Boolean((conv as { is_group?: boolean | null } | null)?.is_group);

  // Histórico importado (#999) é guardado para análise de atendimento depois:
  // sem transcrição nem visão automática, que são pagas e responderiam a conversa
  // de meses atrás. A chave é texto 'true' (contrato da 0760).
  const historicoImportado = msg.metadata?.historico_importado === "true";

  // FOTO SÓ PASSA PELA VISÃO QUANDO ALGUÉM DA EMPRESA VAI LER A DESCRIÇÃO
  // (`MEDIA_VISION_WITHOUT_READER=defer`, o padrão; a válvula `always` nem chega
  // a perguntar). Quem lê a descrição de foto são IAs e integrações — o atendente
  // vê a própria foto —, e o agente só conta com "ver as fotos" ligado (9108). Sem leitor, a foto fica `skipped` (terminal: o dreno não
  // espera por ela) com a marca que o dreno e o cron `media-leitura-adiada` usam
  // para reabri-la quando aparecer quem leia. Só foto: o áudio o humano lê na
  // Inbox, o PDF é extraído sem IA, e o vídeo já é pulado sem custo quando
  // nenhum agente o lê (media-derive-worker).
  //
  // Toda dúvida DERIVA: a pergunta ao banco que falha, e também a gravação da
  // própria trava — o `media_storage_path` já está gravado, uma nova tentativa
  // cairia em "already stored", e a derivação nunca mais seria pedida.
  if (!isGroup && !historicoImportado && msg.type === "image" && (await semLeitor(msg))) {
    try {
      const gravou = await markStatus("stored", {}, { status: "skipped", motivo: MOTIVO_SEM_LEITOR, adiada: true });
      return gravou
        ? { consumer_key, status: "ok", detail: "leitura_adiada_sem_leitor" }
        : { consumer_key, status: "skipped", detail: "message_redacted" };
    } catch (err) {
      logger.warn("[media-persist] não consegui adiar a leitura da foto — pedindo a derivação", {
        message_id: msg.id,
        detail: String(err).slice(0, 160),
      });
    }
  }

  if (!isGroup && !historicoImportado) {
    // Dispara a derivação textual (Onda 3) — fire-and-forget, mesmo padrão do
    // resto do repo: falha de emit não reverte a persistência já concluída.
    const { error: emitErr } = await admin.rpc("emit_event" as never, {
      p_event_type: "media.derive_requested",
      p_entity_kind: "message",
      p_entity_id: msg.id,
      p_payload: { message_id: msg.id },
      p_metadata: { source: "media_persist" },
      p_organization_id: msg.organization_id,
    } as never);
    if (emitErr) {
      logger.warn("[media-persist] emit_event failed (non-blocking)", { message_id: msg.id, detail: emitErr.message });
      // O evento NÃO saiu: ninguém vai pedir a derivação, e deixar a coluna
      // nula aqui é o mesmo silêncio do resto da #2171.
      await markStatus("stored", {}, {
        status: "failed",
        motivo: `não consegui pedir a derivação textual da mídia: ${emitErr.message}`,
      });
    }
  }

  return { consumer_key, status: "ok" };
}

/** A empresa NÃO tem quem leia a descrição? Knob desligado ou dúvida = tem (deriva). */
async function semLeitor(msg: MessageMediaRow): Promise<boolean> {
  if (!adiarSemLeitorLigado(env.MEDIA_VISION_WITHOUT_READER)) return false;
  try {
    return !(await haLeitorDaDescricao(getRequestPool(), msg.organization_id));
  } catch (err) {
    logger.warn("[media-persist] não consegui saber se a empresa lê a descrição — pedindo a derivação", {
      message_id: msg.id,
      detail: String(err).slice(0, 160),
    });
    return false;
  }
}
