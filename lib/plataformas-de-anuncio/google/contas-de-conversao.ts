/**
 * As contas que a AUTORIZAÇÃO DE ENVIO de conversões alcança.
 *
 * Esta instalação tem duas autorizações diferentes para o Google Ads:
 *
 *   - a de RELATÓRIOS — `google_ads_reporting_accounts`, um OAuth por conta,
 *     usada para ler métricas e o painel;
 *   - a NATIVA de conversões — `ad_platform_connections` (platform
 *     `google_ads`), a única que `lerCredencial` usa para ENVIAR.
 *
 * A tela de Conversões sugeria as contas da primeira e a gravação aceitava
 * qualquer número de 10 dígitos. Dava para salvar uma regra apontando para uma
 * conta que o envio não alcança, e o erro só aparecia no primeiro envio,
 * longe da tela (#5359).
 *
 * Este módulo é a fonte ÚNICA: a tela lê a lista por `listarContasDeConversao`
 * e a gravação confere o destino por `contaAlcancadaPelaAutorizacao`. Nenhum
 * dos dois lê `google_ads_reporting_accounts`.
 *
 * ─── Por que "alcança" não é só "é a conta da conexão" ──────────────────────
 *
 * A credencial de conversões de uma instalação com MCC envia para as contas
 * filhas usando o mesmo refresh token e o cabeçalho `login-customer-id` do
 * MCC. Essas contas filhas não estão gravadas em lugar nenhum (o Google só as
 * responde pela API, e a gravação não pode depender de rede), então a regra é
 * de ESCOPO, não de lista fechada: vale a conta da conexão e vale a conta que
 * chega pelo MCC da conexão. O que fica de fora — e é o caso do #5359 — é a
 * conta de OUTRA autorização, que a tela mostrava e o envio nunca alcançava.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { normalizarIdLegado } from "./api-google-ads";
import { idDaContaGoogle } from "./metadados-da-campanha";

/** O que a autorização de envio entrega: a conta da conexão e o MCC que a administra. */
export interface AutorizacaoDeConversao {
  /** Conta padrão do envio. `null` quando não há conexão de conversões utilizável. */
  customerId: string | null;
  /** MCC pelo qual o envio chega às contas filhas. `null` no acesso direto. */
  loginCustomerId: string | null;
}

export interface ContaDeConversao {
  customerId: string;
  label: string;
  loginCustomerId: string | null;
}

export type LeituraDaAutorizacao =
  | { ok: true; autorizacao: AutorizacaoDeConversao }
  | { ok: false; detalhe: string };

/**
 * Lê a autorização NATIVA de conversões — a mesma linha que `lerCredencial`
 * usa no envio. Só a existência do refresh token e os identificadores são
 * lidos aqui; o token cifrado nunca sai do banco por esta função.
 *
 * Sem conexão utilizável devolve `ok` com os dois campos nulos: não é erro de
 * leitura, é a instalação que ainda não autorizou o envio. A tela mostra a
 * lista vazia e a gravação recusa conta explícita com o motivo.
 */
export async function lerAutorizacaoDeConversao(
  admin: SupabaseClient,
  orgId: string,
): Promise<LeituraDaAutorizacao> {
  const { data, error } = await admin
    .from("ad_platform_connections")
    .select("google_customer_id, google_login_customer_id")
    .eq("organization_id", orgId)
    .eq("platform", "google_ads")
    .not("google_refresh_token_encrypted", "is", null)
    .maybeSingle();
  if (error) {
    return { ok: false, detalhe: "Não foi possível ler a autorização de envio de conversões." };
  }
  const linha = data as {
    google_customer_id: string | null;
    google_login_customer_id: string | null;
  } | null;
  const conta = idDaContaGoogle.safeParse(normalizarIdLegado(linha?.google_customer_id ?? "")).data;
  const mcc = idDaContaGoogle.safeParse(
    normalizarIdLegado(linha?.google_login_customer_id ?? ""),
  ).data;
  return {
    ok: true,
    autorizacao: { customerId: conta ?? null, loginCustomerId: mcc ?? null },
  };
}

/** A conta de destino está ao alcance da autorização de envio? */
export function contaAlcancadaPelaAutorizacao(
  autorizacao: AutorizacaoDeConversao,
  destino: { customerId: string | null; loginCustomerId: string | null },
): boolean {
  const conta = destino.customerId;
  if (!conta || !autorizacao.customerId) return false;
  const login = destino.loginCustomerId;
  // A própria conta da conexão: acesso direto, ou pelo MCC que a credencial usa.
  if (conta === autorizacao.customerId) {
    return login === null || login === autorizacao.loginCustomerId;
  }
  // Conta filha: só chega pelo MCC da credencial. Sem MCC a autorização
  // enxerga apenas a conta dela — é exatamente o buraco que o #5359 fecha.
  if (!login) return false;
  return login === autorizacao.loginCustomerId || login === autorizacao.customerId;
}

/**
 * A lista que a tela de Conversões oferece. É a MESMA leitura que a gravação
 * confere: uma conta só aparece aqui se o envio a alcança.
 */
export async function listarContasDeConversao(admin: SupabaseClient, orgId: string) {
  const leitura = await lerAutorizacaoDeConversao(admin, orgId);
  if (!leitura.ok) return { ok: false as const, detalhe: leitura.detalhe };
  const { customerId, loginCustomerId } = leitura.autorizacao;
  // Sem nome guardado para a conta de envio: o número é o rótulo, como já
  // acontece com a conta legada da lista de relatórios.
  const contas: ContaDeConversao[] = customerId
    ? [{ customerId, label: customerId, loginCustomerId }]
    : [];
  return { ok: true as const, contas };
}

/** Os VALORES da recusa: quem foi recusado, por qual conta o envio sai e sob qual MCC. */
export interface CamposDaRecusaDeConta {
  conta: string;
  /** Conta de envio da conexão. `null` quando não há autorização de envio utilizável. */
  envio: string | null;
  /** MCC da conexão. `null` no acesso direto. */
  mcc: string | null;
}

/**
 * A recusa em VALORES, para a tela montar a frase no idioma do operador.
 *
 * Texto pronto do servidor não atravessa `t()`: chave montada em runtime não
 * está em dicionário nenhum e o espanhol cai no português. A tela tem os
 * literais em pt e es e só interpola estes valores.
 */
export function camposDaRecusaDeConta(
  conta: string,
  autorizacao: AutorizacaoDeConversao,
): CamposDaRecusaDeConta {
  return { conta, envio: autorizacao.customerId, mcc: autorizacao.loginCustomerId };
}

/** A recusa com o nome da conta e o motivo — o texto que o operador lê. */
export function recusaDeConta(conta: string, autorizacao: AutorizacaoDeConversao): string {
  const { envio, mcc } = camposDaRecusaDeConta(conta, autorizacao);
  if (!envio) {
    return (
      `A conta ${conta} não pode ser gravada: não há autorização de envio de conversões ` +
      "conectada. Conectar uma conta para relatórios não autoriza o envio."
    );
  }
  const sufixoDoMcc = mcc ? ` e pelo MCC ${mcc}` : "";
  return (
    `A conta ${conta} não é alcançada pela autorização de envio de conversões — ela envia ` +
    `pela conta ${envio}${sufixoDoMcc}. Conectar uma conta para relatórios não ` +
    "autoriza o envio; use a conta da conexão ou uma conta sob o MCC dela."
  );
}
