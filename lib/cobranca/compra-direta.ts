/**
 * COMPRA DIRETA: pagar primeiro, ganhar a conta depois.
 *
 * O botão do site do revendedor aponta para `/comprar`. Dali a pessoa vai direto
 * ao checkout do provedor, põe o cartão (com o teste grátis do plano, nada é
 * cobrado no dia) e volta para `/compra`. Com o pagamento confirmado NO PROVEDOR,
 * nascem a conta e a empresa, já ligadas à assinatura.
 *
 * ⚠️ O e-mail do checkout NÃO foi verificado: quem paga digita o que quiser. Por
 * isso a compra nunca abre sessão — a única porta é o link de criar senha, que só
 * chega à caixa de entrada daquele endereço. E e-mail que JÁ tem conta não ganha
 * empresa nova nem é ligado sozinho (a mesma recusa de `provisionExternalTenant`):
 * fica como aviso sem empresa na Visão geral, e quem administra resolve.
 *
 * Duas portas chamam `concluirCompraDireta`: a página de volta e o webhook (quem
 * fecha a aba antes de voltar também recebe a conta). A empresa é uma por CLIENTE
 * do provedor, e quem grava o vínculo na assinatura é quem manda o e-mail — uma vez.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { perfilDaEmpresaNova } from "@/lib/auth/perfil-da-empresa-nova";
import { EmailJaTemContaError, provisionExternalTenant } from "@/lib/auth/provision";
import { marcaDaSaida } from "@/lib/branding/saida";
import { lerPlanosDoCadastro, type PlanoDoCadastro } from "@/lib/cobranca/cadastro";
import { provedorDaInstalacao } from "@/lib/cobranca/configuracao";
import { adaptador, modoDoProvedor } from "@/lib/cobranca/provedores";
import type { CompraDireta, CompraDiretaDoProvedor } from "@/lib/cobranca/provedores/contrato";
import { sincronizar } from "@/lib/cobranca/sincronizar";
import type { Intervalo, Moeda, ProvedorDeCobranca } from "@/lib/cobranca/vocabulario";
import { sendEmail } from "@/lib/email/roteador";
import { montarEmailDaCompra } from "@/lib/email/templates/compra-direta";
import { env } from "@/lib/env";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";

export const CAMINHO_DA_COMPRA = "/comprar";
export const CAMINHO_DA_VOLTA_DA_COMPRA = "/compra";
const INTEGRACAO = "compra-direta";
const ACAO = "cobranca.compra_direta_concluida";

const baseDoApp = () => (env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");

async function provedorComCompra(admin: SupabaseClient): Promise<{ id: ProvedorDeCobranca; compra: CompraDiretaDoProvedor } | null> {
  if (!(await moduloLigado(admin, "cobranca"))) return null;
  const id = await provedorDaInstalacao();
  const compra = id === null ? undefined : adaptador(id).compraDireta;
  return id !== null && compra ? { id, compra } : null;
}

/**
 * O plano que o link vende: o pedido, ou o do cadastro, ou o único oferecido. Só
 * plano OFERECIDO se compra — o que "só você atribui" não vaza por um id na URL.
 */
export function planoDaCompra(
  planos: { oferecidos: readonly PlanoDoCadastro[]; padraoId: string | null },
  pedido: string | null,
): PlanoDoCadastro | null {
  const achar = (id: string | null) => planos.oferecidos.find((p) => p.id === id) ?? null;
  if (pedido !== null) return achar(pedido);
  return achar(planos.padraoId) ?? (planos.oferecidos.length === 1 ? (planos.oferecidos[0] ?? null) : null);
}

/** O endereço que o dono põe no site (`?plano=<id>` escolhe o plano). `null` = o provedor conectado não vende assim. */
export async function linkDeCompra(admin: SupabaseClient): Promise<string | null> {
  return (await provedorComCompra(admin)) === null ? null : `${baseDoApp()}${CAMINHO_DA_COMPRA}`;
}

