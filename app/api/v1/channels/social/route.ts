import { randomUUID } from "node:crypto";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { mfaEmDivida } from "@/lib/auth/server";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";
import { traduzirLimiteDoPlano } from "@/lib/cobranca/limites";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import {
  SOCIAL_NETWORKS,
  SOCIAL_PROVIDER_LABEL,
  inboxSupported,
  leComentarios,
} from "@/lib/channels/social/catalog";
import { listSocialAccounts, socialRequest, SocialError } from "@/lib/channels/social/client";
import {
  estadoDosWebhooksSociais,
  type EstadoDoWebhook,
} from "@/lib/channels/social/estado-do-webhook";
import {
  readSocialIntegration,
  configureSocialIntegration,
  desvincularPerfilSocial,
  socialChannels,
  connectSocialInbox,
  disconnectSocialAccount,
  ressincronizarAssinaturaSocial,
} from "@/lib/channels/social/store";
import {
  FalhaAoGravarConversaDeComentario,
  ingerirComentariosDoVideo,
} from "@/lib/channels/social/ingest";
import {
  CanalDoYoutubeAusente,
  ComentariosForaDoEscopo,
  FalhaAoLerComentariosDoYoutube,
  extrairIdDoVideoDoYoutube,
} from "@/lib/channels/social/youtube/comentarios";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("profiles"), api_key: z.string().min(8).max(500) }).strict(),
  z
    .object({
      action: z.literal("configure"),
      api_key: z.string().min(8).max(500),
      profile_id: z.string().regex(/^[a-f0-9]{24}$/),
    })
    .strict(),
  z
    .object({
      action: z.literal("authorize"),
      platform: z.string().refine((p) => SOCIAL_NETWORKS.some((n) => n.id === p)),
    })
    .strict(),
  z.object({ action: z.literal("inbox"), account_id: z.string().regex(/^[a-f0-9]{24}$/) }).strict(),
  // Lê os comentários de UM vídeo do canal de comentários do YouTube e grava
  // cada um como conversa na Inbox (#5756). Aceita o id ou o link copiado.
  z
    .object({
      action: z.literal("comments"),
      account_id: z.string().regex(/^[a-f0-9]{24}$/),
      video_id: z.string().trim().min(1).max(500),
    })
    .strict(),
  // Ressincroniza a URL da assinatura de webhook pela origem atual, sem arquivar
  // o canal nem criar um novo (#2863). Mesmo account_id das demais ações.
  z.object({ action: z.literal("resync"), account_id: z.string().regex(/^[a-f0-9]{24}$/) }).strict(),
  z
    .object({ action: z.literal("health"), account_id: z.string().regex(/^[a-f0-9]{24}$/) })
    .strict(),
  z
    .object({
      action: z.literal("disconnect"),
      account_id: z.string().regex(/^[a-f0-9]{24}$/),
      remove_account: z.boolean(),
    })
    .strict(),
  z.object({ action: z.literal("unlink") }).strict(),
]);
function publicBase(): string {
  const url = new URL(env.NEXT_PUBLIC_APP_URL);
  if (url.protocol !== "https:" || url.hostname === "placeholder.invalid")
    throw new SocialError("Configure o endereço público da instalação.", 422);
  return url.origin;
}
/**
 * O endereço público para COMPARAR o webhook, sem derrubar o GET quando ele
 * ainda não está configurado (dev, e2e, instalação sem `DOMAIN`).
 *
 * `publicBase()` é a régua da ação (recusa 422); o aviso de desalinhamento não
 * pode ser a razão de a lista não abrir — sem endereço não há o que comparar.
 */
function basePublicaParaAviso(): string | null {
  try {
    return publicBase();
  } catch {
    return null;
  }
}
/**
 * Anexa o estado do webhook e o status EFETIVO ao canal.
 *
 * `status` continua sendo a coluna do banco — é ela que as ações da tela leem e
 * que decide o envio. `status_efetivo` é o que o cartão mostra: quando a
 * assinatura está no domínio antigo (ou ausente), ele deixa de dizer `WORKING`.
 */
