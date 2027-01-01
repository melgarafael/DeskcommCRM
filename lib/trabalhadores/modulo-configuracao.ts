import type { SupabaseClient } from "@supabase/supabase-js";

import { dataNoFuso, inicioDoDia } from "@/lib/relatorios/janela";
import {
  TRABALHADORES_CHAVE,
  trabalhadoresDeclarados,
  type TrabalhadoresDaOrganizacao,
} from "@/lib/schemas/settings";
import type { createAdminClient } from "@/lib/supabase/admin";
import { FUSO_PADRAO, fusoValido } from "@/lib/tempo/fusos";

import { ler } from "./modulo";
import type { Modalidade } from "./contratos";
import type { ConfiguracaoDosTrabalhadores, MudarConfiguracao } from "./respostas";

interface LinhaDaEmpresa {
  settings: Record<string, unknown> | null;
  timezone: string | null;
  updated_at: string;
}

async function lerEmpresa(admin: SupabaseClient, orgId: string): Promise<LinhaDaEmpresa> {
  const linha = await ler<LinhaDaEmpresa | null>(
    admin.from("organizations").select("settings, timezone, updated_at").eq("id", orgId).maybeSingle(),
    "organizations",
  );
  if (!linha) throw new Error("organizations: empresa inexistente");
  return linha;
}

const fusoDe = (linha: Pick<LinhaDaEmpresa, "timezone">) =>
  linha.timezone && fusoValido(linha.timezone) ? linha.timezone : FUSO_PADRAO;

export async function fusoDaEmpresa(admin: SupabaseClient, orgId: string): Promise<string> {
  return fusoDe(await lerEmpresa(admin, orgId));
}

interface UsoDaEmpresa {
  execucoes_hoje: number;
  /** Só o que foi cobrado: com a conta da pessoa não há gasto. Nulo: nada medido no mês. */
  custo_no_mes_microdolares: number | null;
}

/** Execuções iniciadas no mês da empresa: a página é de 1.000 porque o PostgREST corta aí sem avisar. */
async function usoDoMes(admin: SupabaseClient, orgId: string, fuso: string, agora: Date): Promise<UsoDaEmpresa> {
  const hoje = dataNoFuso(agora, fuso);
  const inicioDeHoje = inicioDoDia(hoje, fuso);
  const inicioDoMes = inicioDoDia(`${hoje.slice(0, 8)}01`, fuso).toISOString();
  let execucoes_hoje = 0;
  let custo: number | null = null;
  let depois = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const pagina = await ler<Array<{ id: string; iniciada_em: string; modalidade: Modalidade | null; custo_microdolares: number | string | null }>>(
      admin
        .from("trabalhadores_execucoes")
        .select("id, iniciada_em, modalidade, custo_microdolares")
        .eq("organization_id", orgId)
        .gte("iniciada_em", inicioDoMes)
        .gt("id", depois)
        .order("id", { ascending: true })
        .limit(1000),
      "trabalhadores_execucoes",
    );
    for (const e of pagina) {
      if (new Date(e.iniciada_em) >= inicioDeHoje) execucoes_hoje += 1;
      if (e.modalidade !== "conta" && e.custo_microdolares !== null) custo = (custo ?? 0) + Number(e.custo_microdolares);
    }
    if (pagina.length < 1000) return { execucoes_hoje, custo_no_mes_microdolares: custo };
    depois = pagina[pagina.length - 1]!.id;
  }
}

export async function configuracaoDaEmpresa(
  admin: SupabaseClient,
  orgId: string,
  agora = new Date(),
): Promise<ConfiguracaoDosTrabalhadores> {
  const linha = await lerEmpresa(admin, orgId);
  return { ...trabalhadoresDeclarados(linha.settings), uso: await usoDoMes(admin, orgId, fusoDe(linha), agora) };
}

/** Com a empresa desligada, as telas para onde estes avisos levam não existem. O que eles contam segue no módulo. */
const fecharAvisos = (admin: SupabaseClient, orgId: string) =>
  ler<null>(
    admin
      .from("agent_inbox_items")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("organization_id", orgId)
      .in("ref_kind", ["trabalhadores_proposta", "trabalhadores_rotina"])
      .neq("status", "resolved"),
    "agent_inbox_items",
  );

/**
 * Troca só a chave do módulo em `settings`. O `updated_at` lido vai no filtro: se outra tela gravou no
 * meio, a linha não casa e a leitura recomeça, em vez de apagar a mudança da outra.
 */
export async function gravarConfiguracao(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  autor: string,
  mudanca: MudarConfiguracao,
): Promise<TrabalhadoresDaOrganizacao> {
  for (let tentativa = 0; tentativa < 5; tentativa += 1) {
    const { settings, updated_at } = await lerEmpresa(admin, orgId);
    const bloco = { ...(settings?.[TRABALHADORES_CHAVE] as object | undefined), ...mudanca, alterado_por: autor, alterado_em: new Date().toISOString() };
    const gravadas = await ler<unknown[]>(
      admin
        .from("organizations")
        .update({ settings: { ...settings, [TRABALHADORES_CHAVE]: bloco } })
        .eq("id", orgId)
        .eq("updated_at", updated_at)
        .select("id"),
      "organizations",
    );
    if (gravadas.length === 0) continue;
    if (!mudanca.ativa) await fecharAvisos(admin, orgId);
    return trabalhadoresDeclarados({ [TRABALHADORES_CHAVE]: bloco });
  }
  throw new Error("organizations: a configuração mudou durante a gravação");
}
