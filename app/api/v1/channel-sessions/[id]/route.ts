import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * GET /api/v1/channel-sessions/[id] — health check AO VIVO de um canal.
 *
 * Consulta o status real no WAHA, grava `last_health_check_at` (+ sincroniza
 * `status`) no DB e devolve o estado atual. É a fonte de verdade quando o
 * usuário abre a Central de Conexões ou está aguardando o QR ser escaneado.
 *
 * O health check ao vivo é do canal pareado por QR: o canal oficial não tem
 * sessão no transporte para consultar (`waha_session_name` é NULL nele, por
 * construção da união do `channel_sessions_provider_ref_check`), e perguntar
 * assim mesmo pediria `/api/sessions/null` ao WAHA.
 *
 * `?impact=1` acrescenta `deletion_impact` — o PREFLIGHT da exclusão. Vive num
 * parâmetro e não no corpo padrão porque esta rota é POLLADA enquanto o usuário
 * espera o QR, e o preflight custa seis contagens; quem precisa dele é o diálogo
 * de exclusão, uma vez, ao abrir. Contrato em `ChannelDeletionImpact`.
 *
 * Qualquer membro da org pode consultar. organization_id vem da sessão ou da
 * linha do token — nunca do path.
 */
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

import { assertWahaConnectionIdle, ChannelConnectionError } from "@/lib/channels/connect-waha";
import { audit } from "@/lib/audit";
import { ok, fail } from "@/lib/api/wrappers";
import { loadAuthUser, mfaEmDivida } from "@/lib/auth/server";
import { orgAtivaDaApi, requireRole } from "@/lib/auth/require-role";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { extractBearer } from "@/lib/mcp/auth";
import { CHANNEL_PROVIDER_SOCIAL, CHANNEL_PROVIDER_WAHA } from "@/lib/channels/capabilities";
import { BOT_CHANNEL_PROVIDER, desligarRoboNoFornecedor } from "@/lib/channels/bot/connect";
import { PARTNER_CHANNEL_PROVIDER, desfazerNoProvedor } from "@/lib/channels/connect";
import { resolverSaudeDaConexaoRemovida } from "@/lib/channels/health";
import { sincronizarAvisoDePausa } from "@/lib/channels/central-de-pausa";
import { desfazerWebhookDoNumero } from "@/lib/channels/meta/webhook-override";
import { numeroObservadoDaSessao } from "@/lib/channels/numero-observado";
import { apagarAssinaturaSocial } from "@/lib/channels/social/store";
import { encerrarConexaoDeSms, PROVEDOR_DO_CANAL_SMS } from "@/lib/channels/sms";
import { desfechoDoNumeroPareado, reiniciarAquecimentoNaTroca } from "@/lib/channels/troca-de-numero";
import {
  limparWebhookFzapDaConexao,
  PROVEDOR_DO_CANAL_WHATSAPP_QR,
} from "@/lib/channels/whatsapp-qr";
import { isChannelStatus } from "@/lib/schemas/channels";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { getWahaClient, wahaFriendlyError } from "@/lib/waha/client";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

export const dynamic = "force-dynamic";

/**
 * O que a exclusão deste canal vai fazer, e ao custo de quê — para o diálogo
 * poder dizer a verdade ANTES do clique.
 *
 * `outcome` é a decisão real da rota DELETE, calculada pela mesma função: se as
 * duas discordassem, a tela prometeria uma coisa e o servidor faria outra.
 */
export interface ChannelDeletionImpact {
  /** `delete` apaga a linha; `archive` esconde o canal e preserva tudo abaixo. */
  outcome: "delete" | "archive";
  /**
   * Referências com ON DELETE RESTRICT: o Postgres RECUSA apagar a linha
   * enquanto elas existirem. É o que torna o arquivamento obrigatório, não uma
   * preferência.
   */
  history: {
    conversations: number;
    messages: number;
    agent_versions: number;
    /**
     * Chamadas de voz (migration 0232). Entra em `history`, e não em
     * `configuration`, porque é REGISTRO do que aconteceu com pessoas — não
     * ajuste que se refaz. A FK nasceu `on delete cascade` e a lista aqui nem a
     * enumerava: o diálogo mostrava zeros, oferecia "excluir", e o histórico de
     * ligações sumia junto. A 0235 a tornou `on delete restrict`, então agora é
     * o Postgres que garante o arquivamento — esta contagem existe para o
     * diálogo poder DIZER isso antes do clique, em vez de o usuário descobrir
     * por um 23503.
     */
    voice_calls: number;
  };
  /**
   * Referências com ON DELETE CASCADE que NÃO são estado de runtime: sumiriam em
   * silêncio junto com a linha. `ai_routers` leva os `ai_router_members` dele
   * atrás; `channel_knobs` é o ajuste anti-ban que o operador calibrou;
   * `before_send_traces` é auditoria durável de decisão de envio.
   *
   * Warm-up, saúde, pacing e cópias recentes também cascateiam e NÃO entram aqui
   * de propósito: são contadores derivados, que se regeneram sozinhos.
   */
  configuration: { ai_routers: number; channel_knobs: number; before_send_traces: number };
}

