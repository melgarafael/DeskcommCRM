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
 * A conferência AVISA, não recusa. O token de envio é de um usuário OAuth, não
 * de uma conta: ele também chega, sem MCC, a toda conta a que esse usuário tem
 * acesso direto, e a toda conta sob outro MCC que ele administre. Uma regra
 * estática não enxerga isso sem perguntar ao Google, e a gravação não pode
 * depender de rede. Recusar travaria quem já tem uma regra assim ligada.
 *
 * ─── Por que "alcança" não é só "é a conta da conexão" ──────────────────────
 *
 * A credencial de conversões de uma instalação com MCC envia para as contas
 * filhas usando o mesmo refresh token e o cabeçalho `login-customer-id` do
 * MCC. Essas contas filhas não estão gravadas em lugar nenhum (o Google só as
 * responde pela API, e a gravação não pode depender de rede), então a regra é
 * de ESCOPO, não de lista fechada: vale a conta da conexão e vale a conta que
 * chega pelo MCC da conexão. O resto não é confirmado — pode ser a conta de
 * OUTRA autorização (o caso do #5359), e a gravação avisa para conferir.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  normalizarIdLegado,
  type AutorizacaoDeConversao,
} from "./alcance-da-autorizacao";
import { idDaContaGoogle } from "./metadados-da-campanha";

// O que a tela "use client" usa mora em ./alcance-da-autorizacao, sem nada de
// servidor; o reexport mantém quem já importa daqui.
export {
  autorizacaoDoEstadoDoEnvio,
  contaAlcancadaPelaAutorizacao,
  regraSemAcessoConfirmado,
  type AutorizacaoDeConversao,
} from "./alcance-da-autorizacao";

export interface ContaDeConversao {
  customerId: string;
  label: string;
  loginCustomerId: string | null;
}

export type LeituraDaAutorizacao =
  /**
   * `conectada` é a existência do token de envio. Ela não implica `customerId`:
   * o callback do OAuth grava o token antes de a conta padrão ser escolhida, e
   * nesse estado o envio funciona para a conta que a regra nomeia.
   */
  | { ok: true; conectada: boolean; autorizacao: AutorizacaoDeConversao }
  | { ok: false; detalhe: string };

/**
 * Lê a autorização NATIVA de conversões — a mesma linha que `lerCredencial`
 * usa no envio. Só a existência do refresh token e os identificadores são
 * lidos aqui; o token cifrado nunca sai do banco por esta função.
 *
 * Sem conexão devolve `ok` com `conectada: false`: não é erro de leitura, é a
 * instalação que ainda não autorizou o envio. A tela mostra a lista vazia e a
 * gravação recusa a conta explícita: não há token que a alcance.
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
    conectada: data !== null,
    autorizacao: { customerId: conta ?? null, loginCustomerId: mcc ?? null },
  };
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

/** O aviso em VALORES: a conta não confirmada, a conta de envio e o MCC dela. */
export interface AvisoDeConta {
  conta: string;
  /** Conta padrão da conexão de envio. `null` quando a conexão ainda não tem uma. */
  envio: string | null;
  /** MCC da conexão. `null` no acesso direto. */
  mcc: string | null;
}

/**
 * Valores, não texto: a tela tem as frases literais em pt e es e só interpola
 * estes campos. Texto pronto do servidor não atravessa `t()` — chave montada
 * em runtime não está em dicionário nenhum e o espanhol cairia no português.
 */
export function avisoDeConta(conta: string, autorizacao: AutorizacaoDeConversao): AvisoDeConta {
  return { conta, envio: autorizacao.customerId, mcc: autorizacao.loginCustomerId };
}
