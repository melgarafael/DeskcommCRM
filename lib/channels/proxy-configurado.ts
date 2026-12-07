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
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { getWahaClient } from "@/lib/waha/client";
import {
  lerProxyDaEmpresa,
  lerProxyDoCanal,
  normalizarProxyDeSaida,
  proxyParaTela,
  resolverProxyDeSaida,
  SETTINGS_PROXY,
  METADATA_PROXY,
  type ProxyDeSaida,
  type ProxyInformado,
  type ProxyParaTela,
} from "@/lib/channels/proxy-de-saida";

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
  const efetivo = resolverProxyDeSaida(
    proprio ? { [METADATA_PROXY]: proprio } : {},
    empresa ? { [SETTINGS_PROXY]: empresa } : {},
  );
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

  let proxy: ProxyDeSaida | null = null;
  if (entrada) {
    const resultado = normalizarProxyDeSaida(entrada, lerProxyDoCanal(metadata)?.senha ?? null);
    if (!resultado.ok) return { erro: resultado.motivo };
    proxy = resultado.proxy;
    metadata[METADATA_PROXY] = proxy;
  } else {
    delete metadata[METADATA_PROXY];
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
  const tela = montarNaTela(lerProxyDoCanal(metadata), empresa);

  const working = linha.status === "WORKING";
  if (working && !confirmarReconexao) {
    return { ...tela, aplicado: false, motivo: "working_sem_confirmacao" };
  }
  const cliente = getWahaClient();
  if (!cliente || !linha.waha_session_name) {
    return { ...tela, aplicado: false, motivo: "transporte_indisponivel" };
  }
  // `forcarProxy`: a senha não volta na leitura da config do WAHA, então uma
  // troca SÓ de senha não muda a comparação — este caminho é o do operador
  // confirmando na tela e não depende dela.
  const aplicado = await cliente.convergirConfigDaSessao(linha.waha_session_name, { proxy, forcarProxy: true });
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
  db: SupabaseClient,
  organizationId: string,
  entrada: ProxyInformado | null,
): Promise<{ proxy: ProxyParaTela | null } | { erro: string } | null> {
  const { data, error } = await db.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  if (error || !data) return null;
  const settings = { ...(((data as { settings?: Record<string, unknown> | null }).settings ?? {}) as Record<string, unknown>) };
  if (entrada) {
    const resultado = normalizarProxyDeSaida(entrada, lerProxyDaEmpresa(settings)?.senha ?? null);
    if (!resultado.ok) return { erro: resultado.motivo };
    settings[SETTINGS_PROXY] = resultado.proxy;
  } else {
    delete settings[SETTINGS_PROXY];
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
