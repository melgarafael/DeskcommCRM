/**
 * /api/v1/leads/[id]/contatos-relacionados — as outras pessoas do negócio.
 *
 *   GET    — o leitor (a F1 da #1506).
 *   POST   — o escritor: liga um contato ao negócio, com papel.
 *   DELETE — desliga o vínculo.
 *
 * POR QUE ESTA ROTA EXISTE: o negócio guarda UM contato (`crm_leads.contact_id`)
 * e as outras pessoas viram texto na descrição. O schema já prevê o vínculo —
 * `crm_lead_links` com `target_kind='contact'` (Spec 02 §2.6) — mas nada no
 * produto lê `target_kind='contact'`: nem escritor, nem leitor. Escola (aluno +
 * responsável), clínica (paciente + quem paga) e imobiliária (casal + corretor)
 * cabem todos aqui, sem tabela nova e sem migration.
 *
 * O ESCRITOR É A FATIA 1 DA #3083. Antes dele a lista do dossiê só sabia LER:
 * `INSERT` em `crm_lead_links` com `target_kind='contact'` não existia em lugar
 * nenhum do produto (o escritor da Agenda grava `appointment`; ver o
 * `_handler.ts` de `agenda/agendamentos`), então adicionar, remover ou dar
 * papel a um participante era impossível pela tela.
 *
 * AS REGRAS (vocabulário, defesas e trilha) MORAM FORA DAQUI desde a F3 da
 * #1506: `lib/leads/contatos-relacionados.ts` é o módulo que o MCP também usa,
 * para que a ferramenta do agente e a rota não divirjam em nenhuma das três
 * defesas — organização do ALVO além da RLS, lápide de fusão resolvida pelo
 * vencedor e anonimizado exibido como anonimizado. O comentário longo de lá é a
 * fonte; aqui fica só a tradução de recusa para status HTTP e o payload.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { traduzir } from "@/lib/i18n/dicionario";
import { loadAuthUser } from "@/lib/auth/server";
import { extractBearer } from "@/lib/mcp/auth";
import { pessoaisEntre } from "@/lib/inbox/contato-e-pessoal";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import {
  desligarContatoDoNegocio,
  ErroDeContatoRelacionado,
  lerContatosRelacionados,
  ligarContatoAoNegocio,
  type ContatoRelacionado,
  type ResultadoDoVinculo,
} from "@/lib/leads/contatos-relacionados";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";

export const dynamic = "force-dynamic";

/**
 * O VOCABULÁRIO DESTE VÍNCULO, reexportado do módulo para os outros leitores
 * (`contacts/[id]/crm-summary` e `leads/[id]/conversas-e-ligacoes` importam
 * daqui). O valor existe UMA vez, em `lib/leads/contatos-relacionados.ts`.
 */
export { ALVO_DE_CONTATO, VINCULO_DE_CONTATO } from "@/lib/leads/contatos-relacionados";
export type { ContatoRelacionado } from "@/lib/leads/contatos-relacionados";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function GET(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { id: leadId } = await ctx.params;

  const authHeader = _req.headers.get("authorization");
  if (extractBearer(authHeader)) {
    const authz = await resolveAuthDual(_req, {
      requestId,
      resource: "crm_leads",
      role: "viewer",
      scope: "mcp:read",
    });
    if (!authz.ok) return authz.response;
    const teto = await tetoDeEscritaDoToken(authz, "leads_contatos_relacionados", requestId);
    if (teto) return teto;
    return responder(authz.supabase, authz.organizationId, authz.idioma ?? IDIOMA_PADRAO, leadId, requestId);
  }

  // Sessão do navegador
  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) {
    return fail("unauthenticated", "Auth required.", 401, { requestId });
  }
  const authUser = await loadAuthUser();
  return responder(supabase, null, authUser?.idioma ?? "pt-BR", leadId, requestId);
}

async function responder(
  supabase: SupabaseClient,
  organizationId: string | null,
  idioma: Idioma,
  leadId: string,
  requestId: string,
): Promise<Response> {
  const t = (texto: string) => traduzir(texto, idioma);
  let relacionados: ContatoRelacionado[];
  try {
    relacionados = await lerContatosRelacionados(supabase, { organizationId, leadId });
  } catch (e: unknown) {
    if (e instanceof ErroDeContatoRelacionado) {
      if (e.codigo === "negocio_nao_encontrado") {
        return fail("not_found", t("Negócio não encontrado."), 404, { requestId });
      }
      return fail("internal_error", e.message, 500, { requestId });
    }
    throw e;
  }
  return ok(relacionados, { requestId });
}

