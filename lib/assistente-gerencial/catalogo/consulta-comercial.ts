import "server-only";
import { z } from "zod";
import { NextRequest } from "next/server";
import { GET as metricas } from "@/app/api/v1/campaigns/[id]/metrics/route";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireRole } from "@/lib/auth/require-role";
import { acesso, termo, Impedimento, type ContextoPlano } from "./preparar-plano";

export const areasComerciais = {
  empresas: ["/app/companies", "companies"],
  produtos: ["/app/products", "catalog_products"],
  propostas: ["/app/proposals", "crm_proposals"],
  prospeccao: ["/app/prospecting", "prospecting"],
  campanhas: ["/app/campaigns", "campaigns"],
  contatos: ["/app/contacts", "contacts"],
  negocios_do_contato: ["/app/kanban", "crm_leads"],
  negocios: ["/app/kanban", "crm_leads"],
  funis: ["/app/kanban", "pipelines"],
  tarefas: ["/app/tasks", "crm_tasks"],
} as const;
export const pedidoConsultaComercial = z.strictObject({
  area: z.enum(areasComerciaisKeys()),
  nome: z.string().trim().min(1).max(200).nullable(),
});
function areasComerciaisKeys() {
  return Object.keys(areasComerciais) as (keyof typeof areasComerciais)[];
}
function pagina<T>(registros: T[]) {
  return { registros: registros.slice(0, 20), parcial: registros.length > 20 };
}
export async function consultarComercial(
  c: ContextoPlano,
  q: z.infer<typeof pedidoConsultaComercial>,
  telas: readonly string[],
) {
  const [tela, recurso] = areasComerciais[q.area];
  if (!telas.includes(tela)) throw new Impedimento("Sem permissão para esta operação.");
  await acesso(c, recurso);
  const nome = q.nome ? termo(q.nome) : "%";
  switch (q.area) {
    case "empresas":
      return pagina(
        (
          await c.db
            .from("companies")
            .select("trade_name,legal_name,city,state")
            .eq("organization_id", c.org)
            .ilike("trade_name", nome)
            .order("id")
            .limit(21)
            .throwOnError()
        ).data,
      );
    case "produtos":
      return pagina(
        (
          await c.db
            .from("catalog_products")
            .select("codigo,nome,preco_cents,moeda,quantidade,controla_estoque,ativo")
            .eq("organization_id", c.org)
            .ilike("nome", nome)
            .order("id")
            .limit(21)
            .throwOnError()
        ).data,
      );
    case "contatos":
      return pagina(
        (
          await c.db
            .from("contacts")
            .select("name,display_name")
            .eq("organization_id", c.org)
            .eq("is_personal", false)
            .eq("is_anonymized", false)
            .is("is_merged_into", null)
            .ilike("name", nome)
            .order("id")
            .limit(21)
            .throwOnError()
        ).data,
      );
    case "negocios_do_contato": {
      if (!telas.includes("/app/contacts") || !q.nome)
        throw new Impedimento("Informe o contato e confira a permissão de leitura da ficha.");
      await acesso(c, "contacts");
      const { data } = await c.db
        .from("crm_leads")
        .select(
          "title,status,contacts!crm_leads_contact_id_fkey!inner(name),crm_pipelines!crm_leads_pipeline_id_fkey!inner(name),crm_stages!crm_leads_stage_id_fkey!inner(name)",
        )
        .eq("organization_id", c.org)
        .eq("crm_pipelines.organization_id", c.org)
        .eq("crm_pipelines.is_archived", false)
        .eq("crm_stages.organization_id", c.org)
        .eq("crm_stages.is_archived", false)
        .eq("contacts.organization_id", c.org)
        .eq("contacts.is_personal", false)
        .eq("contacts.is_anonymized", false)
        .is("contacts.is_merged_into", null)
        .ilike("contacts.name", nome)
        .eq("status", "open")
        .order("id")
        .limit(21)
        .throwOnError();
      return pagina(data);
    }
    case "negocios":
      return pagina(
        (
          await c.db
            .from("crm_leads")
            .select("title,status,contacts!crm_leads_contact_id_fkey!inner(name)")
            .eq("organization_id", c.org)
            .eq("contacts.organization_id", c.org)
            .eq("contacts.is_personal", false)
            .eq("contacts.is_anonymized", false)
            .ilike("title", nome)
            .order("id")
            .limit(21)
            .throwOnError()
        ).data,
      );
    case "funis":
      return pagina(
        (
          await c.db
            .from("crm_pipelines")
            .select("name,crm_stages!crm_stages_pipeline_id_fkey(name,position)")
            .eq("organization_id", c.org)
            .eq("crm_stages.organization_id", c.org)
            .eq("crm_stages.is_archived", false)
            .eq("is_archived", false)
            .ilike("name", nome)
            .order("id")
            .limit(21)
            .throwOnError()
        ).data,
      );
    case "tarefas":
      return {
        escopo: "Tarefas atribuídas à pessoa da sessão",
        ...pagina(
          (
            await c.db
              .from("crm_tasks")
              .select("title,status,due_date")
              .eq("organization_id", c.org)
              .eq("assigned_to", c.usuario)
              .ilike("title", nome)
              .order("due_date")
              .order("id")
              .limit(21)
              .throwOnError()
          ).data,
        ),
      };
    case "propostas":
      return pagina(
        (
          await c.db
            .from("crm_proposals")
            .select("titulo,status,total_cents,moeda,valid_until,contacts!inner(name)")
            .eq("organization_id", c.org)
            .eq("contacts.organization_id", c.org)
            .eq("contacts.is_personal", false)
            .eq("contacts.is_anonymized", false)
            .ilike("titulo", nome)
            .order("id")
            .limit(21)
            .throwOnError()
        ).data,
      );
    case "prospeccao": {
      const auth = await requireRole("admin", { requestId: c.requestId, resource: recurso });
      if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
        throw new Impedimento("Sem permissão para esta operação.");
      const db = createAdminClient();
      const { data: listas } = await db
        .from("prospecting_campaigns")
        .select("id,name,status,search_status")
        .eq("organization_id", c.org)
        .ilike("name", nome)
        .order("created_at", { ascending: false })
        .order("id")
        .limit(21)
        .throwOnError();
      if (!q.nome || listas.length !== 1) return pagina(listas);
      const { data } = await db
        .from("prospecting_candidates")
        .select("empresa:data->>name,status,selected")
        .eq("organization_id", c.org)
        .eq("campaign_id", listas[0]!.id)
        .order("id")
        .limit(21)
        .throwOnError();
      return { ...pagina(listas), empresas: pagina(data) };
    }
    case "campanhas": {
      const { data } = await c.db
        .from("campaigns")
        .select("id,name,status,base_legal,snapshot_total,snapshot_eligible,snapshot_excluded")
        .eq("organization_id", c.org)
        .ilike("name", nome)
        .order("created_at", { ascending: false })
        .order("id")
        .limit(21)
        .throwOnError();
      if (!q.nome || data.length !== 1) return pagina(data);
      const id = data[0]!.id;
      const res = await metricas(
        new NextRequest("http://localhost/api/v1/campaigns/" + id + "/metrics"),
        { params: Promise.resolve({ id }) },
      );
      if (!res.ok) return { ...pagina(data), recibos: "indisponiveis" };
      const { contagem, parcial } = (await res.json()).data;
      return { ...pagina(data), contagem, contagem_parcial: parcial };
    }
  }
}