function comAvisoDoWebhook<T extends { status: string }>(
  canal: T | null,
  estado?: EstadoDoWebhook,
) {
  if (!canal) return null;
  return {
    ...canal,
    status_efetivo:
      !estado || estado.status === "alinhado" ? canal.status : estado.status.toUpperCase(),
    webhook: estado ?? null,
  };
}
function failure(error: unknown, requestId: string) {
  return fail(
    "social_unavailable",
    error instanceof SocialError
      ? error.message
      : "Não foi possível concluir a operação nas redes sociais. Tente novamente.",
    error instanceof SocialError ? error.status : 502,
    { requestId, headers },
  );
}
export async function GET() {
  const requestId = randomUUID();
  const auth = await requireRole("admin", { area: "canais", requestId, resource: "social_connections" });
  if (!auth.ok) return auth.response;
  try {
    const db = createAdminClient();
    const config = await readSocialIntegration(db, auth.org.orgId);
    const channels = await socialChannels(db, auth.org.orgId);
    const base = basePublicaParaAviso();
    const estadosDoWebhook = base
      ? await estadoDosWebhooksSociais(db, auth.org.orgId, base)
      : new Map<string, EstadoDoWebhook>();
    const accounts = config ? await listSocialAccounts(config.key, config.profileId) : [];
    const contaNoPerfil = new Set(accounts.map((a) => a._id));
    // Sem integração não há perfil para comparar: tudo órfão seria ruído, e a
    // tela de vincular já cobre esse estado. A lista só existe com perfil.
    const orfaos = config
      ? channels.filter((c) => !contaNoPerfil.has(c.accountId))
      : [];
    return ok(
      {
        label: SOCIAL_PROVIDER_LABEL,
        configured: !!config,
        profile_id: config?.profileId ?? null,
        networks: SOCIAL_NETWORKS,
        accounts: accounts
          .filter((a) => SOCIAL_NETWORKS.some((n) => n.id === a.platform))
          .map((a) => ({
            id: a._id,
            platform: a.platform,
            username: a.username ?? a.displayName ?? a._id,
            display_name: a.displayName,
            active: a.isActive,
            inbox_supported: inboxSupported(a.platform),
            // Rede que só LÊ comentário (YouTube): o cartão oferece conectar o
            // canal, e não "receber no atendimento".
            comentarios_supported: leComentarios(a.platform),
            channel: (() => {
              const canal = channels.find((c) => c.accountId === a._id) ?? null;
              if (!canal) return null;
              const deComentarios = canal.metadata?.canal_de_comentarios === true;
              // Canal de comentário não assina webhook: cobrar assinatura dele
              // seria acusar um defeito que não existe.
              const comAviso = comAvisoDoWebhook(
                canal,
                deComentarios ? undefined : estadosDoWebhook.get(canal.id),
              );
              return comAviso ? { ...comAviso, canal_de_comentarios: deComentarios } : null;
            })(),
          })),
        // Canal ativo cuja conta saiu do perfil (removida e recriada no
        // provedor, ou perfil trocado por fora): a faixa do topo o lê e o
        // cartão mostra o novo — sem esta lista a linha é inalcançável e a
        // faixa é eterna. A exclusão usa a ação disconnect (sem remover a
        // conta): apaga a assinatura no provedor, arquiva e fecha os avisos.
        orphaned_channels: orfaos.map((c) => ({
            channel_id: c.id,
            account_id: c.accountId,
            display_name: c.display_name,
            status: c.status,
          })),
      },
      { requestId, headers },
    );
  } catch (error) {
    return failure(error, requestId);
  }
}
export async function POST(req: Request) {
  const requestId = randomUUID();
  const support = await requireSupportWrite();
  if (support) return support;
  const auth = await requireRole("admin", { area: "canais", requestId, resource: "social_connections" });
  if (!auth.ok) return auth.response;
  if (await mfaEmDivida())
    return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, {
      requestId,
      headers,
    });
  const parsed = inputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_error", "Confira os dados da conexão.", 400, { requestId, headers });
  const limit = await checkRateLimit(`social-connect:${auth.org.orgId}`, 20, 60);
  if (!limit.allowed)
    return fail("rate_limited", "Aguarde um minuto antes de tentar novamente.", 429, {
      requestId,
      headers: { ...headers, "Retry-After": "60" },
    });
  const body = parsed.data;
  const db = createAdminClient();
  try {
    let result: unknown;
    if (body.action === "profiles") {
      const profiles = z
        .object({ profiles: z.array(z.object({ _id: z.string(), name: z.string() })) })
        .parse(await socialRequest(body.api_key, "profiles"));
      return ok(
        { profiles: profiles.profiles.map((p) => ({ id: p._id, name: p.name })) },
        { requestId, headers },
      );
    } else if (body.action === "configure") {
      await configureSocialIntegration(db, auth.org.orgId, body.api_key, body.profile_id);
      result = { configured: true };
    } else if (body.action === "inbox") {
      result = await connectSocialInbox(db, auth.org.orgId, body.account_id, publicBase());
    } else if (body.action === "comments") {
      const videoId = extrairIdDoVideoDoYoutube(body.video_id);
      if (!videoId)
        throw new SocialError(
          "O link ou id do vídeo do YouTube não é válido. Cole o endereço do vídeo ou os 11 caracteres do id.",
          422,
        );
      const canais = await socialChannels(db, auth.org.orgId);
      const canal = canais.find((c) => c.accountId === body.account_id);
      if (
        !canal ||
        canal.metadata?.social_platform !== "youtube" ||
        canal.metadata?.canal_de_comentarios !== true
      )
        throw new SocialError(
          "Este canal não é um canal de comentários do YouTube conectado. Conecte o canal para comentários em Redes sociais.",
          422,
        );
      try {
        result = await ingerirComentariosDoVideo(db, {
          organizationId: auth.org.orgId,
          sessaoId: canal.id,
          videoId,
        });
      } catch (error) {
        if (
          error instanceof CanalDoYoutubeAusente ||
          error instanceof FalhaAoLerComentariosDoYoutube ||
          error instanceof FalhaAoGravarConversaDeComentario ||
          error instanceof ComentariosForaDoEscopo
        )
          throw new SocialError(error.message, 422);
        throw error;
      }
    } else if (body.action === "resync") {
      result = await ressincronizarAssinaturaSocial(
        db,
        auth.org.orgId,
        body.account_id,
        publicBase(),
      );
    } else if (body.action === "disconnect") {
      result = await disconnectSocialAccount(
        db,
        auth.org.orgId,
        body.account_id,
        body.remove_account,
      );
    } else if (body.action === "unlink") {
      result = await desvincularPerfilSocial(db, auth.org.orgId);
    } else {
      const config = await readSocialIntegration(db, auth.org.orgId);
      if (!config) throw new SocialError("Configure a integração primeiro.", 422);
      if (body.action === "health") {
        const accounts = await listSocialAccounts(config.key, config.profileId);
        if (!accounts.some((a) => a._id === body.account_id))
          throw new SocialError("Conta não encontrada neste perfil.", 404);
        const health = z
          .object({
            status: z.string(),
            permissions: z
              .object({
                canPost: z.boolean().optional(),
                missingRequired: z.array(z.string()).optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough()
          .parse(await socialRequest(config.key, `accounts/${body.account_id}/health`));
        return ok(
          {
            status: health.status,
            can_post: health.permissions?.canPost ?? null,
            missing_permissions: health.permissions?.missingRequired ?? [],
          },
          { requestId, headers },
        );
      }
      const query = new URLSearchParams({
        profileId: config.profileId,
        redirect_url: `${publicBase()}/auth/social-return`,
      });
      const connection = z
        .object({ authUrl: z.url() })
        .parse(await socialRequest(config.key, `connect/${body.platform}?${query}`));
      const url = new URL(connection.authUrl);
      if (url.protocol !== "https:" || url.username || url.password)
        throw new SocialError("Endereço de autorização inválido.");
      result = { auth_url: url.toString() };
    }
    void audit({
      action:
        body.action === "disconnect"
          ? "channel.social_disconnected"
          : body.action === "unlink"
            ? "channel.social_desvinculado"
            : body.action === "resync"
              ? "channel.social_webhook_ressincronizado"
              : body.action === "comments"
                ? "channel.social_comments_read"
                : "channel.social_configured",
      organizationId: auth.org.orgId,
      actorUserId: auth.user.id,
      resourceType: "social_connections",
      requestId,
      metadata: {
        operation: body.action,
        ...(body.action === "disconnect" ||
        body.action === "unlink" ||
        body.action === "resync" ||
        body.action === "comments"
          ? { ...(result as object) }
          : {}),
        ...(body.action === "disconnect" ? { account_id: body.account_id } : {}),
        ...(body.action === "comments"
          ? { account_id: body.account_id, video_id: body.video_id }
          : {}),
      },
    });
    return ok(result, { requestId, headers });
  } catch (error) {
    const limite = traduzirLimiteDoPlano(error, auth.user.idioma);
    if (limite)
      return fail(limite.code, limite.message, 409, { requestId, headers, details: limite.details });
    return failure(error, requestId);
  }
}
