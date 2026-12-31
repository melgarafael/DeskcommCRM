import { CardDeAgencia } from "@/components/admin/tenants/CardDeAgencia";
import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { z } from "zod";

import { CardDoConviteDoDono } from "@/components/admin/tenants/CardDoConviteDoDono";
import { CartaoDaIaDoMolde, type IaDoMolde } from "@/components/admin/tenants/CartaoDaIaDoMolde";
import {
  CardDeCobranca,
  type AssinaturaDoCard,
  type PlanoDoCard,
} from "@/components/admin/tenants/CardDeCobranca";
import { emailDoAdminDaEmpresa } from "@/lib/cobranca/emails";
import { enderecoDeEmail } from "@/lib/email/envio-da-organizacao";
import { emailConfigurado } from "@/lib/email/roteador";
import { ModelosDaEmpresa } from "@/components/admin/cobranca/ModelosDeIa";
import { catalogoDaInstalacao, modelosExtras, modelosLiberados } from "@/lib/ai/modelos-do-plano/regra";
import { provedorDaInstalacao } from "@/lib/cobranca/configuracao";
import { exigeDocumento, sugestaoDoCadastro } from "@/lib/cobranca/documento";
import { lerSituacaoDoDono } from "@/lib/cobranca/situacao-do-dono";
import type { ProvedorDeCobranca } from "@/lib/cobranca/vocabulario";
import { loadAuthUser } from "@/lib/auth/server";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { lerConviteDoDono } from "@/lib/team/convite-do-dono";

import { TenantOverviewClient } from "./_client";

interface TenantDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function TenantDetailPage({ params }: TenantDetailPageProps) {
  const { id } = await params;
  const [cobranca, iaDoMolde, ctx, agencia, conviteDoDono] = await Promise.all([
    lerCobrancaDoTenant(id),
    lerIaDoMolde(id),
    requirePlatformAdmin(),
    lerAgenciaDoTenant(id),
    lerConviteDoDonoDoTenant(id),
  ]);
  return (
    <div className="space-y-6">
      <TenantOverviewClient id={id} cobrancaLigada={cobranca !== null} />
      {conviteDoDono && (
        <CardDoConviteDoDono
          orgId={id}
          {...conviteDoDono}
          podeEditar={ctx.platformAdmin.scope === "full"}
        />
      )}
      {agencia && (
        <CardDeAgencia
          organizationId={id}
          inicial={agencia.config ?? { habilitada: false, limite_clientes: 0 }}
          utilizadas={agencia.utilizadas}
          podeEditar={ctx.platformAdmin.scope === "full"}
        />
      )}
      {iaDoMolde && <CartaoDaIaDoMolde ia={iaDoMolde} />}
      {cobranca && <CardDeCobranca orgId={id} {...cobranca.card} />}
      {cobranca?.modelos && <ModelosDaEmpresa orgId={id} {...cobranca.modelos} />}
    </div>
  );
}

