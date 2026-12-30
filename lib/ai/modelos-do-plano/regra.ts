/**
 * OS MODELOS QUE O DONO DA INSTALAÇÃO PAGA (cobrança do revendedor).
 *
 * O dono vende o plano e paga a IA. Um cliente que troca o modelo do atendente por um seis vezes
 * mais caro esgota o teto de IA do plano no meio do mês, e as conversas vão para a equipe. Esta
 * lista diz quais modelos podem
 * rodar com a chave da INSTALAÇÃO; com chave própria a empresa usa qualquer um.
 *
 * O dono libera modelos a mais por empresa (`organizations.settings.modelos_extras`); o gasto deles
 * conta no teto de IA do plano da empresa como qualquer outro.
 *
 * Vale só na TROCA (publicar, testar, escolher no painel): o que já está no ar segue no ar.
 * Lista vazia, cobrança desligada ou empresa isenta (sem assinatura) = sem limite.
 *
 * Mora no núcleo, e não em `lib/cobranca`: quem pergunta é a publicação do agente, que existe com ou
 * sem a cobrança instalada. Lê a assinatura direto da tabela.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { lerAmbiente } from "@/lib/instalacao/ambiente";
import { valorDaInstalacao } from "@/lib/instalacao/config";
import { moduloLigado } from "@/lib/instalacao/modulos";

import { idDoModelo, type ModeloOferecido } from "./vocabulario";

export function lerListaDeModelos(bruto: string | null): string[] {
  return [...new Set((bruto ?? "").split(",").map((m) => m.trim()).filter(Boolean))];
}

export async function modelosLiberados(): Promise<string[]> {
  // Só o que a tela gravou: a chave não existe no `.env`.
  const v = await valorDaInstalacao("COBRANCA_MODELOS_DE_IA");
  return lerListaDeModelos(v.fonte === "banco" ? v.valor : null);
}

/** Os modelos a mais desta empresa, liberados pelo dono da instalação. */
export function modelosExtras(settings: unknown): string[] {
  const extras = (settings as { modelos_extras?: unknown } | null)?.modelos_extras;
  return Array.isArray(extras) ? extras.filter((m): m is string => typeof m === "string") : [];
}

/** Os modelos que a chave da instalação alcança, do mais barato ao mais caro. */
export async function catalogoDaInstalacao(admin: SupabaseClient): Promise<ModeloOferecido[]> {
  const comChave = Object.entries(lerAmbiente().chavesDeProvedor).filter(([, tem]) => tem).map(([provedor]) => provedor);
  const { data, error } = await admin
    .from("ai_models")
    .select("provider, model_id, display_name, input_price_per_million_cents, output_price_per_million_cents")
    .in("provider", comChave)
    .eq("supports_tools", true)
    .is("deprecated_at", null)
    .order("input_price_per_million_cents", { ascending: true });
  if (error) throw new Error(`catálogo de modelos ilegível: ${error.code ?? "sem_sqlstate"}`);
  return (data ?? []).map((m) => ({
    id: idDoModelo(m.provider, m.model_id),
    nome: m.display_name,
    entrada: m.input_price_per_million_cents,
    saida: m.output_price_per_million_cents,
  }));
}

/** Tem chave própria ativa e conferida deste provedor? O motor a prefere à da instalação. */
async function temChavePropria(admin: SupabaseClient, orgId: string, provider: string): Promise<boolean> {
  const { data, error } = await admin
    .from("ai_provider_credentials")
    .select("id")
    .eq("organization_id", orgId)
    .eq("provider", provider)
    .eq("is_active", true)
    .not("validated_at", "is", null)
    .limit(1);
  if (error) throw new Error(`chave própria ilegível: ${error.code ?? "sem_sqlstate"}`);
  return (data ?? []).length > 0;
}

/**
 * Os modelos que esta empresa pode usar deste provedor sem chave própria. `null` = qualquer um.
 * O padrão atual da empresa entra sempre: é com ele que ela nasceu, e barrá-lo travaria o início.
 * Erro de banco LANÇA: é uma troca, e quem chama devolve a falha em vez de deixar passar.
 */
export async function modelosDoPlano(admin: SupabaseClient, orgId: string, provider: string): Promise<ReadonlySet<string> | null> {
  const lista = await modelosLiberados();
  if (lista.length === 0 || !(await moduloLigado(admin, "cobranca"))) return null;
  const { data: assinatura, error } = await admin
    .from("cobranca_assinaturas")
    .select("organization_id")
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) throw new Error(`assinatura ilegível: ${error.code ?? "sem_sqlstate"}`);
  if (!assinatura || (await temChavePropria(admin, orgId, provider))) return null;
  const { data: org, error: erroDaOrg } = await admin.from("organizations").select("settings").eq("id", orgId).maybeSingle();
  if (erroDaOrg) throw new Error(`empresa ilegível: ${erroDaOrg.code ?? "sem_sqlstate"}`);
  const llm = (org?.settings as { llm?: { provider?: string; default_model?: string } } | null)?.llm;
  const padrao = llm?.provider && llm.default_model ? [idDoModelo(llm.provider, llm.default_model)] : [];
  return new Set([...lista, ...padrao, ...modelosExtras(org?.settings)]);
}

export interface ModelosDaVersao {
  provider: string;
  model: string;
  credential_id: string | null;
  operator_enabled?: boolean | null;
  operator_model?: string | null;
}

/** Os dois modelos que uma versão gasta: o que conversa e o do operador, quando ligado e diferente. */
function modelosGastos(v: ModelosDaVersao): string[] {
  return [v.model, ...(v.operator_enabled && v.operator_model ? [v.operator_model] : [])].map((m) => idDoModelo(v.provider, m));
}

/** Publicar ou testar esta versão põe a chave da instalação para pagar um modelo fora do plano? */
export async function versaoForaDoPlano(admin: SupabaseClient, orgId: string, agentId: string, versao: ModelosDaVersao): Promise<boolean> {
  if (versao.credential_id !== null) return false;
  const liberados = await modelosDoPlano(admin, orgId, versao.provider);
  if (liberados === null) return false;
  const fora = modelosGastos(versao).filter((m) => !liberados.has(m));
  if (fora.length === 0) return false;
  // Quem já atende com o modelo continua podendo mudar as instruções.
  const { data: agente } = await admin
    .from("ai_agents").select("published_version_id").eq("organization_id", orgId).eq("id", agentId).maybeSingle();
  if (!agente?.published_version_id) return true;
  const { data: noAr } = await admin
    .from("ai_agent_versions")
    .select("provider,model,credential_id,operator_enabled,operator_model")
    .eq("organization_id", orgId)
    .eq("id", agente.published_version_id)
    .maybeSingle();
  const atuais = noAr && noAr.credential_id === null ? modelosGastos(noAr as ModelosDaVersao) : [];
  return fora.some((m) => !atuais.includes(m));
}