/** Tabelas que apontam para `channel_sessions` e cujo conteúdo decide o desfecho. */
type DependentTable =
  | "conversations"
  | "messages"
  | "ai_agent_versions"
  | "voice_calls"
  | "ai_routers"
  | "channel_knobs"
  | "before_send_traces";

/**
 * Conta tudo que está pendurado no canal, com o CLIENTE ADMIN e filtro explícito
 * de organização.
 *
 * O cliente do usuário não serve aqui: `ai_routers`, `channel_knobs` e
 * `before_send_traces` nasceram no apêndice do baseline e não têm policy de RLS
 * para o papel `authenticated`. Uma contagem que volta zero por falta de
 * permissão é indistinguível de "não há nada" — e o zero silencioso reabriria
 * exatamente o defeito que esta função existe para fechar. Com o admin, o filtro
 * de tenancy é responsabilidade nossa e vem de `orgId`, resolvido da sessão.
 */
async function loadDeletionImpact(
  orgId: string,
  channelSessionId: string,
): Promise<ChannelDeletionImpact> {
  const admin = createAdminClient();
  // `select("*")` com `head` não devolve linha nenhuma — só o contador. Pedir uma
  // coluna concreta quebraria em `channel_knobs`, cuja chave é (org, sessão): ela
  // não tem `id`.
  const count = async (table: DependentTable): Promise<number> => {
    const { count: n } = await admin
      .from(table)
      .select("*", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("channel_session_id", channelSessionId);
    return n ?? 0;
  };

  const [conversations, messages, agentVersions, voiceCalls, routers, knobs, traces] =
    await Promise.all([
      count("conversations"),
      count("messages"),
      count("ai_agent_versions"),
      count("voice_calls"),
      count("ai_routers"),
      count("channel_knobs"),
      count("before_send_traces"),
    ]);

  const history = {
    conversations,
    messages,
    agent_versions: agentVersions,
    voice_calls: voiceCalls,
  };
  const configuration = {
    ai_routers: routers,
    channel_knobs: knobs,
    before_send_traces: traces,
  };
  const nada =
    Object.values(history).every((n) => n === 0) &&
    Object.values(configuration).every((n) => n === 0);

  return { outcome: nada ? "delete" : "archive", history, configuration };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await params;

  // DOIS PORTÕES, UM CORPO (Spec 33, R3). O token `dsk_…` (escopo `mcp:read`,
  // papel membro) entra por `resolveAuthDual`; a sessão segue por
  // `loadAuthUser` + `orgAtivaDaApi` de sempre. A organização vem da linha do
  // token ou da sessão, nunca do path.
  if (extractBearer(req.headers.get("authorization"))) {
    const authz = await resolveAuthDual(req, {
      requestId,
      resource: "channel_sessions",
      role: "viewer",
      scope: "mcp:read",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "channel_sessions", requestId);
    if (teto) return teto;
    return responderGet(authz.supabase, authz.organizationId, undefined, requestId, id, req, true);
  }

  const user = await loadAuthUser();
  if (!user) return fail("unauthenticated", "Auth required.", 401, { requestId });
  const ativa = await orgAtivaDaApi(user, requestId);
  if (!ativa.ok) return ativa.response;
  const activeOrg = ativa.org;
  if (!activeOrg) return fail("forbidden_tenant", "Nenhuma organização ativa.", 403, { requestId });

  const supabase = await createClient();
  return responderGet(supabase, activeOrg.orgId, user, requestId, id, req);
}

async function responderGet(
  db: SupabaseClient,
  organizationId: string,
  user: { support?: { access_mode?: string | null } | null } | undefined,
  requestId: string,
  id: string,
  req: NextRequest,
  soLeitura = false,
): Promise<Response> {
  const { data: session } = await db
    .from("channel_sessions")
    .select("id, provider, waha_session_name, display_name, phone_number, status")
    .eq("organization_id", organizationId)
    .eq("id", id)
    .maybeSingle();
  if (!session) return fail("not_found", "Canal não encontrado.", 404, { requestId });

  const impact =
    req.nextUrl.searchParams.get("impact") === "1"
      ? await loadDeletionImpact(organizationId, id)
      : null;
  const comImpacto = <T extends object>(corpo: T): T & { deletion_impact?: ChannelDeletionImpact } =>
    impact ? { ...corpo, deletion_impact: impact } : corpo;

  // Ramo do token (`soLeitura`): só lê a linha e responde. Não consulta o WAHA nem
  // grava `channel_sessions` (carimbo de saúde, status, telefone): a convergência é
  // da sessão. Pelo token, o estado vem do banco com `waha_configured: false`, o
  // mesmo sinal de "não confirmado agora" do ramo abaixo.
  if (soLeitura) return ok(comImpacto({ ...session, waha_configured: false }), { requestId });
  if (user?.support?.access_mode === "support_readonly") return ok(comImpacto({ ...session, waha_configured: false }), { requestId });
  const waha = getWahaClient();
  // Canal oficial não tem sessão no transporte para consultar — `waha_session_name`
  // é NULL nele por CHECK, e perguntar assim mesmo pediria `/api/sessions/null`.
  const nomeSessao =
    session.provider === CHANNEL_PROVIDER_WAHA ? session.waha_session_name : null;
  if (!waha || !nomeSessao) {
    // Nada a checar ao vivo (transporte fora do ar, ou canal que não vive nele):
    // devolve o que está no DB, sinalizando que o estado não foi confirmado agora.
    return ok(comImpacto({ ...session, waha_configured: false }), { requestId });
  }

  let liveStatus = session.status as string;
  let phoneNumber = session.phone_number as string | null;
  try {
    const remote = await waha.getVerifiedSession(nomeSessao);
    liveStatus = remote?.status ?? "STOPPED";
    // O número vem do JID (`<phone>@c.us`), e a regra de quando ele VALE mora
    // em `numeroObservadoDaSessao` — inclusive por que não basta gravar sempre.
    // O que havia aqui só preenchia a coluna VAZIA, então um re-pareamento com
    // outro aparelho deixava o banco mentindo para sempre.
    phoneNumber = numeroObservadoDaSessao({
      jid: typeof remote?.me?.id === "string" ? remote.me.id : null,
      statusAoVivo: liveStatus,
      gravado: phoneNumber,
    });
  } catch {
    return fail("connection_status_failed", "Não foi possível conferir a conexão. Tente novamente.", 502, { requestId });
  }

  // Sincroniza o DB: sempre carimba o health check; atualiza status/telefone só se válido.
  const checkedAt = new Date().toISOString();
  const patch: Record<string, unknown> = { last_health_check_at: checkedAt };
  if (isChannelStatus(liveStatus) && liveStatus !== session.status) {
    patch.status = liveStatus;
    patch.last_status_change_at = checkedAt;
  }

  // ─── Troca de número na MESMA conexão (#5894) ─────────────────────────────
  //
  // Re-parear o aparelho é o que o dono faz quando o chip queima ou a linha é
  // trocada. Até aqui o número novo herdava o aquecimento do anterior: o início
  // só é carimbado na PRIMEIRA transição para `WORKING` (`lib/waha/ingest.ts`) e
  // a idade do número (`channel_knobs.number_activated_at`) não se mexia — um
  // chip recém-ativado prospectava no mesmo dia. A regra inteira mora em
  // `lib/channels/troca-de-numero.ts`, inclusive por que o nono dígito não é
  // troca e por que o primeiro pareamento não reinicia nada.
  //
  // A comparação passou a ser canônica: o `!==` cru daqui regravava o telefone
  // quando o JID voltava sem o nono dígito, e isso não é aparelho novo.
  const desfechoDoNumero = desfechoDoNumeroPareado(session.phone_number, phoneNumber);
  const trocouONumero = desfechoDoNumero === "numero_novo";
  if (phoneNumber && (desfechoDoNumero === "primeiro_pareamento" || trocouONumero)) {
    patch.phone_number = phoneNumber;
  }
  if (trocouONumero) {
    // O ritmo do número que saiu não vale para este. `warmup_completed_at` volta a
    // NULL porque `is_warmup_complete` é GENERATED ALWAYS desta coluna — atribuir
    // a ela abortaria o UPDATE inteiro (o status congelaria sem erro).
    patch.warmup_started_at = checkedAt;
    patch.warmup_completed_at = null;
  }

  const gravar = (corpo: Record<string, unknown>) =>
    db
      .from("channel_sessions")
      .update(corpo)
      .eq("organization_id", organizationId)
      .eq("id", id);

  let phoneConflict = false;
  // Compare-and-set só na troca: a Central e a tela do QR pollam esta rota, e
  // duas requisições com a leitura velha do telefone anunciariam o MESMO número
  // novo duas vezes. Quem efetivamente virou a linha é quem anuncia.
  const { data: tocadas, error: syncErr } = trocouONumero && session.phone_number
    ? await gravar(patch).eq("phone_number", session.phone_number).select("id")
    : await gravar(patch);
  if (syncErr) {
    // 23505 aqui só pode ser a trava de número único (0106): ESTE número já está
    // ligado em OUTRO canal ativo da org. Descartar o erro — o que esta rota
    // fazia — deixava o canal para sempre sem telefone, sem nada na tela dizendo
    // por quê. Regrava sem o telefone (o carimbo de saúde não pode ser refém do
    // conflito) e devolve o conflito nomeado.
    if (syncErr.code !== "23505") {
      return fail("internal_error", syncErr.message, 500, { requestId });
    }
    phoneConflict = true;
    phoneNumber = session.phone_number as string | null;
    // A troca não gravou, então ela não pode reiniciar aquecimento nenhum: o
    // número do banco continua sendo o anterior.
    const {
      phone_number: _descartado,
      warmup_started_at: _inicioDescartado,
      warmup_completed_at: _fimDescartado,
      ...semTelefone
    } = patch;
    const { error: retryErr } = await gravar(semTelefone);
    if (retryErr) return fail("internal_error", retryErr.message, 500, { requestId });
  }

  // A idade do número (channel_knobs), o aviso da Central e a auditoria — e só
  // quando a troca foi de fato gravada por ESTA requisição.
  if (trocouONumero && (tocadas?.length ?? 0) === 1) {
    const reinicio = await reiniciarAquecimentoNaTroca(createAdminClient(), {
      organizationId,
      channelSessionId: session.id,
      numeroAnterior: session.phone_number as string,
      numeroNovo: phoneNumber as string,
      agora: checkedAt,
      apelido: session.display_name ?? (session.phone_number as string) ?? "sem nome",
    });
    if (reinicio === "falhou") {
      logger.warn("[channel-sessions] troca de número: aquecimento incompleto", {
        channel_session_id: session.id,
        request_id: requestId,
      });
    }
  }

  return ok(
    comImpacto({
      id: session.id,
      waha_session_name: session.waha_session_name,
      display_name: session.display_name,
      phone_number: phoneNumber,
      status: liveStatus,
      last_health_check_at: checkedAt,
      waha_configured: true,
      /** Verdadeiro = o número lido no canal já pertence a outro canal ativo desta org. */
      phone_number_conflict: phoneConflict,
    }),
    { requestId },
  );
}

/**
 * DELETE /api/v1/channel-sessions/[id] — remove um canal da Central de Conexões.
 *
 * Duas saídas, escolhidas pelo banco e não por parâmetro:
 *
 *  - Canal com NADA pendurado: apaga a linha de verdade. O que some junto por
 *    CASCADE é estado de runtime (warm-up, saúde, pacing, cópias recentes), que
 *    se regenera.
 *  - Canal com HISTÓRICO ou CONFIGURAÇÃO: arquiva (`archived_at`). conversations,
 *    messages e ai_agent_versions referenciam channel_sessions com ON DELETE
 *    RESTRICT — o Postgres recusaria o DELETE, e forçá-lo significaria destruir o
 *    histórico de atendimento junto. Arquivar tira o canal da UI preservando tudo.
 *
 * ⚠️ CASCADE **não** é sinônimo de descartável, e a régua das "três FKs RESTRICT"
 * errava por causa disso: `ai_routers` (com os `ai_router_members` atrás),
 * `channel_knobs` e `before_send_traces` também apontam para cá em CASCADE, e são
 * configuração do usuário e auditoria. Um canal sem uma única conversa mas com um
 * roteador de IA montado passava por "virgem", e o DELETE levava o roteador junto
 * sem uma palavra. Por isso a pergunta é "há algo pendurado?", respondida por
 * `loadDeletionImpact` — a MESMA função que alimenta o preflight do `GET
 * ?impact=1`, para a tela não prometer um desfecho e o servidor executar outro.
 *
 * A revogação no provider acontece ANTES de mexer no DB (se falhar, a linha
 * continua íntegra e dá para tentar de novo) e é diferente por canal:
 *
 *  - Canal pareado por QR: logout + delete da sessão no WAHA. **Sem WAHA
 *    configurado a rota falha fechado (503)**, como as rotas irmãs deste módulo:
 *    devolver 200 sem revogar era prometer uma desconexão que não aconteceu e
 *    deixar a sessão órfã ativa, recebendo webhook de um canal que a UI já não
 *    mostra.
 *  - Canal oficial: não há sessão a deslogar — o que dá acesso é a CREDENCIAL
 *    gravada e a URL de webhook. As duas são invalidadas no mesmo patch do
 *    arquivamento (token apagado, `webhook_path_token` rotacionado) — e, ANTES
 *    disso, o override do webhook do número é desfeito na Meta (issue #1334),
 *    porque depois do patch não há mais credencial que autorize a chamada e a
 *    Meta ficaria entregando para sempre numa URL que virou 404. Sem isso a
 *    plataforma continuava entregando mensagem num canal "excluído": o webhook
 *    resolvia a sessão pelo token antigo e criava contato, conversa e mensagem
 *    num inbox onde o operador nem consegue responder (o arquivamento grava
 *    STOPPED).
 *  - Canal social (Zernio): a assinatura de webhook é por CHAVE, não por conta
 *    — arquivar/excluir sem removê-la deixava o provedor entregando para sempre
 *    numa URL que virou 404, sem erro do nosso lado (issue #2419). Ela é apagada
 *    ANTES do patch, pelo id gravado ou reconciliada pela URL do token quando o
 *    id faltar (`apagarAssinaturaSocial`), em best-effort no mesmo padrão do ramo
 *    oficial: provedor fora do ar vai para o log e para o metadata da auditoria,
 *    e NÃO desfaz a exclusão que o operador pediu. O `webhook_path_token` é
 *    rotacionado depois, para a URL antiga virar 404 como no `disconnect`.
 *
 * Admin only. organization_id vem da sessão — nunca do path/body.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id } = await params;

  const authz = await requireRole("admin", {
    requestId,
    resource: "channel_sessions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org: activeOrg } = authz;
  if (await mfaEmDivida()) return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, { requestId });

  const supabase = await createClient();
  // Pelo cliente de serviço: a credencial do número não é legível pela sessão. O papel
  // (admin) já foi conferido e a organização é a da sessão.
  const { data: session } = await createAdminClient()
    .from("channel_sessions")
    .select(
      "id, provider, waha_session_name, display_name, phone_number, meta_phone_number_id, meta_token_encrypted, zernio_credencial_da_instalacao",
    )
    .eq("organization_id", activeOrg.orgId)
    .eq("id", id)
    .maybeSingle();
  if (!session) return fail("not_found", t("Canal não encontrado."), 404, { requestId });

  const impact = await loadDeletionImpact(activeOrg.orgId, id);
  const arquivar = impact.outcome === "archive";

  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    archived_at: now,
    status: "STOPPED",
    last_status_change_at: now,
  };

  /**
   * O que terminou sendo a devolução do webhook do número à Meta (issue #1334).
   * Fica declarado fora dos ramos porque é o que vai para o metadata da auditoria
   * — inclusive quando não havia credencial a usar.
   */
  let webhookOverride: "desfeito" | "sem_credencial" | "falhou" = "sem_credencial";

  /**
   * O que terminou sendo a assinatura de webhook no Zernio (issue #2419).
   * Fica declarado fora dos ramos pelo mesmo motivo: vai para o metadata da
   * auditoria inclusive quando não havia chave a usar — ou quando o provedor
   * estava fora do ar e a exclusão seguiu em best-effort.
   */
  let socialWebhook: "apagada" | "sem_integracao" | "falhou" | "nao_social" = "nao_social";
  let parceiro: "desfeito" | "nada_a_desfazer" | "sem_credencial" | "falhou" | "nao_parceiro" = "nao_parceiro";
  let robo: "desfeito" | "sem_credencial" | "falhou" | "nao_robo" = "nao_robo";
  /** O que terminou sendo a devolução do recebimento do número de SMS (#4415). Vai para a auditoria. */
  let recebimentoSms: "desfeito" | "sem_credencial" | "falhou" | "nao_sms" = "nao_sms";
  /** O que terminou sendo a limpeza do webhook da conexão de QR. Vai para a auditoria. */
  let webhookQr: "removido" | "nada_a_remover" | "falhou" | "nao_qr" = "nao_qr";

  if (session.provider === CHANNEL_PROVIDER_WAHA) {
    const waha = getWahaClient();
    if (!waha) {
      return fail(
        "waha_not_configured",
        t("O WhatsApp (WAHA) não está configurado neste ambiente (faltam WAHA_API_BASE_URL e/ou WAHA_API_KEY) — sem ele o número não pode ser desconectado do aparelho."),
        503,
        { requestId },
      );
    }
    try {
      await assertWahaConnectionIdle(createAdminClient(), activeOrg.orgId, id);
      await waha.logoutSession(session.waha_session_name as string);
      await waha.deleteSession(session.waha_session_name as string);
    } catch (err) {
      if (err instanceof ChannelConnectionError) return fail(err.code, "Uma conexão está em andamento. Aguarde e tente novamente.", err.status, { requestId });
      await supabase.from("channel_sessions").update({ status: "FAILED", status_reason: "connection_repair_required", last_status_change_at: now })
        .eq("organization_id", activeOrg.orgId).eq("id", id);
      return fail("waha_error", wahaFriendlyError(err), 502, { requestId });
    }
  } else if (session.provider === CHANNEL_PROVIDER_SOCIAL) {
    // ─── A ASSINATURA NÃO FICA ÓRFÃ NO ZERNIO (issue #2419) ───────────────────
    //
    // A assinatura no Zernio é por chave, não por conta. Daqui para baixo a rota
    // arquiva a linha e rotaciona o `webhook_path_token`: a URL antiga vira 404
    // e a assinatura continuaria entregando nela para sempre, sem erro do nosso
    // lado. `apagarAssinaturaSocial` remove a assinatura ANTES do patch — pelo
    // id gravado, ou reconciliada pela URL do token quando o id faltar (#2364).
    //
    // Best-effort, no mesmo padrão do ramo da Meta logo abaixo: Zernio fora do
    // ar ou chave já desvinculada vão para o log e para o metadata da auditoria
    // (`social_webhook`), e NÃO desfazem a exclusão que o operador pediu.
    try {
      socialWebhook = await apagarAssinaturaSocial(createAdminClient(), activeOrg.orgId, id);
    } catch (err) {
      socialWebhook = "falhou";
      logger.warn("Falha ao apagar a assinatura do webhook social no Zernio", {
        requestId,
        channel_session_id: id,
        organization_id: activeOrg.orgId,
        erro: err instanceof Error ? err.message : String(err),
      });
    }

    // A URL antiga precisa virar 404, como no `disconnect`: rotaciona o token
    // DEPOIS de apagar a assinatura, que pode ter sido achada pela URL dele.
    // (`meta_token_encrypted` não entra aqui de propósito: a linha social não
    // usa essa coluna — a credencial que autoriza a chamada vive na integração.)
    patch.webhook_path_token = randomUUID().replace(/-/g, "");
  } else if (session.provider === PROVEDOR_DO_CANAL_SMS) {
    // ─── O NÚMERO DE SMS NÃO FICA APONTADO PARA UMA URL MORTA (#4415) ────────
    //
    // Conectar apontou o recebimento do número (SmsUrl) para a URL desta
    // instalação. Daqui para baixo o token do caminho gira e a URL vira 404 —
    // e o fornecedor seguiria entregando nela, sem erro do nosso lado.
    // `encerrarConexaoDeSms` devolve o recebimento (best-effort, ANTES do patch:
    // é a chave da linha intacta que autoriza a chamada) e entrega um segredo
    // aleatório para o lugar da chave, que no SMS É o segredo do webhook e não
    // pode ficar guardada numa conexão desligada. Este ramo existe para o SMS
    // não cair no ramo do canal oficial abaixo, que zera colunas que não são
    // dele e não desfaz nada no fornecedor certo.
    try {
      const fim = await encerrarConexaoDeSms(createAdminClient(), {
        organizationId: activeOrg.orgId,
        channelSessionId: id,
      });
      recebimentoSms = fim.recebimento;
      if (fim.segredoNovoCifrado) patch.webhook_secret_encrypted = fim.segredoNovoCifrado;
      if (fim.recebimento === "falhou") {
        logger.warn("O fornecedor de SMS recusou devolver o recebimento do número", {
          requestId,
          channel_session_id: id,
          organization_id: activeOrg.orgId,
        });
      }
    } catch (err) {
      recebimentoSms = "falhou";
      logger.warn("Falha ao devolver o recebimento do número de SMS", {
        requestId,
        channel_session_id: id,
        organization_id: activeOrg.orgId,
        erro: err instanceof Error ? err.message : String(err),
      });
    }
    patch.webhook_path_token = randomUUID().replace(/-/g, "");
  } else if (session.provider === PROVEDOR_DO_CANAL_WHATSAPP_QR) {
    // O webhook que criamos no servidor de QR não fica órfão. Nunca deslogamos
    // nem apagamos a instância do operador: removemos só o nosso webhook.
    try {
      webhookQr = await limparWebhookFzapDaConexao(createAdminClient(), {
        organizationId: activeOrg.orgId,
        channelSessionId: id,
      });
      if (webhookQr === "falhou") {
        logger.warn("O servidor de QR recusou remover o webhook da conexão", {
          requestId,
          channel_session_id: id,
          organization_id: activeOrg.orgId,
        });
      }
    } catch (err) {
      webhookQr = "falhou";
      logger.warn("Falha ao remover o webhook da conexão de QR", {
        requestId,
        channel_session_id: id,
        organization_id: activeOrg.orgId,
        erro: err instanceof Error ? err.message : String(err),
      });
    }
    patch.webhook_path_token = randomUUID().replace(/-/g, "");
  } else if (session.provider === BOT_CHANNEL_PROVIDER) {
    // O robô de mensagens (#3486): o webhook dele aponta para esta instalação.
    // Apaga lá ANTES do patch, que gira o token do caminho; best-effort como o
    // ramo social, porque o robô é da conta da empresa.
    try {
      robo = await desligarRoboNoFornecedor(createAdminClient(), activeOrg.orgId, id);
    } catch (err) {
      robo = "falhou";
      logger.warn("Falha ao apagar o webhook do robô no fornecedor", {
        requestId,
        channel_session_id: id,
        organization_id: activeOrg.orgId,
        erro: err instanceof Error ? err.message : String(err),
      });
    }
    patch.webhook_path_token = randomUUID().replace(/-/g, "");
  } else if (session.provider === PARTNER_CHANNEL_PROVIDER) {
    // ─── O QUE A INSTALAÇÃO FEZ NO PROVEDOR PARCEIRO NÃO FICA ÓRFÃO ──────────
    //
    // A conexão por um clique pôs o perfil da organização no webhook ÚNICO da
    // instalação e conectou o número na conta DELA; a por chave própria pode ter
    // tido o webhook do número registrado pela rota. `desfazerNoProvedor` tira o
    // perfil do filtro (o webhook segue entregando as outras conexões) e
    // desconecta o número — senão ele seguiria na fatura do provedor da
    // instalação depois de sair do CRM —, ou apaga a assinatura do número na
    // chave própria. Webhook colado à mão não é tocado.
    //
    // Antes do patch, que gira o token. Na chave própria é best-effort como o
    // ramo social: provedor fora do ar vai para o log e para a auditoria
    // (`parceiro`), e NÃO desfaz a exclusão que o operador pediu — o número é
    // da conta da organização. Na conexão por um clique o número está na conta
    // (e na fatura) da INSTALAÇÃO: arquivar ou apagar a linha assim mesmo
    // levaria embora o único registro de que ele ainda está lá, e nada voltaria
    // a desconectá-lo. Ali a exclusão falha fechada, como o ramo do WAHA, e a
    // linha fica para o operador excluir de novo.
    try {
      parceiro = await desfazerNoProvedor(createAdminClient(), activeOrg.orgId, id);
    } catch (err) {
      parceiro = "falhou";
      logger.warn("Falha ao desfazer a conexão no provedor parceiro", {
        requestId,
        channel_session_id: id,
        organization_id: activeOrg.orgId,
        erro: err instanceof Error ? err.message : String(err),
      });
      if (session.zernio_credencial_da_instalacao === true) {
        return fail(
          "upstream_unavailable",
          t("O provedor não confirmou a remoção do número. A conexão continua aqui: tente excluir de novo em alguns minutos."),
          502,
          { requestId },
        );
      }
    }
    patch.webhook_path_token = randomUUID().replace(/-/g, "");
  } else {
    // ─── O OVERRIDE NÃO FICA ÓRFÃO NA META (issue #1334) ─────────────────────
    //
    // Conectar o canal oficial aponta o webhook DESTE número
    // (`meta_phone_number_id`) para a URL desta instalação, no app da Meta
    // (`webhook_configuration.override_callback_uri`). Daqui para baixo a rota
    // apaga a credencial e rotaciona o `webhook_path_token`: a URL antiga vira 404
    // e a Meta continua entregando nela para sempre, sem erro do nosso lado — o
    // operador só descobre quando alguém reclama que o canal "não recebe".
    // `desfazerWebhookDoNumero` devolve o número à URL do app, o par exato do que
    // a conexão fez. Vale para as DUAS saídas: no hard delete a linha some inteira
    // e o override ficaria apontando para um canal que não existe mais.
    //
    // ⚠️ TEM de sair ANTES de zerar `meta_token_encrypted`: é a credencial da
    // linha intacta que autoriza a chamada à Meta. Depois do patch não há mais
    // como desfazer — o override fica vivo e o token, perdido.
    //
    // Best-effort, no mesmo padrão do fecho dos avisos logo abaixo: Meta fora do
    // ar, token já revogado por lá ou rede caída vão para o log e para o metadata
    // da auditoria, e NÃO desfazem a exclusão que o operador pediu.
    //
    // A inscrição na WABA (`subscribed_apps`) NÃO entra aqui de propósito: ela é
    // por WABA, compartilhada com os outros números — inclusive de outra
    // organização desta instalação — e desfazê-la apagaria o webhook deles.
    if (session.meta_token_encrypted && session.meta_phone_number_id) {
      try {
        const token = await decryptWebhookSecret(
          createAdminClient(),
          session.meta_token_encrypted,
        );
        if (!token) {
          // Credencial ilegível (cifra de outro ambiente, por exemplo): sem token
          // não há como falar com a Meta pela linha. Fica registrado que o override
          // continuou lá, em vez de a auditoria dizer "tudo certo".
          logger.warn(
            "Canal oficial sem credencial legível — o override do webhook do número fica na Meta",
            {
              requestId,
              channel_session_id: id,
              organization_id: activeOrg.orgId,
              phone_number_id: session.meta_phone_number_id,
            },
          );
        } else {
          const desfecho = await desfazerWebhookDoNumero({
            phoneNumberId: session.meta_phone_number_id,
            token,
          });
          if (desfecho.ok) {
            webhookOverride = "desfeito";
          } else {
            webhookOverride = "falhou";
            logger.warn("A Meta recusou desfazer o override do webhook do número", {
              requestId,
              channel_session_id: id,
              organization_id: activeOrg.orgId,
              phone_number_id: session.meta_phone_number_id,
              etapa: desfecho.etapa,
              motivo: desfecho.motivo,
            });
          }
        }
      } catch (err) {
        webhookOverride = "falhou";
        logger.warn("Falha ao desfazer o override do webhook do número na Meta", {
          requestId,
          channel_session_id: id,
          organization_id: activeOrg.orgId,
          erro: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Revogação do canal oficial: a credencial some e a URL do webhook muda, então
    // o que a plataforma tem configurado do outro lado deixa de valer. Só faz
    // sentido no ramo que PRESERVA a linha — no hard delete ela some inteira.
    patch.meta_token_encrypted = null;
    patch.webhook_path_token = randomUUID().replace(/-/g, "");
  }

  // A linha da conexão pela instalação só é arquivada ou apagada pelo service
  // role (gatilho da migration 9093): por fora desta rota, o número ficaria na
  // conta da instalação sem passar por `desfazerNoProvedor`. A credencial do
  // número oficial (`meta_token_encrypted`, zerada acima) também só é gravada
  // pelo service role (migration 9104). O filtro de organização abaixo é o
  // mesmo nos dois clientes, resolvido da sessão.
  const escritor =
    session.zernio_credencial_da_instalacao === true ||
    "meta_token_encrypted" in patch ||
    // A chave do SMS trocada por segredo aleatório (#4415): coluna de segredo,
    // gravada pelo service role como a credencial do canal oficial.
    "webhook_secret_encrypted" in patch
      ? createAdminClient()
      : supabase;
  if (arquivar) {
    const { error: archErr } = await escritor
      .from("channel_sessions")
      .update(patch)
      .eq("organization_id", activeOrg.orgId)
      .eq("id", id);
    if (archErr) return fail("internal_error", archErr.message, 500, { requestId });
  } else {
    const { error: delErr } = await escritor
      .from("channel_sessions")
      .delete()
      .eq("organization_id", activeOrg.orgId)
      .eq("id", id);
    if (delErr) return fail("internal_error", delErr.message, 500, { requestId });
  }

  // ─── O AVISO NÃO FICA ÓRFÃO (issue #1023) ─────────────────────────────────
  //
  // Arquivar/excluir tira o ÚNICO emissor que existia: a sessão que manda
  // `session.status` para `sincronizarSaudeDaConexao` — e, no arquivamento, a
  // própria rota de webhook passa a recusar evento do canal, por desenho. Sem
  // esta chamada o crítico fica aberto para sempre, apontando para uma linha que
  // a tela já não carrega ("Este contexto não está disponível para você"),
  // enquanto a conexão NOVA do mesmo número aparece WORKING.
  //
  // Best-effort de propósito: o canal já saiu do transporte e a linha já mudou.
  // Uma falha aqui não pode desfazer a exclusão que o operador pediu — mas o
  // motivo vai para o log e o resultado para o metadata da auditoria.
  let avisosFechados: "resolvido" | "sem_mudanca" | "falhou" = "sem_mudanca";
  try {
    avisosFechados = await resolverSaudeDaConexaoRemovida(createAdminClient(), {
      id,
      organization_id: activeOrg.orgId,
      status: "STOPPED",
    });
  } catch (err) {
    avisosFechados = "falhou";
    logger.warn("Falha ao fechar os avisos de saúde da conexão removida", {
      requestId,
      channel_session_id: id,
      organization_id: activeOrg.orgId,
      erro: err instanceof Error ? err.message : String(err),
    });
  }

  // ─── O AVISO DE PAUSA TAMBÉM NÃO FICA ÓRFÃO (issue #2389, critério 3) ─────
  //
  // Mesma razão e mesma régua do bloco acima: arquivar/excluir tira o emissor.
  // Com o item de pausa aberto, ele resolve com motivo `canal_arquivado` —
  // nesta rodada, sem clique de ninguém (lição do #1023).
  await sincronizarAvisoDePausa(
    createAdminClient(),
    { id, organization_id: activeOrg.orgId },
    { autor: (user.full_name ?? "").trim() || user.email || user.id, idioma: user.idioma },
  );

  void audit({
    action: arquivar ? "channel.archived" : "channel.deleted",
    actorUserId: user.id,
    organizationId: activeOrg.orgId,
    resourceType: "channel_session",
    resourceId: id,
    requestId,
    metadata: {
      waha_session_name: session.waha_session_name,
      phone_number: session.phone_number,
      provider: session.provider,
      avisos_fechados: avisosFechados,
      webhook_override: webhookOverride,
      recebimento_sms: recebimentoSms,
      webhook_qr: webhookQr,
      social_webhook: socialWebhook,
      parceiro,
      robo,
      ...impact.history,
      ...impact.configuration,
    },
  });

  return ok({ id, archived: arquivar, impact }, { requestId });
}
