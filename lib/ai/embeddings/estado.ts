/**
 * O estado da chave da base de conhecimento, como a tela o recebe.
 *
 * Um só construtor para a página (render de servidor) e para
 * `GET /api/v1/ai/knowledge/chave` (o polling do hook): eram dois blocos iguais,
 * e um campo novo em só um deles faria a tela mudar de resposta no primeiro
 * refetch.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  AVISO_SERVICO_COMPATIVEL_SEM_CHAVE,
  BindingDeEmbeddingIlegivelError,
  EXPLICACAO_DA_ORIGEM,
  FamiliaDaBaseIlegivelError,
  familiaDaBase,
  pontoEscolheuServicoCompativel,
  provedorDaBase,
  resolverChaveDeEmbedding,
  type ProvedorDaBase,
} from "@/lib/ai/embeddings/chave";

export interface EstadoDaChave {
  pode_indexar: boolean;
  origem: string | null;
  explicacao: string | null;
  chave_em_uso: string | null;
  avisos: string[];
  /** Quem prepara a base: a família gravada ou indexada; sem ela, a da chave. `null` sem nenhuma. */
  provedor: ProvedorDaBase | null;
  /**
   * A base tem família e a chave dela sumiu (removida, desativada, inválida).
   * Outra família com chave NÃO assume sozinha — a tela diz isto e oferece a
   * troca explícita, que refaz a base.
   */
  familia_sem_chave: ProvedorDaBase | null;
  /**
   * O painel escolheu o serviço compatível com OpenAI e a chave dele não serve.
   * A tela diz isso e NÃO oferece outro provedor: a pessoa escolheu não usá-lo.
   */
  servico_compativel_sem_chave: boolean;
  /** Para onde dá para trocar AGORA (há chave utilizável do outro lado); `null` = nenhum. */
  pode_trocar_para: ProvedorDaBase | null;
  credenciais_embedding: Array<{
    id: string;
    provider: "openai" | "openrouter" | "google";
    label: string;
    api_key_last4: string | null;
    validated_at: string | null;
    validation_error: string | null;
    is_active: boolean;
  }>;
}

export const AVISO_DA_FAMILIA_ILEGIVEL =
  "Não consegui confirmar agora com que provedor a base é preparada. Recarregue em instantes.";

export const AVISO_DA_ESCOLHA_ILEGIVEL =
  "Não consegui confirmar agora qual chave o painel de Provedores escolheu para o material. Recarregue em instantes.";

export async function montarEstadoDaChave(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<EstadoDaChave> {
  // A tela é INFORMAÇÃO: se a família não pôde ser lida, ela ainda mostra a
  // chave e diz que não sabe o provedor — sem oferecer troca nenhuma.
  let familia: ProvedorDaBase | null = null;
  let familiaIlegivel = false;
  try {
    familia = (await familiaDaBase(organizationId))?.familia ?? null;
  } catch (err) {
    if (!(err instanceof FamiliaDaBaseIlegivelError)) throw err;
    familiaIlegivel = true;
  }
  // Sem a escolha do painel, a tela não afirma chave nenhuma — nem que ela
  // sumiu, nem para onde trocar.
  let escolhaIlegivel = false;
  const chaveDa = async (f: ProvedorDaBase | null) => {
    try {
      return await resolverChaveDeEmbedding(organizationId, "embedding_indexar", { familia: f });
    } catch (err) {
      if (!(err instanceof BindingDeEmbeddingIlegivelError)) throw err;
      escolhaIlegivel = true;
      return null;
    }
  };
  const [chave, { data }] = await Promise.all([
    chaveDa(familia),
    supabase
      .from("ai_provider_credentials_safe")
      .select("id, provider, label, api_key_last4, validated_at, validation_error, is_active")
      .eq("organization_id", organizationId)
      .in("provider", ["openai", "openrouter", "google"])
      .order("created_at", { ascending: true }),
  ]);
  const credenciais = (data ?? []) as EstadoDaChave["credenciais_embedding"];
  const provedor = familiaIlegivel ? null : (familia ?? (chave ? provedorDaBase(chave) : null));

  // A troca só é oferecida quando a OUTRA família tem chave utilizável agora.
  const outra: ProvedorDaBase | null =
    provedor === "openai" ? "google" : provedor === "google" ? "openai" : null;
  let servicoCompativelSemChave = false;
  if (chave === null && !escolhaIlegivel) {
    try {
      servicoCompativelSemChave = await pontoEscolheuServicoCompativel(organizationId, "embedding_indexar");
    } catch (err) {
      if (!(err instanceof BindingDeEmbeddingIlegivelError)) throw err;
      escolhaIlegivel = true;
    }
  }
  const podeTrocarPara =
    outra && !escolhaIlegivel && !servicoCompativelSemChave && (await chaveDa(outra)) ? outra : null;

  return {
    pode_indexar: chave !== null,
    origem: chave?.origem ?? null,
    explicacao: chave ? EXPLICACAO_DA_ORIGEM[chave.origem] : null,
    chave_em_uso: chave?.rotulo ?? null,
    avisos: [
      ...(chave?.avisos ?? []),
      ...(familiaIlegivel ? [AVISO_DA_FAMILIA_ILEGIVEL] : []),
      ...(escolhaIlegivel ? [AVISO_DA_ESCOLHA_ILEGIVEL] : []),
      ...(servicoCompativelSemChave ? [AVISO_SERVICO_COMPATIVEL_SEM_CHAVE] : []),
    ],
    provedor,
    familia_sem_chave:
      familia !== null && chave === null && !escolhaIlegivel && !servicoCompativelSemChave ? familia : null,
    servico_compativel_sem_chave: servicoCompativelSemChave,
    pode_trocar_para: podeTrocarPara,
    credenciais_embedding: credenciais,
  };
}