/** Há o que comprar por `/comprar`? Leitura que falha responde não: é convite, não trava. */
export async function compraDiretaDisponivel(admin: SupabaseClient): Promise<boolean> {
  try {
    if (!(await provedorComCompra(admin))) return false;
    const planos = await lerPlanosDoCadastro(admin);
    return planos !== null && planoDaCompra(planos, null) !== null;
  } catch {
    return false;
  }
}

/** `fb.1.<hora>.<clique ou navegador>`, o formato dos cookies `_fbc` e `_fbp` da Meta. */
const COOKIE_DA_META = /^fb\.\d\.\d{1,16}\.[\w.-]{1,450}$/;

/**
 * O clique do anúncio que o site passou no link (`?fbc=…&fbp=…`): o checkout é em outro
 * domínio, e os cookies de lá não chegam aqui. Segue nos metadados do provedor, para quem
 * escuta os avisos dele informar à Meta o teste e a venda (`docs/saas/cobranca.md`). O
 * navegador só vai junto quando há clique ou cookie: sem anúncio, nada da pessoa é guardado.
 * Valor fora do formato é ignorado — medir nunca impede de comprar.
 */
export function rastroDoAnuncio(busca: URLSearchParams, navegador: string | null): Record<string, string> {
  const rastro: Record<string, string> = {};
  for (const nome of ["fbc", "fbp"] as const) {
    const valor = busca.get(nome);
    if (valor !== null && COOKIE_DA_META.test(valor)) rastro[`meta_${nome}`] = valor;
  }
  // 500 é o teto de um valor nos metadados do Polar; acima dele o checkout não abriria.
  if (navegador && Object.keys(rastro).length > 0) rastro.navegador = navegador.slice(0, 500);
  return rastro;
}

/** `null` = não há compra direta aqui (módulo, provedor ou plano). Lança se o provedor falhar. */
export async function abrirCompraDireta(
  admin: SupabaseClient,
  p: { plano: string | null; idioma: string | null; ip: string | null; rastro?: Record<string, string> },
): Promise<string | null> {
  const provedor = await provedorComCompra(admin);
  if (!provedor) return null;
  const planos = await lerPlanosDoCadastro(admin);
  const plano = planos === null ? null : planoDaCompra(planos, p.plano);
  if (!plano) return null;
  const { url } = await provedor.compra.iniciar({
    plano: { id: plano.id, nome: plano.nome, precoCents: plano.preco_cents, moeda: plano.moeda as Moeda, intervalo: plano.intervalo as Intervalo },
    trialDias: plano.trial_dias,
    urlDeVolta: `${baseDoApp()}${CAMINHO_DA_VOLTA_DA_COMPRA}`,
    idioma: p.idioma,
    ip: p.ip,
    rastro: p.rastro,
  });
  return url;
}

export type ResultadoDaCompra =
  | { tipo: "nao_encontrada" }
  | { tipo: "pendente" }
  | { tipo: "encerrada" }
  | { tipo: "email_ja_tem_conta"; email: string }
  /** `contaNova: false` = a empresa já existia. `emailEnviado: null` = a outra porta está enviando. */
  | { tipo: "pronta"; organizationId: string; email: string; contaNova: boolean; emailEnviado: boolean | null };

