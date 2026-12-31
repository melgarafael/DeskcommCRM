import { redirect } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { moduloDaEmpresaLigado } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { PipelinesClient, type EtapaDoFunil, type PipelineRow } from "./_client";
import { BlueprintDeFunis } from "./_blueprint-de-funis";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

/**
 * ⚠️ A PÁGINA É manager+, O EDITOR DE VOCABULÁRIO CONTINUA admin.
 *
 * O mapeamento do funil do agente mora aqui, e a rota que o grava exige manager
 * — é configuração de operação, não de estrutura da empresa. O Painel de
 * Evolução (também manager+) manda o dono da operação para cá quando aponta a
 * lacuna; se a página seguisse admin-only, o CTA levaria metade dos usuários
 * autorizados a um 403 e o ciclo "vejo o problema → conserto" morreria no meio.
 *
 * O editor de vocabulário/custom fields NÃO afrouxou: `updatePipelineConfig`
 * continua recusando quem não é admin no servidor, e a UI dele só é renderizada
 * para admin — esconder o que a ação recusaria é honestidade, não permissão nova.
 */
export default async function PipelinesSettingsPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!(user.is_platform_admin && !user.support) && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect("/403");
  }
  const podeEditarConfig =
    (user.is_platform_admin && !user.support) || ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;

  const supabase = await createClient();
  const { data } = await supabase
    .from("crm_pipelines")
    .select("id, name, slug, vocabulary, settings, is_default, is_client_pipeline")
    .eq("organization_id", activeOrg.orgId)
    .eq("is_archived", false)
    .order("position");

  const pipelines = (data ?? []) as PipelineRow[];

  // AS ETAPAS DE CADA FUNIL entram para o editor de `obrigatorio_em` (#1536):
  // sem elas a tela não tem o que oferecer como "exigir ao entrar aqui". A
  // leitura é a mesma da página (mesmo cliente, mesma organização) e vem PRONTA
  // do servidor: o editor não espera rede nenhuma para renderizar.
  //
  // `is_won`/`is_lost` entram POR CAUSA DA ENTRADA DO INBOX (#3011): card novo
  // não nasce em "Ganho", então a tela precisa saber quais etapas são de
  // FECHAMENTO para não oferecê-las como etapa de entrada.
  const { data: etapas } = await supabase
    .from("crm_stages")
    .select("id, pipeline_id, name, is_archived, is_won, is_lost")
    .eq("organization_id", activeOrg.orgId)
    .order("position", { ascending: true });
  const etapasPorFunil: Record<string, EtapaDoFunil[]> = {};
  for (const e of (etapas ?? []) as Array<EtapaDoFunil & { pipeline_id: string }>) {
    (etapasPorFunil[e.pipeline_id] ??= []).push(e);
  }
  const idioma = user.idioma;
  // #1907: sem o módulo `financeiro` não há comanda, e o interruptor do ganho some.
  // #5178: o mesmo quando a EMPRESA desligou as Comandas.
  const comandaDisponivel =
    podeEditarConfig && (await moduloDaEmpresaLigado(createAdminClient(), activeOrg.orgId, "comandas"));

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <CabecalhoDaSubTela titulo={traduzir("Etapas do funil", idioma)} idioma={idioma}>
        <p className="text-sm text-muted-foreground">
          {traduzir("Para onde o agente leva o card em cada passo do atendimento", idioma)}
          {podeEditarConfig
            ? traduzir(", vocabulário, custom fields e motivos de perda", idioma)
            : ""}
          .
        </p>
      </CabecalhoDaSubTela>
      {/* Exportar/importar (#1995): manager+, a mesma régua desta página. Fica
          fora de `PipelinesClient` porque a organização sem funil é justamente
          quem mais precisa de importar. */}
      <BlueprintDeFunis />
      <PipelinesClient
        pipelines={pipelines}
        etapas={etapasPorFunil}
        podeEditarConfig={podeEditarConfig}
        comandaDisponivel={comandaDisponivel}
      />
    </div>
  );
}
