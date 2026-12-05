import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/scraper/importar — leva as empresas escolhidas de uma busca para um funil.
 *
 * Cada empresa nasce pelo mesmo `createLeadHandler` de um negócio criado à mão. Nenhuma mensagem
 * sai daqui: quem aborda é a equipe. Quem pediu para não receber contato não volta para o funil.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { createLeadHandler } from "@/app/api/v1/leads/_handler";
import { ApiError } from "@/lib/api/types";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { seScraperDesligado } from "@/lib/scraper/modulo";
import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import { normalizaTelefone } from "@/lib/contacts/csv";
import { traduzir } from "@/lib/i18n/dicionario";
import { validateRequest } from "@/lib/schemas/_validate";
import { linksDaEmpresa, somarLinksNaFicha } from "@/lib/scraper/redes";
import { etiquetaDoNicho, lerEmpresas, normalizarEmail, type EmpresaEncontrada } from "@/lib/scraper/regras";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const ORIGEM = "scraper";

const pedidoSchema = z.object({
  busca_id: z.string().uuid(),
  links: z.array(z.string().min(1)).min(1).max(200),
  pipeline_id: z.string().uuid(),
  stage_id: z.string().uuid(),
});

function descricao(empresa: EmpresaEncontrada, t: (texto: string) => string): string {
  return [
    empresa.category,
    empresa.address,
    empresa.review_count > 0 ? `${t("Nota")}: ${empresa.review_rating} (${empresa.review_count} ${t("avaliações")})` : "",
    empresa.website ? `${t("Site")}: ${empresa.website}` : t("Sem site"),
    empresa.link,
  ]
    .filter(Boolean)
    .join("\n");
}

/** O primeiro e-mail válido que nenhum outro contato usa: o e-mail é único por organização. */
async function emailLivre(supabase: Awaited<ReturnType<typeof createClient>>, orgId: string, emails: string): Promise<string | null> {
  for (const bruto of emails.split(/[,;\s]+/)) {
    const email = normalizarEmail(bruto);
    if (!email) continue;
    const { count } = await supabase
      .from("contacts")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("email_normalized", email);
    if (!count) return email;
  }
  return null;
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_leads" });
  if (!authz.ok) return authz.response;
  const desligado = await seScraperDesligado(requestId, authz.org.orgId);
  if (desligado) return desligado;
  const orgId = authz.org.orgId;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  let pedido;
  try {
    pedido = await validateRequest(pedidoSchema, req);
  } catch (err) {
    if (err instanceof ApiError) return fail(err.code, err.message, err.status, { requestId });
    throw err;
  }

  const supabase = await createClient();
  const { data: busca, error: erroDaBusca } = await supabase
    .from("scraper_buscas")
    .select("id, nicho, empresas, importadas")
    .eq("organization_id", orgId)
    .eq("id", pedido.busca_id)
    .maybeSingle();
  if (erroDaBusca) return fail("internal_error", t("Não foi possível ler a busca."), 500, { requestId });
  if (!busca) return fail("not_found", t("Busca não encontrada."), 404, { requestId });

  const pedidos = new Set(pedido.links);
  const escolhidas = lerEmpresas(busca.empresas).filter((empresa) => pedidos.has(empresa.link));

  const etiqueta = etiquetaDoNicho(busca.nicho);

  const resumo = { criados: 0, ja_no_funil: 0, bloqueados: 0, erros: 0 };
  const importadas = new Set<string>((busca.importadas as string[] | null) ?? []);

  for (const empresa of escolhidas) {
    try {
      const telefone = normalizaTelefone(empresa.phone);
      let contatoId: string | null = null;
      if (telefone) {
        const { data: existente } = await supabase
          .from("contacts")
          .select("id, is_blocked, tags, custom_fields, email")
          .eq("organization_id", orgId)
          .in("phone_number", phoneLookupVariants(telefone))
          .limit(1)
          .maybeSingle();
        if (existente?.is_blocked) {
          resumo.bloqueados += 1;
          continue;
        }
        contatoId = (existente?.id as string | undefined) ?? null;
        if (existente) {
          // Quem já era contato ganha os links que faltam e a etiqueta do nicho.
          await supabase
            .from("contacts")
            .update({
              tags: [...new Set([...(existente.tags ?? []), etiqueta])],
              custom_fields: somarLinksNaFicha(existente.custom_fields as Record<string, unknown> | null, linksDaEmpresa(empresa)),
              ...(existente.email ? {} : { email: await emailLivre(supabase, orgId, empresa.emails) }),
            } as never)
            .eq("organization_id", orgId)
            .eq("id", existente.id);
        }
        if (contatoId) {
          const { count } = await supabase
            .from("crm_leads")
            .select("id", { count: "exact", head: true })
            .eq("organization_id", orgId)
            .eq("pipeline_id", pedido.pipeline_id)
            .eq("contact_id", contatoId);
          if ((count ?? 0) > 0) {
            resumo.ja_no_funil += 1;
            importadas.add(empresa.link);
            continue;
          }
        } else {
          const { data: criado, error } = await supabase
            .from("contacts")
            .insert({
              organization_id: orgId,
              display_name: empresa.title,
              phone_number: telefone,
              email: await emailLivre(supabase, orgId, empresa.emails),
              source: ORIGEM,
              tags: [etiqueta],
              custom_fields: linksDaEmpresa(empresa),
              source_metadata: { captacao: { google_maps: empresa.link } },
            })
            .select("id")
            .single();
          if (error) throw new Error(error.message);
          contatoId = criado.id as string;
        }
      }

      await createLeadHandler(
        supabase,
        { organization_id: orgId, actor: { type: "user", id: authz.user.id }, requestId },
        {
          pipeline_id: pedido.pipeline_id,
          stage_id: pedido.stage_id,
          title: empresa.title,
          description: descricao(empresa, t),
          contact_id: contatoId,
          tags: [etiqueta],
          source: ORIGEM,
        } as Parameters<typeof createLeadHandler>[2],
      );
      resumo.criados += 1;
      importadas.add(empresa.link);
    } catch (err) {
      // Etapa de outra organização reprova todas as linhas do mesmo jeito: para na primeira.
      if (err instanceof ApiError && (err.status === 404 || err.status === 422)) {
        return fail(err.code, err.message, err.status, { requestId });
      }
      resumo.erros += 1;
    }
  }

  await createAdminClient()
    .from("scraper_buscas")
    .update({ importadas: [...importadas] })
    .eq("organization_id", orgId)
    .eq("id", busca.id);

  await audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "lead.imported",
    resourceType: "crm_leads",
    requestId,
    metadata: { via: ORIGEM, busca_id: busca.id, pipeline_id: pedido.pipeline_id, stage_id: pedido.stage_id, ...resumo },
  });
  return ok(resumo, { requestId });
}