export async function concluirCompraDireta(
  admin: SupabaseClient,
  p: { checkoutRef: string; fuso?: string | null; requestId?: string },
): Promise<ResultadoDaCompra> {
  const provedor = await provedorComCompra(admin);
  const compra = provedor === null ? null : await provedor.compra.ler(p.checkoutRef);
  if (!provedor || !compra) return { tipo: "nao_encontrada" };
  if (compra.situacao === "encerrada") return { tipo: "encerrada" };
  if (compra.situacao === "pendente" || !compra.clienteRef || !compra.email) return { tipo: "pendente" };
  const { clienteRef, email } = compra;

  const jaLigada = await admin
    .from("cobranca_assinaturas")
    .select("organization_id")
    .eq("provedor", provedor.id)
    .eq("provedor_cliente_id", clienteRef)
    .maybeSingle();
  if (jaLigada.error) throw new Error(`compra direta: leitura da assinatura falhou (${jaLigada.error.code ?? "sem_codigo"})`);
  if (jaLigada.data) return prontaPorOutraPorta(admin, jaLigada.data.organization_id as string, { clienteRef, email });

  // Cliente que já é de uma empresa daqui: a compra é dela, não cria outra.
  const existente = await empresaDoCliente(admin, compra.organizacao);
  const organizationId = existente ?? (await criarEmpresa(compra, { clienteRef, email }, p));
  if (organizationId === null) return { tipo: "email_ja_tem_conta", email };

  // Compare-and-set: só uma das duas portas (página e webhook) grava, e é ela que manda o e-mail.
  const { data: ligada, error } = await admin
    .from("cobranca_assinaturas")
    .update({
      provedor: provedor.id,
      modo: await modoDoProvedor(provedor.id),
      provedor_cliente_id: clienteRef,
      plano_id: compra.planoId,
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", organizationId)
    .is("provedor_cliente_id", null)
    .select("organization_id")
    .maybeSingle();
  if (error) throw new Error(`compra direta: assinatura não ligada (${error.code ?? "sem_codigo"})`);
  if (!ligada) {
    // Ou a outra porta acabou de ligar, ou a empresa não tem linha de cobrança
    // (isenta) ou já paga por outro cliente. Só o primeiro caso é "pronta".
    const { data: atual } = await admin.from("cobranca_assinaturas").select("provedor_cliente_id").eq("organization_id", organizationId).maybeSingle();
    if (atual?.provedor_cliente_id !== clienteRef) throw new Error("compra direta: a empresa não aceitou a assinatura paga");
    return prontaPorOutraPorta(admin, organizationId, { clienteRef, email });
  }

  if (existente === null) {
    try {
      await provedor.compra.vincular(clienteRef, organizationId);
    } catch (e) {
      // O vínculo que vale é o do nosso banco; o do provedor só ajuda a achar o cliente no painel dele.
      logger.warn("cobranca.compra_direta.cliente_sem_vinculo", { organizationId, erro: e instanceof Error ? e.name : "desconhecido" });
    }
  }
  const emailEnviado = existente === null ? await enviarCriarSenha(admin, organizationId, email, compra.idioma) : null;
  // Esperada de propósito: a página lê daqui se o e-mail saiu quando quem concluiu foi o webhook.
  await audit({
    action: ACAO,
    actorUserId: null,
    organizationId,
    bypassedRls: true,
    resourceType: "cobranca_assinatura",
    resourceId: organizationId,
    requestId: p.requestId,
    metadata: { provedor: provedor.id, plano_id: compra.planoId, email_enviado: emailEnviado },
  });
  // Lê o teste e a próxima cobrança no provedor. Falha aqui não desfaz nada: o cron relê.
  await sincronizar(admin, organizationId).catch((e: unknown) =>
    logger.warn("cobranca.compra_direta.releitura_falhou", { organizationId, erro: e instanceof Error ? e.name : "desconhecido" }),
  );
  return { tipo: "pronta", organizationId, email, contaNova: existente === null, emailEnviado };
}

/** A referência do cliente no provedor pode apontar para empresa já apagada: aí a compra abre outra. */
async function empresaDoCliente(admin: SupabaseClient, referencia: string | null): Promise<string | null> {
  if (referencia === null || !z.string().uuid().safeParse(referencia).success) return null;
  const { data, error } = await admin.from("organizations").select("id").eq("id", referencia).maybeSingle();
  if (error) throw new Error(`compra direta: leitura da empresa falhou (${error.code ?? "sem_codigo"})`);
  return (data?.id as string | undefined) ?? null;
}

/** A assinatura já está ligada. Conta nova é a que ESTA compra criou (o marcador do provisionamento). */
async function prontaPorOutraPorta(
  admin: SupabaseClient,
  organizationId: string,
  dono: { clienteRef: string; email: string },
): Promise<ResultadoDaCompra> {
  const [org, trilha] = await Promise.all([
    admin.from("organizations").select("settings").eq("id", organizationId).maybeSingle(),
    admin.from("api_audit_log").select("metadata").eq("organization_id", organizationId).eq("action", ACAO).limit(1).maybeSingle(),
  ]);
  const marcador = (org.data?.settings as { provisioning?: { integration?: unknown; external_id?: unknown } } | null)?.provisioning;
  const contaNova = marcador?.integration === INTEGRACAO && marcador.external_id === dono.clienteRef;
  const enviado = (trilha.data?.metadata as { email_enviado?: unknown } | null)?.email_enviado;
  return { tipo: "pronta", organizationId, email: dono.email, contaNova, emailEnviado: typeof enviado === "boolean" ? enviado : null };
}

/** `null` = o e-mail já é de uma conta desta instalação. */
async function criarEmpresa(
  compra: CompraDireta,
  dono: { clienteRef: string; email: string },
  p: { fuso?: string | null; requestId?: string },
): Promise<string | null> {
  const idioma = normalizarIdioma(compra.idioma);
  const nome = compra.nome?.trim() || dono.email.split("@")[0] || dono.email;
  const criar = () =>
    provisionExternalTenant({
      integration: INTEGRACAO,
      externalId: dono.clienteRef,
      // Provisório: a primeira pergunta do assistente é o nome do negócio.
      organizationName: nome,
      ownerEmail: dono.email,
      ownerName: nome,
      planoId: compra.planoId,
      perfil: perfilDaEmpresaNova({
        idioma,
        fuso: p.fuso ?? null,
        acceptLanguage: compra.pais ? `${idioma.split("-")[0]}-${compra.pais}` : null,
      }),
      requestId: p.requestId,
    });
  try {
    return (await criar()).organizationId;
  } catch (e) {
    if (!(e instanceof EmailJaTemContaError)) throw e;
  }
  // Página e webhook juntos: a conta que "já existe" pode ser a que a outra porta
  // acabou de criar. Na segunda vez a empresa dela é achada pelo marcador.
  try {
    return (await criar()).organizationId;
  } catch (e) {
    if (e instanceof EmailJaTemContaError) return null;
    throw e;
  }
}

/** Nunca lança: a conta já existe, e "Esqueci minha senha" é a saída de quem não recebeu. */
async function enviarCriarSenha(admin: SupabaseClient, organizationId: string, email: string, idiomaBruto: string | null): Promise<boolean> {
  try {
    const { data, error } = await admin.auth.admin.generateLink({ type: "recovery", email });
    const tokenHash = data?.properties?.hashed_token;
    if (error || !tokenHash) throw new Error("link não gerado");
    const marca = await marcaDaSaida(organizationId, { semMemo: true });
    const link = `${baseDoApp()}/auth/confirm?type=recovery&token_hash=${encodeURIComponent(tokenHash)}`;
    const r = await sendEmail({
      to: email,
      ...montarEmailDaCompra({ link, marca, idioma: normalizarIdioma(idiomaBruto) }),
      fromName: marca.nome,
      tags: [{ name: "kind", value: "compra_direta" }, { name: "org", value: organizationId }],
    });
    if (!r.ok) logger.error("cobranca.compra_direta.email_nao_saiu", { organizationId, motivo: r.error });
    return r.ok;
  } catch (e) {
    logger.error("cobranca.compra_direta.email_nao_saiu", { organizationId, motivo: e instanceof Error ? e.message : "desconhecido" });
    return false;
  }
}
