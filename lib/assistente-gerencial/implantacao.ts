import "server-only";
import { z } from "zod";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { canalDesativado } from "@/lib/channels/desativado";
import { termo, Impedimento, type ContextoPlano } from "./preparar-plano";
import type { Recurso } from "./implantacao-schema";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { entraPorPacote } from "@/lib/mcp/tools/pacotes";
import { excedeuTeto } from "@/lib/mcp/tools/selecao-por-pacote";
import { TOOL_CATALOG, deCapacidadeDesligada, deModuloDesligado } from "@/lib/mcp/tools/catalog";
import { IDS_DO_HARNESS } from "@/lib/mcp/tools/ferramentas-do-harness";
import { IDS_DO_ADMINISTRADOR } from "@/lib/mcp/tools/ferramentas-do-administrador";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

export const consultaDeImplantacao = z.strictObject({
  funil: z.string().trim().min(1).max(80).nullable(),
  pacote: z.enum(["atender", "vender", "reter", "escalar", "organizar", "evoluir"]).nullable(),
});
async function catalogoDaEmpresa(org: string) {
  const db = createAdminClient();
  const [modulos, capacidades, { allTools }] = await Promise.all([
    modulosLigados(db, org),
    capacidadesDaOrganizacao(db, org),
    import("@/lib/mcp/tools"),
  ]);
  const executaveis = new Set(
    allTools.filter((t) => roleAtLeast("ai_operator", t.requiresRole)).map((t) => t.name),
  );
  return TOOL_CATALOG.filter(
    (t) =>
      entraPorPacote(t.risco) &&
      !t.apenasHumano &&
      !IDS_DO_HARNESS.has(t.name) &&
      !IDS_DO_ADMINISTRADOR.has(t.name) &&
      executaveis.has(t.name) &&
      !deModuloDesligado(t.name, modulos) &&
      !deCapacidadeDesligada(t.name, capacidades),
  );
}
export async function validarFerramentasDoRascunho(org: string, ids: readonly string[]) {
  if (!ids.length) return;
  const disponiveis = new Set((await catalogoDaEmpresa(org)).map((t) => t.name));
  if (
    excedeuTeto(ids) ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !disponiveis.has(id))
  )
    throw new Impedimento(
      "Uma capacidade está indisponível para este agente. Consulte o catálogo da empresa e revise o pedido.",
    );
}

const permissoes = {
  funil: "crm_pipelines",
  agente: "ai_agents",
  material: "ai_knowledge",
  automacao: "automation_rules",
  fluxo: "followup_flows",
  canal: "channel_sessions",
  credencial: "ai_credentials",
  etapas: "pipeline_stages",
} as const;
async function autorizado(c: ContextoPlano, recurso: keyof typeof permissoes) {
  const a = await requireRole(recurso === "agente" || recurso === "canal" ? "admin" : "manager", {
    requestId: c.requestId,
    resource: permissoes[recurso],
  });
  return a.ok && a.user.id === c.usuario && a.org.orgId === c.org;
}
export async function permitir(c: ContextoPlano, tipo: Recurso["recurso"]) {
  if (!(await autorizado(c, tipo)) || (tipo === "funil" && !(await autorizado(c, "etapas"))))
    throw new Impedimento("Sem permissão para esta operação.");
}

export async function dependencias(c: ContextoPlano) {
  const [verCanais, verChaves] = await Promise.all([
    autorizado(c, "canal"),
    autorizado(c, "credencial"),
  ]);
  const [canais, chaves] = await Promise.all([
    verCanais
      ? c.db
          .from("channel_sessions")
          .select("metadata")
          .eq("organization_id", c.org)
          .in("provider", [...PROVIDERS_DE_MENSAGEM])
          .is("archived_at", null)
          .eq("status", "WORKING")
      : null,
    verChaves
      ? c.db
          .from("ai_provider_credentials_safe")
          .select("id")
          .eq("organization_id", c.org)
          .eq("is_active", true)
          .is("validation_error", null)
          .not("validated_at", "is", null)
          .limit(1)
      : null,
  ]);
  return {
    canal: canais?.data?.some((x) => !canalDesativado(x.metadata)) ?? null,
    credencial: chaves?.data ? !!chaves.data.length : null,
  };
}

// Nomes e estados apenas. Não repassar instruções, senhas, números ou conteúdos de materiais ao modelo.
export async function consultarImplantacao(
  c: ContextoPlano,
  p: z.infer<typeof consultaDeImplantacao>,
) {
  const [ag, fu, ma, fl, au, et] = await Promise.all(
    (["agente", "funil", "material", "fluxo", "automacao", "etapas"] as const).map((t) =>
      autorizado(c, t),
    ),
  );
  const funis = c.db
    .from("crm_pipelines")
    .select("id,name")
    .eq("organization_id", c.org)
    .eq("is_archived", false);
  const [agentes, lista, materiais, fluxos, regras, estado, catalogo] = await Promise.all([
    ag
      ? c.db
          .from("ai_agents")
          .select("name,paused_at,published_version_id")
          .eq("organization_id", c.org)
          .is("archived_at", null)
          .limit(31)
          .throwOnError()
      : null,
    fu ? (p.funil ? funis.ilike("name", termo(p.funil)) : funis).limit(31).throwOnError() : null,
    ma
      ? c.db
          .from("ai_knowledge_sources")
          .select("name,last_index_status")
          .eq("organization_id", c.org)
          .eq("is_active", true)
          .limit(31)
          .throwOnError()
      : null,
    fl
      ? c.db
          .from("followup_flow_pointers")
          .select("name,status")
          .eq("organization_id", c.org)
          .eq("surface", "followup")
          .limit(31)
          .throwOnError()
      : null,
    au
      ? c.db
          .from("automation_rules")
          .select("name,is_active")
          .eq("organization_id", c.org)
          .limit(31)
          .throwOnError()
      : null,
    dependencias(c),
    ag && p.pacote ? catalogoDaEmpresa(c.org) : [],
  ]);
  const etapas =
    lista?.data.length && et
      ? await c.db
          .from("crm_stages")
          .select("pipeline_id,name")
          .eq("organization_id", c.org)
          .in(
            "pipeline_id",
            lista.data.map((f) => f.id),
          )
          .eq("is_archived", false)
          .order("position")
          .throwOnError()
      : null;
  return {
    amostra_por_tipo: 31,
    canal_em_funcionamento: estado.canal,
    credencial_validada_cadastrada: estado.credencial,
    agentes:
      agentes?.data.map((a) => ({
        nome: a.name,
        pausado: !!a.paused_at,
        publicado: !!a.published_version_id,
      })) ?? null,
    funis:
      lista?.data.map((f) => ({
        nome: f.name,
        etapas: etapas?.data.filter((e) => e.pipeline_id === f.id).map((e) => e.name) ?? null,
      })) ?? null,
    materiais: materiais?.data ?? null,
    acompanhamentos: fluxos?.data ?? null,
    automacoes: regras?.data ?? null,
    capacidades: catalogo
      .filter((t) => p.pacote && t.pacotes.includes(p.pacote))
      .map((t) => ({ id: t.name, capacidade: t.rotulo, efeito: t.explicacao })),
  };
}
