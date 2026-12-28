/**
 * O CONVITE DO DONO de uma empresa criada pelo painel da plataforma (#7208).
 *
 * Enquanto o vínculo do criador é provisório (`provisional_until_handover`), o
 * dono ainda não assumiu. O convite dele vale 24 h, e a Equipe não abre com a
 * empresa suspensa: quem reenvia é a página da empresa em `/admin`.
 *
 * A criação grava a linha em `team_invites`. Empresa criada ANTES disso não tem
 * linha, e o que se sabe dela vem de dois lugares: o recibo da criação
 * (`idempotency_keys`, que vive as mesmas 24 h do link) dá o `invite_id`, e a
 * auditoria `member.invited` dá o e-mail. As áreas escolhidas não ficaram em
 * lugar nenhum: `interfaceSettings` volta `null`, e a tela diz o que acontece.
 *
 * Todo leitor aqui recebe o client service-role e filtra `organization_id`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { INVITE_TTL_SECONDS } from "@/lib/auth/invite-token";
import { primeiroPagamentoPendente } from "@/lib/cobranca/contratacao";
import { logger } from "@/lib/logger";
import {
  INTERFACE_COMPLETA,
  interfaceSettingsSchema,
  type InterfaceSettings,
} from "@/lib/navigation/interface";
import { ehOperante, tipoDaSuspensao } from "@/lib/organizacao/operante";
import { emitirConvite, type ResultadoEmissao } from "@/lib/team/convites";

/** `team_invites.email` não aceita vazio; só aparece se a auditoria da criação faltar. */
const EMAIL_NAO_REGISTRADO = "nao-registrado";

/** Grava o convite que a criação acabou de emitir. Nunca derruba a criação: a empresa já existe. */
export async function registrarConviteDaCriacao(
  admin: SupabaseClient,
  convite: {
    inviteId: string;
    organizationId: string;
    email: string;
    interfaceSettings?: InterfaceSettings;
    inviterId: string;
    inviterName: string;
    emailDispatched: boolean;
    issuedAt: number;
    expiresAt: string;
  },
): Promise<void> {
  let causa: string | undefined;
  try {
    const { error } = await admin.from("team_invites").insert({
      id: convite.inviteId,
      organization_id: convite.organizationId,
      email: convite.email,
      role: "admin",
      interface_settings: convite.interfaceSettings ?? INTERFACE_COMPLETA,
      invited_by: convite.inviterId,
      inviter_name: convite.inviterName,
      email_dispatched: convite.emailDispatched,
      last_sent_at: new Date(convite.issuedAt * 1000).toISOString(),
      expires_at: convite.expiresAt,
    });
    // 23505: replay da criação. A linha já existe e pode ter sido renovada ou revogada depois.
    if (error && error.code !== "23505") causa = error.message;
  } catch (err) {
    causa = err instanceof Error ? err.message : String(err);
  }
  if (causa)
    logger.warn("convite_do_dono.linha_nao_gravada", {
      organization_id: convite.organizationId,
      causa,
    });
}

export interface SituacaoDoDono {
  nome: string;
  /** O vínculo provisório ainda existe: ninguém assumiu a empresa. */
  donoPendente: boolean;
  /** `fn_accept_team_invite` aceitaria hoje um convite de `admin` nesta empresa. */
  aceitaConvite: boolean;
}

/** `null` = a empresa não existe. Leitura que falha lança. */
export async function lerSituacaoDoDono(
  admin: SupabaseClient,
  orgId: string,
): Promise<SituacaoDoDono | null> {
  const [org, provisorio, assinatura] = await Promise.all([
    admin
      .from("organizations")
      .select("display_name, status, suspended_kind")
      .eq("id", orgId)
      .maybeSingle(),
    admin
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", orgId)
      .eq("provisional_until_handover", true)
      .limit(1),
    admin
      .from("cobranca_assinaturas")
      .select("estado, pagamento_inicial_pendente, periodo_pago_desde")
      .eq("organization_id", orgId)
      .maybeSingle(),
  ]);
  const erro = org.error ?? provisorio.error ?? assinatura.error;
  if (erro) throw new Error(`convite do dono: leitura falhou (${erro.code})`);
  if (!org.data) return null;
  return {
    nome: org.data.display_name as string,
    donoPendente: (provisorio.data ?? []).length > 0,
    aceitaConvite:
      ehOperante(org.data.status) ||
      (tipoDaSuspensao(org.data.status, org.data.suspended_kind) === "cobranca" &&
        primeiroPagamentoPendente(assinatura.data)),
  };
}

export interface ConviteDoDono {
  /** O e-mail do último convite do dono; `null` quando nenhum registro sobrou. */
  email: string | null;
  /** `null` = as áreas escolhidas na criação não ficaram registradas. */
  interfaceSettings: InterfaceSettings | null;
  /** O link da criação que não tem linha em `team_invites`: nada o invalida ainda. */
  criacaoSemLinha: { inviteId: string; emitidoEm: string | null; emailDispatched: boolean } | null;
}

interface LinhaDeConvite {
  id: string;
  email: string;
  interface_settings: unknown;
  revoked_at: string | null;
}