/** `null` = o dono já assumiu (ou a leitura falhou): sem o cartão de reenvio (#7208). */
async function lerConviteDoDonoDoTenant(orgId: string) {
  if (!z.string().uuid().safeParse(orgId).success) return null;
  const admin = createAdminClient();
  try {
    const situacao = await lerSituacaoDoDono(admin, orgId);
    if (!situacao?.donoPendente) return null;
    const convite = await lerConviteDoDono(admin, orgId);
    return {
      emailInicial: convite.email,
      areasConhecidas: convite.interfaceSettings !== null,
      aceitaConvite: situacao.aceitaConvite,
    };
  } catch (err) {
    logger.warn("admin.tenants.convite_do_dono_ilegivel", {
      organization_id: orgId,
      causa: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** `null` com o módulo `agencias` desligado (doc 321): o card nem é lido. */
async function lerAgenciaDoTenant(orgId: string) {
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "agencias"))) return null;
  const [config, clientes] = await Promise.all([
    admin
      .from("agencia_configuracoes")
      .select("habilitada, limite_clientes, clientes_inclusos")
      .eq("organization_id", orgId)
      .maybeSingle(),
    admin
      .from("agencia_clientes")
      .select("organization_id", { count: "exact", head: true })
      .eq("agencia_id", orgId),
  ]);
  if (config.error || clientes.error)
    throw new Error("Não foi possível carregar a configuração de agência.");
  return { config: config.data, utilizadas: clientes.count ?? 0 };
}

/**
 * A empresa nasceu com a IA do molde da instalação (migration 9096)? A fonte é
 * a linha `ai.molde_de_ia_aplicado` que o gatilho gravou na auditoria DELA.
 * `null` = não nasceu (ou a leitura falhou): sem cartão, a página fica como era
 * — o cartão é informação, e não vale um 500.
 */
async function lerIaDoMolde(orgId: string): Promise<IaDoMolde | null> {
  if (!z.string().uuid().safeParse(orgId).success) return null;
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("api_audit_log")
    .select("created_at, metadata")
    .eq("organization_id", orgId)
    .eq("action", "ai.molde_de_ia_aplicado")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  const meta = (data.metadata ?? {}) as {
    molde_org_id?: unknown;
    funcoes_copiadas?: unknown;
    padrao?: { default_model?: unknown } | null;
  };
  let nomeDoMolde: string | null = null;
  if (typeof meta.molde_org_id === "string") {
    const { data: moldeOrg } = await admin
      .from("organizations")
      .select("display_name")
      .eq("id", meta.molde_org_id)
      .maybeSingle();
    nomeDoMolde =
      (moldeOrg as { display_name?: string | null } | null)?.display_name?.trim() || null;
  }
  const usuario = await loadAuthUser();
  return {
    nomeDoMolde,
    funcoes: typeof meta.funcoes_copiadas === "number" ? meta.funcoes_copiadas : 0,
    padrao: typeof meta.padrao?.default_model === "string" ? meta.padrao.default_model : null,
    // Formatado AQUI, com fuso fixo: no cliente, o HTML servido e a hidratação
    // divergiriam. Mesmo motivo e mesma escolha de `/admin/sistema`.
    quando: new Date(data.created_at as string).toLocaleString(
      tagDeIdioma(usuario?.idioma ?? normalizarIdioma(null)),
      {
        timeZone: "America/Sao_Paulo",
        dateStyle: "short",
        timeStyle: "short",
      },
    ),
  };
}

/**
 * O card Cobrança (spec da cobrança §9). `null` = a chave está desligada: a
 * página fica como sempre foi. Leitura que falha LANÇA: o card não mostra
 * "isenta" de uma empresa cuja assinatura ninguém leu. O platform admin é
 * conferido pelo layout desta rota.
 */
async function lerCobrancaDoTenant(orgId: string) {
  // Id que não é uuid daria 22P02 no PostgREST e esta página LANÇARIA (500);
  // sem card, o TenantOverviewClient já mostra "não foi possível carregar".
  if (!z.string().uuid().safeParse(orgId).success) return null;
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "cobranca"))) return null;
  const [planos, assinatura, org, daInstalacao, incluidos, podeEnviarPorEmail] = await Promise.all([
    admin.from("cobranca_planos").select("id, nome, arquivado_em").order("nome"),
    admin
      .from("cobranca_assinaturas")
      .select(
        "plano_id, estado, trial_ate, prazo_extra_ate, provedor, plano_agendado_id, proximo_vencimento, provedor_cliente_id, pagamento_manual_em",
      )
      .eq("organization_id", orgId)
      .maybeSingle(),
    admin
      .from("organizations")
      .select("status, suspended_kind, settings, cnpj")
      .eq("id", orgId)
      .maybeSingle(),
    provedorDaInstalacao(),
    modelosLiberados(),
    // Só decide se o botão aparece: leitura que falha esconde o botão, nunca a página.
    Promise.all([emailConfigurado(), emailDoAdminDaEmpresa(admin, orgId)])
      .then(([configurado, email]) => configurado && enderecoDeEmail(email) !== null)
      .catch(() => false),
  ]);
  if (planos.error || assinatura.error || org.error) {
    throw new Error(
      `cobrança do tenant: leitura falhou (${planos.error?.code ?? assinatura.error?.code ?? org.error?.code})`,
    );
  }
  const rotulo = (org.data?.settings as { plan?: unknown } | null)?.plan;
  // O id do cliente no provedor decide só se o documento é pedido; não vai ao componente de cliente.
  const { provedor_cliente_id: clienteNoProvedor, ...semIdDoProvedor } = assinatura.data ?? {
    provedor_cliente_id: null,
  };
  const card = {
    planos: (planos.data ?? []) as PlanoDoCard[],
    assinatura: (assinatura.data ? semIdDoProvedor : null) as AssinaturaDoCard | null,
    pedeDocumento: exigeDocumento(
      (assinatura.data?.provedor ?? daInstalacao) as ProvedorDeCobranca | null,
      clienteNoProvedor !== null,
    ),
    podeEnviarPorEmail,
    documentoDoCadastro: sugestaoDoCadastro(org.data?.cnpj ?? null),
    suspensaPorCobranca:
      org.data?.status === "suspended" && org.data?.suspended_kind === "cobranca",
    rotuloAntigo: typeof rotulo === "string" && rotulo !== "" ? rotulo : null,
  };
  // Só há o que liberar a mais para quem assina, e com a lista dos planos preenchida.
  const modelos = assinatura.data && incluidos.length > 0
    ? { modelos: await catalogoDaInstalacao(admin), incluidos, atuais: modelosExtras(org.data?.settings) }
    : null;
  return { card, modelos };
}
