/**
 * O alcance da autorização de envio de conversões, em funções PURAS.
 *
 * A tela de Conversões é "use client" e marca a regra cuja conta a autorização
 * não confirma (#5359). Estas funções moravam em `contas-de-conversao`, que
 * importa `api-google-ads` → `config` → `@/lib/env`: importá-las como valor
 * levava a validação de env do servidor para o navegador, e a página inteira
 * caía com "Variáveis de ambiente inválidas". Aqui não entra nada de servidor
 * — `tests/unit/alcance-da-autorizacao-sem-env.test.ts` reprova a volta.
 */
import { idDaContaGoogle } from "./metadados-da-campanha";

export const normalizarIdLegado = (v: string) => v.replace(/\D/g, "");

/** O que a autorização de envio entrega: a conta da conexão e o MCC que a administra. */
export interface AutorizacaoDeConversao {
  /** Conta padrão do envio. `null` quando não há conexão de conversões utilizável. */
  customerId: string | null;
  /** MCC pelo qual o envio chega às contas filhas. `null` no acesso direto. */
  loginCustomerId: string | null;
}

/**
 * A conta de destino está CONFIRMADA ao alcance da autorização de envio?
 * `false` não prova que o envio falha: quer dizer que a regra estática não
 * confirma, e quem grava é avisado para conferir o acesso.
 */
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
  // Conta filha: confirmada só pelo MCC da credencial. Sem MCC pode ser
  // acesso direto do usuário OAuth — ou a conta de relatórios do #5359.
  if (!login) return false;
  return login === autorizacao.loginCustomerId || login === autorizacao.customerId;
}

/**
 * Normaliza os identificadores que a TELA recebe do estado da conexão de envio.
 *
 * `lerEstadoDaConexaoGoogle` devolve o que está gravado na coluna, e a coluna
 * aceita o formato legado com hífens (`123-456-7890`). Comparar a regra
 * (sempre em 10 dígitos) com o valor cru marcaria a conta da própria conexão
 * como "sem acesso" — falso positivo. A normalização mora aqui, junto da
 * comparação, para a tela e a gravação verem a mesma coisa.
 */
export function autorizacaoDoEstadoDoEnvio(estado: {
  customerId: string | null;
  loginCustomerId: string | null;
}): AutorizacaoDeConversao {
  const conta = idDaContaGoogle.safeParse(normalizarIdLegado(estado.customerId ?? "")).data;
  const mcc = idDaContaGoogle.safeParse(normalizarIdLegado(estado.loginCustomerId ?? "")).data;
  return { customerId: conta ?? null, loginCustomerId: mcc ?? null };
}

/**
 * A regra nomeia uma conta explícita que a autorização de envio NÃO confirma?
 *
 * Regra sem conta (destino "conta padrão") usa a conta da conexão e nunca é
 * marcada. A conferência é a MESMA da gravação (`contaAlcancadaPelaAutorizacao`),
 * sobre a MESMA autorização (`ad_platform_connections`): a tela não inventa uma
 * segunda régua nem olha as contas de relatórios (#5359).
 */
export function regraSemAcessoConfirmado(
  autorizacao: AutorizacaoDeConversao,
  regra: { googleCustomerId?: string | null; googleLoginCustomerId?: string | null },
): boolean {
  const conta = idDaContaGoogle.safeParse(normalizarIdLegado(regra.googleCustomerId ?? "")).data;
  if (!conta) return false;
  const mcc = idDaContaGoogle.safeParse(normalizarIdLegado(regra.googleLoginCustomerId ?? "")).data;
  return !contaAlcancadaPelaAutorizacao(autorizacao, {
    customerId: conta,
    loginCustomerId: mcc ?? null,
  });
}