export async function lerConviteDoDono(
  admin: SupabaseClient,
  orgId: string,
): Promise<ConviteDoDono> {
  const [convites, primeiroConvite, recibo] = await Promise.all([
    admin
      .from("team_invites")
      .select("id, email, interface_settings, revoked_at")
      .eq("organization_id", orgId)
      .eq("role", "admin")
      .is("accepted_at", null)
      .order("created_at", { ascending: true }),
    admin
      .from("api_audit_log")
      .select("resource_id, metadata, created_at")
      .eq("organization_id", orgId)
      .eq("action", "member.invited")
      .eq("metadata->>role", "admin")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    // `tenant_creation_trusted`: só a função de criação grava `true`; recibo forjado não conta.
    admin
      .from("idempotency_keys")
      .select("response_body")
      .eq("organization_id", orgId)
      .eq("tenant_creation_trusted", true)
      .limit(1)
      .maybeSingle(),
  ]);
  const erro = convites.error ?? primeiroConvite.error ?? recibo.error;
  if (erro) throw new Error(`convite do dono: leitura falhou (${erro.code})`);

  const linhas = (convites.data ?? []) as LinhaDeConvite[];
  const auditado = primeiroConvite.data as {
    resource_id: string | null;
    metadata: { email?: unknown; email_dispatched?: unknown } | null;
    created_at: string;
  } | null;
  const doRecibo = (recibo.data?.response_body as { invite_id?: unknown } | null)?.invite_id;
  const inviteId = typeof doRecibo === "string" ? doRecibo : (auditado?.resource_id ?? null);

  if (inviteId && !linhas.some((l) => l.id === inviteId)) {
    const daCriacao = auditado?.resource_id === inviteId ? auditado : null;
    const email = daCriacao?.metadata?.email;
    return {
      email: typeof email === "string" ? email : null,
      interfaceSettings: null,
      criacaoSemLinha: {
        inviteId,
        emitidoEm: daCriacao?.created_at ?? null,
        emailDispatched: daCriacao?.metadata?.email_dispatched === true,
      },
    };
  }

  // O mais antigo em aberto é o do dono: trocar o e-mail revoga os outros, e quem é convidado pela
  // Equipe depois é mais novo.
  const doDono = linhas.find((l) => l.revoked_at === null) ?? linhas.at(-1);
  const areas = interfaceSettingsSchema.safeParse(doDono?.interface_settings);
  return {
    email: doDono?.email ?? null,
    interfaceSettings: areas.success ? areas.data : null,
    criacaoSemLinha: null,
  };
}

/**
 * Reenvia o convite do dono, sempre como `admin`. Quem chama já conferiu
 * `lerSituacaoDoDono`.
 *
 * Os links anteriores morrem ANTES de o novo sair: se a revogação falhar, nada é
 * enviado. O da criação sem linha ganha uma já revogada, que é o que
 * `aplicarConvite` lê. Trocar de e-mail revoga TODO convite de `admin` em aberto
 * para outro endereço, porque qualquer um deles, aceito, assumiria a empresa.
 */
export async function reenviarConviteDoDono(
  admin: SupabaseClient,
  params: {
    organizationId: string;
    orgName: string;
    email: string;
    actorId: string;
    actorName: string;
    requestId: string;
  },
): Promise<ResultadoEmissao & { trocouDeEmail: boolean; revogados: number }> {
  const { organizationId, actorId } = params;
  const email = params.email.trim().toLowerCase();
  const anterior = await lerConviteDoDono(admin, organizationId);
  const trocouDeEmail = anterior.email !== email;
  const agora = new Date().toISOString();
  let revogados = 0;

  if (anterior.criacaoSemLinha) {
    const { inviteId, emitidoEm, emailDispatched } = anterior.criacaoSemLinha;
    const emissao = emitidoEm ?? agora;
    const { error } = await admin.from("team_invites").insert({
      id: inviteId,
      organization_id: organizationId,
      email: anterior.email ?? EMAIL_NAO_REGISTRADO,
      role: "admin",
      email_dispatched: emailDispatched,
      created_at: emissao,
      last_sent_at: emissao,
      expires_at: new Date(Date.parse(emissao) + INVITE_TTL_SECONDS * 1000).toISOString(),
      revoked_at: agora,
      revoked_by: actorId,
    });
    if (error) throw error;
    revogados += 1;
  }

  if (trocouDeEmail) {
    const { data, error } = await admin
      .from("team_invites")
      .update({ revoked_at: agora, revoked_by: actorId })
      .eq("organization_id", organizationId)
      .eq("role", "admin")
      .is("accepted_at", null)
      .is("revoked_at", null)
      .neq("email", email)
      .select("id");
    if (error) throw error;
    revogados += (data ?? []).length;
  }

  const emitido = await emitirConvite(admin, {
    organizationId,
    orgName: params.orgName,
    email,
    role: "admin",
    interfaceSettings: anterior.interfaceSettings ?? undefined,
    inviterId: actorId,
    inviterName: params.actorName,
    requestId: params.requestId,
  });
  return { ...emitido, trocouDeEmail, revogados };
}
