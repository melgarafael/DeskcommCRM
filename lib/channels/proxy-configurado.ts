/**
 * A GRAVAÇÃO do proxy de saída — por número (`channel_sessions.metadata.proxy`)
 * e o padrão da empresa (`organizations.settings.proxy`).
 *
 * A decisão de QUAL proxy vale é só de `resolverProxyDeSaida`; este arquivo não
 * repete a precedência, só lê e grava. Nenhuma das duas casas pediu migration:
 * `metadata` e `settings` são jsonb que já existem, e a lição da #999 é que um
 * booleano/objeto de tela não paga o preço de coluna nova.
 *
 * ─── O padrão da empresa NÃO reinicia número nenhum ────────────────────────
 *
 * Gravar o padrão da empresa vale para conexões NOVAS e para a próxima
 * reconexão de cada número que não tenha proxy próprio. Aplicar na hora em
 * todos os números seria derrubar sessões `WORKING` de uma instalação inteira
 * por causa de um clique em Configurações — e o cartão de cada número avisa
 * isso antes de salvar.
 *
 * ─── Por número, `WORKING` só sai do ar com confirmação explícita ──────────
 *
 * O PUT de convergência reinicia a sessão (a doc do WAHA é explícita: "it will
 * be stopped and started with the new configuration"). Num número conectado,
 * salvar o proxy sem `confirmar_reconexao` grava a escolha e deixa o número no
 * ar; a aplicação vale na próxima reconexão. Com a confirmação, o operador
 * aceitou a janela de segundos sem canal.
 *
 * ─── O endereço é destino de rede da INSTALAÇÃO ────────────────────────────
 *
 * Quem abre a conexão com o proxy é o transporte da VPS, então um endereço
 * digitado pela empresa que resolva para a rede interna (IP privado,
 * link-local, nome de serviço do compose) é recusado na gravação. A origem é
 * a organização: a lista de destinos internos autorizados NÃO vale aqui.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ehChaveDeCifraAusente } from "@/lib/extensions/segredo-do-modulo";
import type { createAdminClient } from "@/lib/supabase/admin";
import { getWahaClient } from "@/lib/waha/client";
import {
  lerProxyDaEmpresa,
  lerProxyDoCanal,
  normalizarProxyDeSaida,
  precedenciaDoProxy,
  recusaDoDestinoDoProxy,
  proxyParaGravar,
  proxyParaTela,
  PROXY_REMOVIDO,
  SETTINGS_PROXY,
  METADATA_PROXY,
  type ProxyDeSaida,
  type ProxyGravado,
  type ProxyInformado,
  type ProxyParaTela,
  type RecusaDoDestino,
} from "@/lib/channels/proxy-de-saida";

type Admin = ReturnType<typeof createAdminClient>;

export const PROXY_NA_REDE_INTERNA = "Endereço de proxy aponta para a rede interna desta instalação.";
export const PROXY_NAO_RESOLVE = "Não foi possível resolver o endereço do proxy. Confira o nome do servidor.";
export const PROXY_SO_NOME_OU_IPV4 = "O servidor do proxy precisa ser um nome ou um IPv4.";

const FRASE_DA_RECUSA: Record<RecusaDoDestino, string> = {
  rede_interna: PROXY_NA_REDE_INTERNA,
  nao_resolve: PROXY_NAO_RESOLVE,
  ipv6_literal: PROXY_SO_NOME_OU_IPV4,
};

/**
 * Normaliza, recusa destino interno e cifra. Devolve a forma do jsonb e o
 * proxy em memória (com a senha em claro, só para aplicar agora).
 */
async function prepararParaGravar(
  entrada: ProxyInformado,
  senhaAnterior: string | null,
): Promise<{ gravado: ProxyGravado; proxy: ProxyDeSaida } | { erro: string }> {
  const resultado = normalizarProxyDeSaida(entrada, senhaAnterior);
  if (!resultado.ok) return { erro: resultado.motivo };
  const recusa = await recusaDoDestinoDoProxy(resultado.proxy);
  if (recusa) return { erro: FRASE_DA_RECUSA[recusa] };
  try {
    return { gravado: proxyParaGravar(resultado.proxy), proxy: resultado.proxy };
  } catch (erro) {
    if (ehChaveDeCifraAusente(erro)) return { erro: erro.message };
    throw erro;
  }
}

export interface ProxyDoCanalNaTela {
  /** O que está gravado NO NÚMERO. */
  proprio: ProxyParaTela | null;
  /** O padrão da empresa, para a tela poder dizer de onde vem. */
  padrao_da_empresa: ProxyParaTela | null;
  /** O que a sessão vai usar de fato: número, senão empresa, senão nada. */
  efetivo: ProxyParaTela | null;
  origem: "numero" | "empresa" | null;
}

function montarNaTela(proprio: ProxyDeSaida | null, empresa: ProxyDeSaida | null): ProxyDoCanalNaTela {
  const efetivo = precedenciaDoProxy(proprio, empresa);
  return {
    proprio: proxyParaTela(proprio),
    padrao_da_empresa: proxyParaTela(empresa),
    efetivo: proxyParaTela(efetivo),
    origem: efetivo ? (proprio ? "numero" : "empresa") : null,
  };
}

