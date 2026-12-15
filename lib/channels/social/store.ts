import type { SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { encryptWebhookSecret, decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { metadataInicialDoCanal } from "@/lib/ai/elegibilidade/pre-go-live";
import { lerLimiteEstourado } from "@/lib/cobranca/limites";
import { fecharAvisoDePausaDoCanalArquivado } from "@/lib/channels/central-de-pausa";
import { resolverSaudeDaConexaoRemovida } from "@/lib/channels/health";
import { logger } from "@/lib/logger";
import { EVENTO_DE_COMENTARIO } from "../zernio/comentario";
import { inboxSupported, leComentarios, SOCIAL_PROVIDER } from "./catalog";
import { listSocialAccounts, socialRequest, SocialError } from "./client";
import { identidadeDoCanalSocial } from "./youtube/identidade";

export async function readSocialIntegration(db: SupabaseClient, org: string) {
  const { data, error } = await db
    .from("channel_integrations")
    .select("profile_id, credential_encrypted")
    .eq("organization_id", org)
    .maybeSingle();
  if (error) throw new SocialError("Não foi possível ler a integração.", 500);
  if (!data) return null;
  const key = await decryptWebhookSecret(db, data.credential_encrypted as string);
  if (!key)
    throw new SocialError(
      "A credencial não pôde ser aberta. Configure a integração novamente.",
      422,
    );
  return { profileId: data.profile_id as string, key };
}
/**
 * Salva a chave do perfil e ressincroniza a cópia por canal (spec 22, D1).
 *
 * O update abaixo NÃO filtra arquivamento de propósito: ele alcança ativas E
 * arquivadas, porque a arquivada pode voltar e uma cópia velha nela é a
 * divergência que prende a faixa. Travado por `sincronia.test.ts`.
 */
export async function configureSocialIntegration(
  db: SupabaseClient,
  org: string,
  key: string,
  profileId: string,
) {
  const profiles = z
    .object({ profiles: z.array(z.object({ _id: z.string() })) })
    .parse(await socialRequest(key, "profiles"));
  if (!profiles.profiles.some((p) => p._id === profileId))
    throw new SocialError("Perfil não encontrado para esta chave.", 422);
  const { data: existing, error: readError } = await db
    .from("channel_integrations")
    .select("profile_id")
    .eq("organization_id", org)
    .maybeSingle();
  if (readError) throw new SocialError("Não foi possível ler a configuração atual.", 500);
  if (existing && existing.profile_id !== profileId)
    throw new SocialError(
      "Este CRM já está vinculado a outro perfil. Preserve as conexões existentes.",
      409,
    );
  const encrypted = await encryptWebhookSecret(db, key);
  if (!encrypted) throw new SocialError("Cifra indisponível; a chave não foi gravada.", 422);
  const { error } = await db.from("channel_integrations").upsert({
    organization_id: org,
    profile_id: profileId,
    credential_encrypted: encrypted,
    updated_at: new Date().toISOString(),
  });
  if (error) throw new SocialError("Não foi possível salvar a integração.", 500);
  const { error: channelError } = await db
    .from("channel_sessions")
    .update({ zernio_token_encrypted: encrypted })
    .eq("organization_id", org)
    .eq("provider", SOCIAL_PROVIDER);
  if (channelError)
    throw new SocialError(
      "Credencial salva; não foi possível atualizar os canais. Salve novamente.",
      500,
    );
}
/**
 * Desvincula o perfil social da organização (spec 22, D2).
 *
 * Apaga `channel_integrations` e NADA mais: se existir canal social ativo
 * (não arquivado), recusa com 409 e nomeia a saída — arquivar ou excluir os
 * canais antes. Nunca arquiva sozinho. Os avisos de saúde das sessões sociais
 * são fechados em best-effort, no mesmo contrato de `channel-sessions/[id]`.
 */
export async function desvincularPerfilSocial(db: SupabaseClient, org: string) {
  const ativos = await socialChannels(db, org);
  if (ativos.length > 0)
    throw new SocialError(
      "Há canais sociais ativos. Arquive ou exclua os canais antes de desvincular o perfil.",
      409,
    );
  const { data: removida, error: deleteError } = await db
    .from("channel_integrations")
    .delete()
    .eq("organization_id", org)
    .select("organization_id")
    .maybeSingle();
  if (deleteError) throw new SocialError("Não foi possível desvincular o perfil.", 500);
  if (!removida) throw new SocialError("Nenhum perfil vinculado para desvincular.", 404);
  let avisosFechados: "resolvido" | "sem_mudanca" | "falhou" = "sem_mudanca";
  try {
    const { data: sessoes, error: sessoesError } = await db
      .from("channel_sessions")
      .select("id")
      .eq("organization_id", org)
      .eq("provider", SOCIAL_PROVIDER);
    if (sessoesError) throw sessoesError;
    let fechou = false;
    for (const sessao of (sessoes ?? []) as { id: string }[]) {
      const estado = await resolverSaudeDaConexaoRemovida(db, {
        id: sessao.id,
        organization_id: org,
        status: "STOPPED",
      });
      if (estado === "resolvido") fechou = true;
    }
    if (fechou) avisosFechados = "resolvido";
  } catch (err) {
    avisosFechados = "falhou";
    logger.warn("Falha ao fechar os avisos das conexões sociais desvinculadas", {
      organization_id: org,
      erro: err instanceof Error ? err.message : String(err),
    });
  }
  return { desvinculado: true as const, avisos_fechados: avisosFechados };
}
export async function socialChannels(db: SupabaseClient, org: string) {
  const { data, error } = await db
    .from("channel_sessions")
    .select("id, zernio_account_id, display_name, status, metadata, updated_at")
    .eq("organization_id", org)
    .eq("provider", SOCIAL_PROVIDER)
    .is("archived_at", null);
  if (error) throw new SocialError("Não foi possível ler os canais sociais.", 500);
  return (data ?? []).map((row) => ({
    id: row.id as string,
    updated_at: row.updated_at as string,
    accountId: row.zernio_account_id as string,
    display_name: row.display_name as string | null,
    status: row.status as string,
    metadata: row.metadata as Record<string, unknown>,
  }));
}
/**
 * Os eventos que a assinatura de cada canal social recebe. O comentário de post
 * (`comment.received`, #6283) entra para a automação de comentário (#4075,
 * #6281): sem ele na assinatura, o provedor nunca entrega o evento e a regra não
 * dispara numa conta real.
 */
export const EVENTOS_DO_WEBHOOK_SOCIAL = [
  "message.received",
  "message.sent",
  "message.delivered",
  "message.read",
  "message.failed",
  EVENTO_DE_COMENTARIO,
] as const;

/**
 * A assinatura deste canal já foi criada com a lista atual? Só o CRM sabe: a
 * listagem `webhooks/settings` não prova quais eventos uma assinatura tem (o
 * repo só lê `_id`, `url` e `isActive` dela), então a marca é a que o próprio
 * CRM gravou ao criar. Ausente = assinatura anterior ao #6283.
 */
function assinaturaTemOsEventos(metadata: Record<string, unknown> | null | undefined): boolean {
  const gravados = metadata?.social_webhook_events;
  return Array.isArray(gravados) && EVENTOS_DO_WEBHOOK_SOCIAL.every((e) => gravados.includes(e));
}

async function criarAssinatura(key: string, w: { name: string; url: string; secret: string }) {
  return z
    .object({ webhook: z.object({ _id: z.string() }) })
    .parse(
      await socialRequest(key, "webhooks/settings", {
        ...w,
        events: [...EVENTOS_DO_WEBHOOK_SOCIAL],
        isActive: true,
      }),
    ).webhook._id;
}
export async function connectSocialInbox(
  db: SupabaseClient,
  org: string,
  accountId: string,
  publicBase: string,
) {
  const integration = await readSocialIntegration(db, org);
  if (!integration) throw new SocialError("Configure a integração primeiro.", 422);
  const accounts = await listSocialAccounts(integration.key, integration.profileId);
  const account = accounts.find((a) => a._id === accountId);
  if (!account || !account.isActive)
    throw new SocialError("Conta ausente ou desconectada neste perfil.", 422);
  if (!inboxSupported(account.platform) && !leComentarios(account.platform))
    throw new SocialError("O atendimento desta rede ainda não está disponível no CRM.", 422);
  // A identidade do canal é derivada ANTES de qualquer escrita: rede que exige
  // a chave e não a tem (conta sem id no provedor, id fora da forma) recusa
  // aqui, em vez de criar sessão que a leitura recusaria depois — longe de quem
  // podia corrigir. Ver `./youtube/identidade.ts`.
  const identidade = identidadeDoCanalSocial(account);
  /**
   * Rede com leitura de comentário e SEM atendimento: o canal nasce para ler
   * conversa pública, não para receber mensagem direta. Não assina webhook.
   */
  const somenteLeitura = !inboxSupported(account.platform);
  const existing = (await socialChannels(db, org)).find((c) => c.accountId === accountId);
  // `already_connected` só quando não há o que reparar. Sessão antiga de antes
  // da identidade existir (metadata só com `social_platform`) cai no caminho de
  // baixo e é consertada pela MESMA escrita — não há segundo caminho.
  const identidadeGravada = Object.entries(identidade).every(
    ([chave, valor]) => existing?.metadata?.[chave] === valor,
  );
  if (existing?.metadata.social_webhook_id && existing.status === "WORKING" && identidadeGravada)
    return { channel_id: existing.id, already_connected: true };
  if (somenteLeitura) {
    const metadata = {
      ...(existing?.metadata ?? metadataInicialDoCanal()),
      social_platform: account.platform,
      ...identidade,
      // Marca o canal como de COMENTÁRIO: a tela mostra o cartão certo, a
      // conferência de webhook não cobra assinatura, e o seletor de canal de
      // agente não o oferece como destino de mensagem (`lib/channels/selectable.ts`).
      canal_de_comentarios: true,
    };
    let channelId = existing?.id;
    if (!channelId) {
      const { data, error } = await db
        .from("channel_sessions")
        .insert({
          organization_id: org,
          provider: SOCIAL_PROVIDER,
          zernio_account_id: accountId,
          // `zernio_token_encrypted` fica nulo: este canal não envia pelo
          // provedor — a leitura de comentário usa a chave da API do YouTube.
          // Sem webhook não há segredo de assinatura a guardar; a coluna é NOT
          // NULL, e o byte zero é o mesmo "sem segredo" do canal de voz.
          webhook_secret_encrypted: Buffer.from([0]),
          display_name: `${account.platform} · ${account.username ?? account.displayName ?? accountId}`,
          status: "WORKING",
          metadata,
        })
        .select("id")
        .single();
      // Limite de canais do plano (spec cobrança §5): sobe CRU para a rota dizer o número.
      if (lerLimiteEstourado(error)) throw error;
      if (error || !data)
        throw new SocialError(
          "Não foi possível criar o canal. Atualize a lista antes de tentar novamente.",
          409,
        );
      channelId = data.id as string;
    } else {
      const { error } = await db
        .from("channel_sessions")
        .update({ status: "WORKING", metadata })
        .eq("organization_id", org)
        .eq("id", channelId);
      if (error) throw new SocialError("Não foi possível atualizar o canal. Tente novamente.", 500);
    }
    return { channel_id: channelId, already_connected: !!existing };
  }
  let token = randomBytes(24).toString("hex");
  let secret = randomBytes(32).toString("hex");
  if (existing) {
    // A compare-and-swap lease prevents concurrent retries from creating two subscriptions.
    if (existing.status === "STARTING" && Date.now() - Date.parse(existing.updated_at) < 90_000)
      throw new SocialError(
        "A conexão ainda está sendo configurada. Aguarde e atualize a lista.",
        409,
      );
    const { data: lease, error: leaseError } = await db
      .from("channel_sessions")
      .update({ status: "STARTING", updated_at: new Date().toISOString() })
      .eq("organization_id", org)
      .eq("id", existing.id)
      .eq("updated_at", existing.updated_at)
      .select("id")
      .maybeSingle();
    if (leaseError || !lease)
      throw new SocialError(
        "Outra configuração está em andamento. Aguarde e atualize a lista.",
        409,
      );
    const { data, error } = await db
      .from("channel_sessions")
      .select("webhook_path_token, webhook_secret_encrypted")
      .eq("organization_id", org)
      .eq("id", existing.id)
      .single();
    if (error || !data)
      throw new SocialError("Não foi possível recuperar a conexão pendente.", 500);
    const savedSecret = await decryptWebhookSecret(db, data.webhook_secret_encrypted as string);
    if (!savedSecret || !data.webhook_path_token)
      throw new SocialError("Não foi possível recuperar a assinatura da conexão.", 422);
    token = data.webhook_path_token as string;
    secret = savedSecret;
  }
  const keyEnc = await encryptWebhookSecret(db, integration.key);
  const secretEnc = await encryptWebhookSecret(db, secret);
  if (!keyEnc || !secretEnc) throw new SocialError("Cifra indisponível.", 422);
  const metadata = {
    ...(existing?.metadata ?? metadataInicialDoCanal()),
    social_platform: account.platform,
    ...identidade,
  };
  let channelId = existing?.id;
  if (!channelId) {
    const { data, error } = await db
      .from("channel_sessions")
      .insert({
        organization_id: org,
        provider: SOCIAL_PROVIDER,
        zernio_account_id: accountId,
        zernio_token_encrypted: keyEnc,
        webhook_secret_encrypted: secretEnc,
        webhook_path_token: token,
        display_name: `${account.platform} · ${account.username ?? account.displayName ?? accountId}`,
        status: "STARTING",
        metadata,
      })
      .select("id")
      .single();
    // Limite de números do plano (spec cobrança §5): sobe CRU para a rota dizer o número.
    if (lerLimiteEstourado(error)) throw error;
    if (error || !data)
      throw new SocialError(
        "Não foi possível criar o canal. Atualize a lista antes de tentar novamente.",
        409,
      );
    channelId = data.id as string;
  }
  const webhookUrl = `${publicBase}${caminhoDoWebhook(token)}`;
  try {
    // Reconcile after a timeout: creating a second subscription duplicates every event.
    const list = z
      .object({
        webhooks: z.array(z.object({ _id: z.string(), url: z.string(), isActive: z.boolean() })),
      })
      .parse(await socialRequest(integration.key, "webhooks/settings"));
    const found = list.webhooks.find((w) => w.url === webhookUrl);
    if (found && !found.isActive)
      throw new SocialError(
        "O webhook foi desativado pelo provedor. Reative-o após corrigir a falha.",
        409,
      );
    // A achada pode ter nascido com uma lista de eventos mais curta (sem o
    // comentário, #6283) e a listagem não diz quais ela tem: troca-se por uma
    // nova. Cria ANTES de apagar, para nunca haver um intervalo sem assinatura.
    const webhookId = await criarAssinatura(integration.key, {
      name: `CRM ${account.platform} ${accountId.slice(-8)}`,
      url: webhookUrl,
      secret,
    });
    // Todas as do caminho, não só a achada: uma tentativa anterior que falhou no
    // DELETE deixa uma a mais, e a desconexão não teria id gravado para ela.
    for (const w of list.webhooks.filter((w) => w.url.endsWith(caminhoDoWebhook(token))))
      await deleteAtProvider(integration.key, `webhooks/settings?webhookId=${encodeURIComponent(w._id)}`);
    const { error: updateError } = await db
      .from("channel_sessions")
      .update({
        status: "WORKING",
        metadata: {
          ...metadata,
          social_webhook_id: webhookId,
          social_webhook_events: [...EVENTOS_DO_WEBHOOK_SOCIAL],
        },
      })
      .eq("organization_id", org)
      .eq("id", channelId);
    if (updateError)
      throw new SocialError("Webhook criado; não foi possível confirmar o estado no CRM.", 500);
    return { channel_id: channelId, already_connected: !!existing };
  } catch (error) {
    await db
      .from("channel_sessions")
      .update({ status: "FAILED" })
      .eq("organization_id", org)
      .eq("id", channelId);
    throw error;
  }
}
/**
 * Ressincroniza a URL da assinatura de webhook de um canal social pela ORIGEM
 * ATUAL, mantendo caminho (token), segredo e eventos (issue #2863).
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * Trocar o domínio da instalação (`install.sh --yes` com `DOMAIN` novo) subia o
 * CRM no endereço novo, mas a assinatura do Zernio continuava apontando para o
 * antigo — e os canais seguiam `WORKING`, sem aviso. Não havia como reconciliar
 * pela tela: `connectSocialInbox` devolve `already_connected` para quem já tem
 * `social_webhook_id`, e "Desconectar" ARQUIVA a linha (canal novo, agentes
 * publicados desligados). O operador só resolvia editando a URL no painel do
 * provedor na mão.
 *
 * ─── Por que casa pelo SUFIXO e grava por id ─────────────────────────────────
 *
 * A assinatura certa é a que aponta para o `webhook_path_token` DESTA linha —
 * o mesmo casamento que `connectSocialInbox` faz contra duplicação e que
 * `apagarAssinaturasDoCaminho` faz para apagar. Casa-se pelo SUFIXO do caminho, e
 * não pela origem completa, justamente porque a origem pode ter mudado desde a
 * conexão. A gravação é `PUT webhooks/settings` com `webhookId`, `url` e
 * `isActive: true`. A documentação do provedor
 * (docs.zernio.com/webhooks/update-webhook-settings) diz que o PUT é parcial:
 * "only provided fields will be updated" — segredo, eventos e nome ficam como
 * estão. Isso é o que a documentação afirma, não o que esta suíte mede: o
 * provedor aqui é dublado.
 *
 * ─── Por que religa a assinatura ─────────────────────────────────────────────
 *
 * O provedor desliga a assinatura quando o endereço passa dias sem receber
 * nenhuma entrega (pela documentação dele: 3 dias sem sucesso e 20 falhas
 * seguidas), e um domínio antigo fora do ar pode chegar a isso. Trocar a URL
 * sem religar deixaria a tela dizendo "ressincronizado" com nada chegando. Aqui
 * a causa da falha (o endereço) é o que está sendo corrigido, então a troca
 * religa. Já a assinatura desligada que JÁ aponta para a origem atual pode ter
 * falhado por outro motivo (ou alguém já corrigiu a URL à mão no painel): essa
 * não é religada às cegas — recusa com a mesma frase de `connectSocialInbox`.
 *
 * ─── O que NÃO faz ──────────────────────────────────────────────────────────
 *
 * Não arquiva `channel_sessions` e não cria canal: a linha e os agentes
 * publicados continuam os mesmos. Idempotente — se a assinatura já está na
 * origem atual, é no-op e nada é gravado no provedor.
 */
export async function ressincronizarAssinaturaSocial(
  db: SupabaseClient,
  org: string,
  accountId: string,
  publicBase: string,
): Promise<{ channel_id: string; resynced: boolean }> {
  const integration = await readSocialIntegration(db, org);
  if (!integration) throw new SocialError("Configure a integração primeiro.", 422);
  const canal = (await socialChannels(db, org)).find((c) => c.accountId === accountId);
  if (!canal) throw new SocialError("Nenhum canal social para ressincronizar.", 404);
  const { data, error } = await db
    .from("channel_sessions")
    .select("webhook_path_token, webhook_secret_encrypted")
    .eq("organization_id", org)
    .eq("id", canal.id)
    .maybeSingle();
  if (error)
    throw new SocialError("Não foi possível ler o canal para ressincronizar o webhook.", 500);
  const token = data?.webhook_path_token;
  if (typeof token !== "string" || token.length === 0)
    throw new SocialError("Não foi possível recuperar a assinatura da conexão.", 422);
  const caminho = caminhoDoWebhook(token);
  const assinaturas = async () =>
    z
      .object({
        webhooks: z.array(z.object({ _id: z.string(), url: z.string(), isActive: z.boolean() })),
      })
      .parse(await socialRequest(integration.key, "webhooks/settings")).webhooks;
  // Pode haver mais de uma no caminho: uma troca cujo DELETE falhou deixa a
  // velha viva. A que vale é a do id gravado; as outras são sobras.
  const doCaminho = (await assinaturas()).filter((w) => w.url.endsWith(caminho));
  const idGravado = canal.metadata?.social_webhook_id;
  const achada = doCaminho.find((w) => w._id === idGravado) ?? doCaminho[0];
  if (!achada) throw new SocialError("Não há assinatura de webhook para ressincronizar.", 422);
  const apagar = (w: { _id: string }) =>
    deleteAtProvider(integration.key, `webhooks/settings?webhookId=${encodeURIComponent(w._id)}`);
  const url = `${publicBase}${caminho}`;
  if (achada.url === url && !achada.isActive)
    throw new SocialError(
      "O webhook foi desativado pelo provedor. Reative-o após corrigir a falha.",
      409,
    );
  if (!assinaturaTemOsEventos(canal.metadata)) {
    // Assinatura anterior ao #6283, sem o comentário. O repo não prova que o
    // PUT do provedor aceite `events` (só `url`, `isActive`, `profileIds` e
    // `accountIds`), então troca-se a assinatura: cria a nova com o mesmo
    // caminho e segredo, grava o id, e só então apaga a velha — nunca um
    // intervalo sem assinatura nem um id gravado que aponte para a apagada.
    const cifrado = data?.webhook_secret_encrypted;
    const secret = typeof cifrado === "string" ? await decryptWebhookSecret(db, cifrado) : null;
    if (!secret) throw new SocialError("Não foi possível recuperar a assinatura da conexão.", 422);
    const nova = await criarAssinatura(integration.key, {
      name: `CRM ${String(canal.metadata?.social_platform ?? "social")} ${accountId.slice(-8)}`,
      url,
      secret,
    });
    // Ler-e-regravar o metadata perderia a corrida com o toggle `disabled` (0545)
    // e o pré-go-live: o UPDATE só vale se `updated_at` (o trigger
    // trg_channel_sessions_updated_at grava now() em todo UPDATE) não mudou
    // desde a leitura. Mesma trava de `connectSocialInbox`.
    const { data: atual, error: erroDeLeitura } = await db
      .from("channel_sessions")
      .select("metadata, updated_at")
      .eq("organization_id", org)
      .eq("id", canal.id)
      .maybeSingle();
    const { data: gravada, error: erroDeGravacao } = erroDeLeitura
      ? { data: null, error: erroDeLeitura }
      : await db
          .from("channel_sessions")
          .update({
            metadata: {
              ...((atual?.metadata as Record<string, unknown> | null) ?? {}),
              social_webhook_id: nova,
              social_webhook_events: [...EVENTOS_DO_WEBHOOK_SOCIAL],
            },
          })
          .eq("organization_id", org)
          .eq("id", canal.id)
          .eq("updated_at", atual?.updated_at)
          .select("id")
          .maybeSingle();
    if (erroDeGravacao || !gravada) {
      await apagar({ _id: nova });
      if (erroDeGravacao)
        throw new SocialError("Webhook criado; não foi possível confirmar o estado no CRM.", 500);
      throw new SocialError("Outra alteração no canal aconteceu ao mesmo tempo. Tente de novo.", 409);
    }
    for (const w of doCaminho) await apagar(w);
    return { channel_id: canal.id, resynced: true };
  }
  const sobras = doCaminho.filter((w) => w._id !== achada._id);
  for (const w of sobras) await apagar(w);
  if (achada.url === url) return { channel_id: canal.id, resynced: sobras.length > 0 };
  await socialRequest(
    integration.key,
    "webhooks/settings",
    { webhookId: achada._id, url, isActive: true },
    "PUT",
  );
  // Um 200 não prova a troca: um provedor que ignora o corpo responde ok e a
  // tela diria "ressincronizado" com a assinatura ainda no domínio antigo, ou
  // ainda desligada. A prova é reler a assinatura pelo id e ver as duas coisas.
  const relida = (await assinaturas()).find((w) => w._id === achada._id);
  if (relida?.url !== url || !relida.isActive)
    throw new SocialError("O provedor não confirmou o novo endereço do webhook.", 502);
  return { channel_id: canal.id, resynced: true };
}
const caminhoDoWebhook = (token: string) => `/api/v1/webhooks/channel/${token}`;
/** 404 on a provider DELETE means a previous attempt already removed it; retries must converge. */
async function deleteAtProvider(key: string, path: string) {
  try {
    await socialRequest(key, path, undefined, "DELETE");
  } catch (error) {
    if (!(error instanceof SocialError && error.upstreamStatus === 404)) throw error;
  }
}
/**
 * Apaga no provedor a assinatura cujo id o CRM nunca chegou a gravar (issue #2364).
 *
 * ─── Como a assinatura fica órfã ────────────────────────────────────────────
 *
 * `connectSocialInbox` só escreve `metadata.social_webhook_id` DEPOIS de criar
 * a assinatura no Zernio. Se a gravação falhar (ou a conexão morrer no meio),
 * o canal vira `FAILED` com a assinatura viva lá fora e nenhuma referência a
 * ela aqui. Daí `disconnectSocialAccount` não apagava nada: arquivava a linha,
 * rotacionava o token, e a assinatura seguia mandando evento para uma URL que
 * agora resolve 404 — para sempre, sem erro do nosso lado.
 *
 * ─── Por que a reconciliação é pela URL ─────────────────────────────────────
 *
 * É o mesmo casamento que `connectSocialInbox` já faz contra duplicação: a
 * assinatura certa é a que aponta para o `webhook_path_token` DESTA linha — o
 * token que ainda está válido, porque o arquivamento só o rotaciona depois
 * (daí esta função rodar ANTES do patch). Casa-se pelo SUFIXO do caminho e não
 * pela origem completa: a instância pode ter mudado de domínio desde a conexão
 * e a assinatura continua apontando para o token certo.
 *
 * Roda com ou sem id gravado (#6283): a troca de assinatura cria a nova antes
 * de apagar a velha, e um DELETE que falha deixa no caminho uma assinatura que
 * o id gravado não alcança. Apaga TODAS as do caminho.
 *
 * `webhooks/settings` fora do ar ou num formato que não dá para ler LANÇA, como
 * o resto das chamadas de provedor desta função: a linha fica intacta e a
 * desconexão pode ser tentada de novo. Silenciar aqui seria trocar a assinatura
 * viva por uma assinatura viva sem ninguém saber.
 */
async function apagarAssinaturasDoCaminho(
  db: SupabaseClient,
  org: string,
  channelId: string,
  key: string,
  jaApagada?: string,
) {
  const { data, error } = await db
    .from("channel_sessions")
    .select("webhook_path_token")
    .eq("organization_id", org)
    .eq("id", channelId)
    .maybeSingle();
  if (error)
    throw new SocialError("Não foi possível ler o canal para reconciliar o webhook.", 500);
  const token = data?.webhook_path_token;
  if (typeof token !== "string" || token.length === 0) return;
  const lista = z
    .object({ webhooks: z.array(z.object({ _id: z.string(), url: z.string() })) })
    .parse(await socialRequest(key, "webhooks/settings"));
  const doCaminho = lista.webhooks.filter(
    (w) => w.url.endsWith(caminhoDoWebhook(token)) && w._id !== jaApagada,
  );
  for (const w of doCaminho)
    await deleteAtProvider(key, `webhooks/settings?webhookId=${encodeURIComponent(w._id)}`);
}
/**
 * A regra ÚNICA de "qual assinatura apagar", usada pelo desconectar e pelo DELETE
 * da Central de Conexões (#2424): id gravado e não vazio → apaga pelo id; e,
 * sempre, reconcilia pela URL. Eram duas cópias e já divergiam: uma aceitava `""` e
 * mandava `DELETE webhooks/settings?webhookId=` vazio, sem achar a assinatura.
 * Tem de rodar ANTES do patch que rotaciona o token, ou a URL não casa mais.
 */
async function apagarAssinaturaDoCanal(
  db: SupabaseClient,
  org: string,
  channelId: string,
  key: string,
  webhookId: unknown,
) {
  const id = typeof webhookId === "string" && webhookId.length > 0 ? webhookId : undefined;
  if (id) await deleteAtProvider(key, `webhooks/settings?webhookId=${encodeURIComponent(id)}`);
  // Também pelo caminho, com ou sem id: uma troca de assinatura cujo DELETE
  // falhou deixa outra viva no mesmo caminho, sem id gravado (#6283).
  await apagarAssinaturasDoCaminho(db, org, channelId, key, id);
}
/**
 * Apaga no provedor a assinatura de webhook de UM canal social (issue #2419).
 *
 * Cobre os dois estados da referência: com `metadata.social_webhook_id` apaga
 * pelo id; e reconcilia pela URL do token ainda válido — a mesma
 * `apagarAssinaturasDoCaminho` do #2364. Devolve `"sem_integracao"` quando a chave do
 * perfil já saiu do banco (perfil desvinculado): sem chave não há como falar com
 * o provedor, e o chamador registra e segue em best-effort, no mesmo contrato do
 * ramo da Meta em `channel-sessions/[id]`.
 *
 * Erro de provedor LANÇA — o chamador decide entre falhar fechado (como
 * `disconnectSocialAccount`) ou seguir em best-effort (como o DELETE da Central
 * de Conexões). 404 no DELETE é "já saiu" e converge, via `deleteAtProvider`.
 */
export async function apagarAssinaturaSocial(
  db: SupabaseClient,
  org: string,
  channelId: string,
): Promise<"apagada" | "sem_integracao"> {
  const integration = await readSocialIntegration(db, org);
  if (!integration) return "sem_integracao";
  const { data: channel, error } = await db
    .from("channel_sessions")
    .select("metadata")
    .eq("organization_id", org)
    .eq("id", channelId)
    .maybeSingle();
  if (error)
    throw new SocialError("Não foi possível ler o canal para apagar o webhook.", 500);
  await apagarAssinaturaDoCanal(
    db,
    org,
    channelId,
    integration.key,
    channel?.metadata?.social_webhook_id,
  );
  return "apagada";
}
/**
 * Stops the inbox for one account and, with `removeAccount`, disconnects it from the provider.
 * Provider calls run first: if one fails the channel stays intact and the action can be retried.
 * Conversations are kept; the channel is archived, never deleted (issue #1314).
 */
export async function disconnectSocialAccount(
  db: SupabaseClient,
  org: string,
  accountId: string,
  removeAccount: boolean,
) {
  const integration = await readSocialIntegration(db, org);
  if (!integration) throw new SocialError("Configure a integração primeiro.", 422);
  const listed = (await listSocialAccounts(integration.key, integration.profileId)).some(
    (a) => a._id === accountId,
  );
  const channel = (await socialChannels(db, org)).find((c) => c.accountId === accountId);
  if (!listed && !channel) throw new SocialError("Conta não encontrada neste perfil.", 404);
  // Antes do patch de arquivamento: sem id gravado, a assinatura só é achada pela
  // URL do token que esta linha ainda tem (issue #2364).
  if (channel)
    await apagarAssinaturaDoCanal(
      db,
      org,
      channel.id,
      integration.key,
      channel.metadata.social_webhook_id,
    );
  // Only accounts listed under this profile: the key may reach other profiles' accounts.
  if (removeAccount && listed)
    await deleteAtProvider(integration.key, `accounts/${encodeURIComponent(accountId)}`);
  if (!channel)
    return {
      channel_id: null,
      account_removed: removeAccount && listed,
      avisos_fechados: "sem_mudanca" as const,
    };
  const now = new Date().toISOString();
  const { error } = await db
    .from("channel_sessions")
    .update({
      archived_at: now,
      status: "STOPPED",
      last_status_change_at: now,
      // A late delivery to the old URL must not resolve this channel again.
      webhook_path_token: randomBytes(24).toString("hex"),
    })
    .eq("organization_id", org)
    .eq("id", channel.id);
  if (error) throw new SocialError("Não foi possível arquivar o canal. Tente novamente.", 500);
  // Best-effort: the channel is already out; an open health alert must not block that.
  // But the failure is not swallowed: it goes to the log and, via the route's audit
  // spread, to the audit metadata — same contract as channel-sessions/[id].
  let avisosFechados: "resolvido" | "sem_mudanca" | "falhou";
  try {
    avisosFechados = await resolverSaudeDaConexaoRemovida(db, {
      id: channel.id,
      organization_id: org,
      status: "STOPPED",
    });
  } catch (err) {
    avisosFechados = "falhou";
    logger.warn("Falha ao fechar os avisos de saúde da conexão social removida", {
      channel_session_id: channel.id,
      organization_id: org,
      erro: err instanceof Error ? err.message : String(err),
    });
  }
  // A conta pode ter sido pausada em Conexões (o mesmo PATCH …/disabled): o aviso
  // de pausa resolve aqui, ou ficaria pedindo para retomar um canal arquivado.
  // Best-effort e nunca lança, como o fechador de saúde acima (issue #2389).
  await fecharAvisoDePausaDoCanalArquivado(db, { id: channel.id, organization_id: org });
  return {
    channel_id: channel.id,
    account_removed: removeAccount && listed,
    avisos_fechados: avisosFechados,
  };
}
