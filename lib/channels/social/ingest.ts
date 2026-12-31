import type { SupabaseClient } from "@supabase/supabase-js";
import { parseSocialMessage } from "./parser";
import { ingestZernioInbound, contatoDaRedeSocial } from "../zernio/ingest";
import { ehCanalDeConversa } from "../canais-de-conversa";
import { marcarConversaComMensagem } from "../marcar-conversa";
import { PAPEL_MINIMO_DA_PUBLICACAO_PUBLICA } from "./publicacao-publica";
import {
  carregarCanalDoYoutube,
  lerComentariosDoVideo,
  type Buscador,
  type CanalDoYoutube,
  type ComentarioDoYoutube,
} from "./youtube/comentarios";

/** Verify the account from the tenant-owned session before any message effects. */
export async function ingestSocialInbound(
  db: SupabaseClient,
  org: string,
  sessionId: string,
  payload: unknown,
) {
  const { data: session, error } = await db
    .from("channel_sessions")
    .select("zernio_account_id, metadata")
    .eq("organization_id", org)
    .eq("id", sessionId)
    .eq("provider", "zernio_social")
    .is("archived_at", null)
    .maybeSingle();
  if (error) throw new Error("social_session_lookup_failed");
  if (!session) return { status: "ignored", reason: "canal_desconhecido" };
  const platform = (session.metadata as Record<string, unknown>)?.social_platform;
  if (typeof platform !== "string") throw new Error("social_platform_missing");
  const message = parseSocialMessage(payload, session.zernio_account_id as string, platform);
  if (!message) return { status: "ignored", reason: "evento_de_outra_conta_ou_sem_interesse" };
  return ingestZernioInbound(db, {
    organizationId: org,
    channelSessionId: sessionId,
    payload,
    socialMessage: message,
  });
}

/** Subscription delivery is account-wide at the provider. Do not archive other profiles' payloads. */
export async function socialPayloadBelongsToSession(
  db: SupabaseClient,
  org: string,
  sessionId: string,
  raw: string,
): Promise<boolean> {
  const { data, error } = await db
    .from("channel_sessions")
    .select("zernio_account_id, metadata")
    .eq("organization_id", org)
    .eq("id", sessionId)
    .eq("provider", "zernio_social")
    .is("archived_at", null)
    .maybeSingle();
  if (error) throw new Error("social_session_lookup_failed");
  if (!data) return false;
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!payload || typeof payload !== "object") return false;
  const account = (payload as Record<string, unknown>).account;
  if (!account || typeof account !== "object") return false;
  const observed = account as Record<string, unknown>;
  return (
    observed.id === data.zernio_account_id &&
    observed.platform === (data.metadata as Record<string, unknown>)?.social_platform
  );
}

/** Falha ao gravar a conversa/mensagem do comentário — o motivo fica no nome. */
export class FalhaAoGravarConversaDeComentario extends Error {
  constructor(motivo: string) {
    super(motivo);
    this.name = "FalhaAoGravarConversaDeComentario";
  }
}

export interface PedidoDeIngestaoDeComentarios {
  organizationId: string;
  sessaoId: string;
  videoId: string;
  /** Só para teste/instalação que injeta a chave; o padrão lê o ambiente. */
  chaveDaApi?: string;
  buscar?: Buscador;
  /** Relógio injetável do teste; em produção é o instante da gravação. */
  agora?: string;
}

export interface ComentarioIngerido {
  comentarioId: string;
  conversaId: string;
  mensagemId: string | null;
  novo: boolean;
}

export interface ResultadoDaLeituraDeComentarios {
  status: "lido";
  videoId: string;
  total: number;
  novas: number;
  duplicadas: number;
  proximoToken: string | null;
  comentarios: ComentarioIngerido[];
}

/**
 * COMENTÁRIO LIDO DO YOUTUBE VIRA CONVERSA NA INBOX (#5756, item 1).
 *
 * O canal `youtube` nasce só para ler comentário público. Até aqui a leitura
 * devolvia mensagens no formato interno e ninguém as gravava — a tela prometia
 * uma caixa de entrada que nunca recebia nada. Este é o consumidor que fecha o
 * caminho: cada comentário do vídeo vira contato do autor, conversa do canal e
 * mensagem de entrada, com três decisões do desenho social gravadas no mesmo
 * lugar:
 *
 * - `conversations.channel = 'youtube'` (e não o `whatsapp` provisório que a
 *   função de upsert grava), para a Inbox saber de que canal é a conversa;
 * - `bot_silenced_until = 'infinity'` — a IA nasce DESLIGADA em comentário,
 *   pelo mesmo silêncio durável que o botão de pausar usa;
 * - `metadata.publicacao_publica_minima = 'manager'` — o desenho registrado
 *   diz que publicar em público fica com gerente para cima. A regra é aplicada
 *   por `publicacao-publica.ts`; o transporte da resposta pública ainda não
 *   existe nesta fatia.
 *
 * A idempotência é a mesma do webhook social: `messages(organization_id,
 * external_id)` único. Reler o mesmo vídeo não duplica conversa nem mensagem;
 * o comentário que já existia volta como `duplicada`.
 */
