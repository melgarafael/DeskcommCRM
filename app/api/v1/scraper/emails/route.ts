import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/scraper/emails — guarda no CRM os e-mails achados por uma busca do Scraper, sem
 * precisar pôr ninguém em funil. Contato que já existe (mesmo telefone ou mesmo e-mail) ganha o
 * e-mail que faltava e a etiqueta do nicho; quem não existe nasce, mesmo sem telefone.
 * Daí em diante eles aparecem em E-mail › Leads com e-mail.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { seScraperDesligado } from "@/lib/scraper/modulo";
import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import { normalizaTelefone } from "@/lib/contacts/csv";

import { linksDaEmpresa, somarLinksNaFicha } from "@/lib/scraper/redes";
import { etiquetaDoNicho, lerEmpresas, normalizarEmail } from "@/lib/scraper/regras";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const pedidoSchema = z.object({ busca_id: z.string().uuid() });

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const desligado = await seScraperDesligado(requestId, authz.org.orgId);
  if (desligado) return desligado;
  const orgId = authz.org.orgId;

  const lido = pedidoSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) return fail("validation_failed", "Busca inválida.", 422, { requestId });

  const supabase = await createClient();
  const { data: busca, error: erroDaBusca } = await supabase
    .from("scraper_buscas")
    .select("id, nicho, empresas, importadas")
    .eq("organization_id", orgId)
    .eq("id", lido.data.busca_id)
    .maybeSingle();
  if (erroDaBusca) return fail("internal_error", erroDaBusca.message, 500, { requestId });
  if (!busca) return fail("not_found", "Busca não encontrada.", 404, { requestId });

  const etiqueta = etiquetaDoNicho(busca.nicho as string);
  const resumo = { novos: 0, atualizados: 0, ja_tinham: 0, erros: 0 };
  const importadas = new Set<string>((busca.importadas as string[] | null) ?? []);

  for (const empresa of lerEmpresas(busca.empresas)) {
    const emails = empresa.emails.split(/[,;\s]+/).map(normalizarEmail).filter((e): e is string => !!e);
    if (!emails.length) continue;
    try {
      const telefone = normalizaTelefone(empresa.phone);
      type Linha = { id: string; email: string | null; tags: string[] | null; custom_fields: Record<string, unknown> | null };
      const colunas = "id, email, tags, custom_fields";
      let contato: Linha | null = null;
      if (telefone) {
        const { data } = await supabase.from("contacts").select(colunas).eq("organization_id", orgId).in("phone_number", phoneLookupVariants(telefone)).limit(1).maybeSingle();
        contato = data as Linha | null;
      }
      if (!contato) {
        const { data } = await supabase.from("contacts").select(colunas).eq("organization_id", orgId).in("email_normalized", emails).limit(1).maybeSingle();
        contato = data as Linha | null;
      }

      // O e-mail é único por organização: usa o primeiro que ninguém mais tem.
      let livre: string | null = null;
      for (const email of emails) {
        const { data: dono } = await supabase.from("contacts").select("id").eq("organization_id", orgId).eq("email_normalized", email).limit(1).maybeSingle();
        if (!dono || dono.id === contato?.id) {
          livre = email;
          break;
        }
      }

      if (contato) {
        const ganhaEmail = !contato.email && !!livre;
        await supabase
          .from("contacts")
          .update({
            tags: [...new Set([...(contato.tags ?? []), etiqueta])],
            custom_fields: somarLinksNaFicha(contato.custom_fields, linksDaEmpresa(empresa)),
            ...(ganhaEmail ? { email: livre } : {}),
          } as never)
          .eq("organization_id", orgId)
          .eq("id", contato.id);
        if (ganhaEmail) resumo.atualizados += 1;
        else resumo.ja_tinham += 1;
      } else if (livre) {
        const { error } = await supabase.from("contacts").insert({
          organization_id: orgId,
          display_name: empresa.title,
          phone_number: telefone || null,
          email: livre,
          source: "scraper",
          tags: [etiqueta],
          custom_fields: linksDaEmpresa(empresa),
          source_metadata: { captacao: { google_maps: empresa.link } },
        });
        if (error) throw new Error(error.message);
        resumo.novos += 1;
      } else {
        resumo.ja_tinham += 1;
      }
      importadas.add(empresa.link);
    } catch {
      resumo.erros += 1;
    }
  }

  await supabase
    .from("scraper_buscas")
    .update({ importadas: [...importadas] } as never)
    .eq("organization_id", orgId)
    .eq("id", busca.id);

  if (resumo.novos + resumo.atualizados > 0) {
    await audit({
      organizationId: orgId,
      actorUserId: authz.user.id,
      action: "contacts.imported",
      resourceType: "scraper_buscas",
      resourceId: busca.id as string,
      requestId,
      metadata: { origem: "scraper_mail", ...resumo },
    });
  }
  return ok({ ...resumo, etiqueta }, { requestId });
}