/**
 * O corpo do POST: quem entra, e com que papel.
 *
 * Texto livre do operador ("pagante", "passageiro", "responsável financeiro"),
 * com teto de 40. Ausente ou em branco LIMPA o papel — é assim que a tela tira
 * um papel sem tirar a pessoa.
 */
const CorpoDoParticipante = z.object({
  contact_id: z.string().uuid(),
  papel: z.string().trim().max(40).nullish(),
});

/** O alvo do DELETE — na query, porque DELETE com corpo não é portátil. */
const AlvoDoVinculo = z.object({ contact_id: z.string().uuid() });

/** A recusa nomeada do módulo → o status e o código que a rota sempre devolveu. */
function recusaComoResposta(
  r: Extract<ResultadoDoVinculo, { ok: false }>,
  t: (texto: string) => string,
  requestId: string,
): Response {
  switch (r.codigo) {
    case "negocio_nao_encontrado":
      return fail("not_found", t("Negócio não encontrado."), 404, { requestId });
    case "contato_nao_encontrado":
      return fail("not_found", t("Contato não encontrado."), 404, { requestId });
    case "contato_e_o_principal":
      return fail(
        "contact_is_principal",
        t("Este contato já é o contato principal do negócio."),
        409,
        { requestId },
      );
    case "conflito":
      return fail("conflict", r.mensagem, 409, { requestId });
    default:
      return fail("internal_error", r.mensagem, 500, { requestId });
  }
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id: leadId } = await ctx.params;

  // Escrita é `agent`+ (spec 13 §4): `viewer` lê a lista e não a escreve.
  // A guarda de suporte não substitui o papel — as duas valem.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "crm_lead_links",
    role: "agent",
    scope: "mcp:write",
    leituraSemPessoal: true,
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "leads_contatos_relacionados", requestId);
  if (teto) return teto;
  const { supabase, organizationId, actor, idioma } = authz;
  const t = (texto: string) => traduzir(texto, idioma ?? IDIOMA_PADRAO);

  const parsed = CorpoDoParticipante.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Corpo inválido."), 422, {
      requestId,
      details: { issues: parsed.error.issues },
    });
  }
  const { contact_id: contactId, papel } = parsed.data;

  const r = await ligarContatoAoNegocio(supabase, {
    organizationId,
    leadId,
    contactId,
    papel: papel ?? null,
    requestId,
    actorUserId: actor.type === "user" ? actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
  });
  if (!r.ok) return recusaComoResposta(r, t, requestId);

  return ok({ contact_id: r.contact_id, papel: r.papel }, { status: 201, requestId });
}

export async function DELETE(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const { id: leadId } = await ctx.params;

  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "crm_lead_links",
    role: "agent",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "leads_contatos_relacionados", requestId);
  if (teto) return teto;
  const { supabase, organizationId, actor, idioma } = authz;
  const t = (texto: string) => traduzir(texto, idioma ?? IDIOMA_PADRAO);

  const parsed = AlvoDoVinculo.safeParse({
    contact_id: req.nextUrl.searchParams.get("contact_id"),
  });
  if (!parsed.success) {
    return fail("validation_failed", t("Corpo inválido."), 422, {
      requestId,
      details: { issues: parsed.error.issues },
    });
  }

  // Contato pessoal responde ao token como contato sem vínculo com o negócio, e o vínculo fica.
  const contactId = parsed.data.contact_id;
  if (authz.via === "token" && (await pessoaisEntre(organizationId, "contacts", [contactId])).size > 0) {
    return ok({ contact_id: contactId, removido: false }, { requestId });
  }

  const r = await desligarContatoDoNegocio(supabase, {
    organizationId,
    leadId,
    contactId,
    requestId,
    actorUserId: actor.type === "user" ? actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
  });
  if (!r.ok) return recusaComoResposta(r, t, requestId);

  return ok({ contact_id: r.contact_id, removido: r.removido }, { requestId });
}