export async function ingerirComentariosDoVideo(
  db: SupabaseClient,
  pedido: PedidoDeIngestaoDeComentarios,
): Promise<ResultadoDaLeituraDeComentarios> {
  if (!ehCanalDeConversa("youtube")) {
    throw new FalhaAoGravarConversaDeComentario(
      "O canal youtube não está declarado como canal de conversa. A migration do canal precisa rodar antes de gravar comentários na Inbox.",
    );
  }
  const canal = await carregarCanalDoYoutube(db, {
    organizationId: pedido.organizationId,
    sessaoId: pedido.sessaoId,
  });
  const pagina = await lerComentariosDoVideo({
    organizationId: pedido.organizationId,
    canal,
    videoId: pedido.videoId,
    ...(pedido.chaveDaApi !== undefined ? { chaveDaApi: pedido.chaveDaApi } : {}),
    ...(pedido.buscar ? { buscar: pedido.buscar } : {}),
  });
  const comentarios: ComentarioIngerido[] = [];
  for (const comentario of pagina.comentarios) {
    comentarios.push(await gravarComentarioComoConversa(db, canal, comentario, pedido.agora));
  }
  const novas = comentarios.filter((c) => c.novo).length;
  return {
    status: "lido",
    videoId: pagina.videoId,
    total: comentarios.length,
    novas,
    duplicadas: comentarios.length - novas,
    proximoToken: pagina.proximoToken,
    comentarios,
  };
}

async function gravarComentarioComoConversa(
  db: SupabaseClient,
  canal: CanalDoYoutube,
  comentario: ComentarioDoYoutube,
  agora: string | undefined,
): Promise<ComentarioIngerido> {
  const identity = `${comentario.platform}:${comentario.accountId}:${comentario.participantId}`;
  const contatoId = await contatoDaRedeSocial(
    db,
    canal.organizationId,
    identity,
    comentario.autor.nome,
    comentario,
  );

  const { data: conversaId, error: erroConversa } = await db.rpc(
    "fn_upsert_wa_conversation" as never,
    {
      p_org: canal.organizationId,
      p_contact: contatoId,
      p_session: canal.sessaoId,
    } as never,
  );
  if (erroConversa || typeof conversaId !== "string" || conversaId === "") {
    throw new FalhaAoGravarConversaDeComentario(
      "Não foi possível abrir a conversa do comentário na Inbox.",
    );
  }

  // O upsert acima devolve a conversa daquele contato naquela sessão, mas cria
  // com o canal provisório `whatsapp` e sem metadata de comentário. A correção
  // é atômica (`fn_conversation_patch`, migration 9716): canal, thread do
  // vídeo, silêncio durável da IA e a marca do comentário entram juntos.
  const { error: erroPatch } = await db.rpc("fn_conversation_patch" as never, {
    p_organization_id: canal.organizationId,
    p_conversation_id: conversaId,
    p_columns: {
      channel: "youtube",
      provider_conversation_id: comentario.conversationId,
      bot_silenced_until: "infinity",
    },
    p_metadata_set: {
      origem_da_conversa: "comentario_do_youtube",
      publicacao_publica_minima: PAPEL_MINIMO_DA_PUBLICACAO_PUBLICA,
      comentarios_do_youtube: {
        video_id: comentario.videoId,
        comentario_id: comentario.comentarioId,
        thread_id: comentario.conversationId,
        autor_id: comentario.autor.id,
        publicado_em: comentario.sentAt,
      },
    },
    p_metadata_remove: [],
  } as never);
  if (erroPatch) {
    throw new FalhaAoGravarConversaDeComentario(
      "Não foi possível marcar a conversa como comentário do YouTube.",
    );
  }

  const publicadoEm = comentario.sentAt;
  const gravadoEm = agora ?? new Date().toISOString();
  const { data: mensagem, error: erroMensagem } = await db
    .from("messages")
    .insert({
      organization_id: canal.organizationId,
      conversation_id: conversaId,
      contact_id: contatoId,
      channel_session_id: canal.sessaoId,
      external_id: comentario.externalId,
      direction: "inbound",
      sent_via: "external_device",
      status: "delivered",
      type: "text",
      body: comentario.text ?? "",
      sent_at: publicadoEm,
      metadata: {
        comentario_do_youtube: {
          video_id: comentario.videoId,
          comentario_id: comentario.comentarioId,
          thread_id: comentario.conversationId,
          autor_id: comentario.autor.id,
          autor_nome: comentario.autor.nome,
          publicado_em: publicadoEm,
        },
      },
    })
    .select("id")
    .maybeSingle();

  if (erroMensagem?.code === "23505") {
    return { comentarioId: comentario.comentarioId, conversaId, mensagemId: null, novo: false };
  }
  if (erroMensagem || !mensagem) {
    throw new FalhaAoGravarConversaDeComentario(
      "O comentário foi lido, mas não foi possível gravá-lo como mensagem na Inbox.",
    );
  }

  await marcarConversaComMensagem(db, {
    organizationId: canal.organizationId,
    conversationId: conversaId,
    direction: "inbound",
    preview: (comentario.text ?? "").slice(0, 500),
    at: publicadoEm ?? gravadoEm,
    canal: "youtube",
  });

  return {
    comentarioId: comentario.comentarioId,
    conversaId,
    mensagemId: mensagem.id as string,
    novo: true,
  };
}