/** Leitura do cartão do número. `null` = canal não encontrado (ou arquivado). */
export async function lerProxyDoCanalConfigurado(
  db: SupabaseClient,
  organizationId: string,
  canalId: string,
): Promise<ProxyDoCanalNaTela | null> {
  const [{ data: canal, error }, { data: org }] = await Promise.all([
    db.from("channel_sessions")
      .select("metadata")
      .eq("organization_id", organizationId)
      .eq("id", canalId)
      .is("archived_at", null)
      .maybeSingle(),
    db.from("organizations").select("settings").eq("id", organizationId).maybeSingle(),
  ]);
  if (error || !canal) return null;
  return montarNaTela(
    lerProxyDoCanal((canal as { metadata?: unknown }).metadata),
    lerProxyDaEmpresa((org as { settings?: unknown } | null)?.settings),
  );
}

export interface ResultadoDoProxyDoCanal extends ProxyDoCanalNaTela {
  /** `false` = gravado, mas a sessão existente segue com a config antiga. */
  aplicado: boolean;
  /** Por que não foi aplicado agora — a tela usa isto para não prometer demais. */
  motivo: "working_sem_confirmacao" | "transporte_indisponivel" | "sessao_nao_aplicou" | null;
}

/**
 * Grava (ou remove, com `entrada === null`) o proxy do número.
 *
 * `confirmarReconexao` só tem efeito num canal `WORKING`; nos outros estados a
 * convergência é oportunista e não derruba nada que esteja atendendo.
 */
export async function salvarProxyDoCanal(
  db: SupabaseClient,
  organizationId: string,
  canalId: string,
  entrada: ProxyInformado | null,
  confirmarReconexao: boolean,
): Promise<ResultadoDoProxyDoCanal | { erro: string } | null> {
  const { data: canal, error } = await db
    .from("channel_sessions")
    .select("metadata, waha_session_name, status")
    .eq("organization_id", organizationId)
    .eq("id", canalId)
    .is("archived_at", null)
    .maybeSingle();
  if (error || !canal) return null;
  const linha = canal as { metadata?: Record<string, unknown> | null; waha_session_name?: string | null; status?: string | null };
  const metadata = { ...((linha.metadata ?? {}) as Record<string, unknown>) };

  let proprio: ProxyDeSaida | null = null;
  if (entrada) {
    const preparado = await prepararParaGravar(entrada, lerProxyDoCanal(metadata)?.senha ?? null);
    if ("erro" in preparado) return preparado;
    proprio = preparado.proxy;
    metadata[METADATA_PROXY] = preparado.gravado;
  } else if (METADATA_PROXY in metadata) {
    delete metadata[METADATA_PROXY];
    // Sem a marca, a próxima reconexão não saberia que deve tirar o proxy.
    metadata[PROXY_REMOVIDO] = true;
  }

  const { error: erroAoGravar } = await db
    .from("channel_sessions")
    .update({ metadata })
    .eq("organization_id", organizationId)
    .eq("id", canalId)
    .select("id")
    .maybeSingle();
  if (erroAoGravar) return null;

  const { data: org } = await db.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  const empresa = lerProxyDaEmpresa((org as { settings?: unknown } | null)?.settings);
  const tela = montarNaTela(proprio, empresa);
  // O que a sessão passa a usar: o próprio, senão o padrão da empresa. Remover
  // o próprio com padrão configurado aplica o padrão, não "sem proxy".
  const efetivo = precedenciaDoProxy(proprio, empresa);

  const working = linha.status === "WORKING";
  if (working && !confirmarReconexao) {
    return { ...tela, aplicado: false, motivo: "working_sem_confirmacao" };
  }
  const cliente = getWahaClient();
  if (!cliente || !linha.waha_session_name) {
    return { ...tela, aplicado: false, motivo: "transporte_indisponivel" };
  }
  // `forcarProxy`: este caminho é o do operador confirmando na tela e não
  // depende da comparação — nem numa versão do WAHA que não devolva a senha.
  const aplicado = await cliente.convergirConfigDaSessao(linha.waha_session_name, { proxy: efetivo, forcarProxy: true });
  return { ...tela, aplicado, motivo: aplicado ? null : "sessao_nao_aplicou" };
}

/** O padrão da empresa, como a tela de Conexões o lê. */
export async function lerProxyPadraoDaEmpresa(
  db: SupabaseClient,
  organizationId: string,
): Promise<ProxyParaTela | null> {
  const { data } = await db.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  return proxyParaTela(lerProxyDaEmpresa((data as { settings?: unknown } | null)?.settings));
}

/**
 * Grava (ou remove) o padrão da empresa. Leitura-modifica-escrita do `settings`
 * — a mesma troca de uma chave só que as outras ações de Configurações fazem.
 */
export async function salvarProxyPadraoDaEmpresa(
  db: Admin,
  organizationId: string,
  entrada: ProxyInformado | null,
): Promise<{ proxy: ProxyParaTela | null } | { erro: string } | null> {
  const { data, error } = await db.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  if (error || !data) return null;
  const settings = { ...(((data as { settings?: Record<string, unknown> | null }).settings ?? {}) as Record<string, unknown>) };
  if (entrada) {
    const preparado = await prepararParaGravar(entrada, lerProxyDaEmpresa(settings)?.senha ?? null);
    if ("erro" in preparado) return preparado;
    settings[SETTINGS_PROXY] = preparado.gravado;
  } else if (SETTINGS_PROXY in settings) {
    delete settings[SETTINGS_PROXY];
    // Os números que herdavam o padrão tiram o proxy na próxima reconexão.
    settings[PROXY_REMOVIDO] = true;
  }
  const { error: erroAoGravar } = await db
    .from("organizations")
    .update({ settings })
    .eq("id", organizationId)
    .select("id")
    .maybeSingle();
  if (erroAoGravar) return null;
  return { proxy: proxyParaTela(lerProxyDaEmpresa(settings)) };
}
