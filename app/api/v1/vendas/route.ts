/**
 * /api/v1/vendas — as vendas registradas de um negócio ou de um contato.
 * O contrato e as réguas estão em `lib/vendas/registradas.ts`.
 *
 * GET  ?lead_id=… | ?contact_id=…  → a lista (client de SESSÃO: a RLS da
 *      tabela recorta pela organização).
 * POST { lead_id?, contact_id?, valor_cents, data, tags?, observacao? }
 *      → registra uma venda. Papel `agent`+.
 *
 * POST honra `Idempotency-Key` (issue #5507): a mesma chave com o MESMO corpo
 * devolve a venda já gravada, sem um segundo INSERT (a soma do Valor não
 * dobra); corpo diferente é 409 `idempotency_conflict`.
 *
 * ─── A organização NUNCA vem do corpo ──────────────────────────────────────
 * Ela vem do cookie (`requireRole`). O negócio e o contato do corpo são
 * CONFERIDOS como desta organização antes de gravar — com o admin client e
 * `organization_id` filtrado à mão, porque a gravação é pelo admin (a tabela
 * não dá INSERT a `authenticated`). O negócio é lido também pela SESSÃO: quem
 * não enxerga o card (RLS de `crm_leads`) não registra venda nele.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { chaveDaRequisicao, comIdempotencia } from "@/lib/api/idempotency";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { MOEDA_PADRAO } from "@/lib/money";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { criarVendaSchema, type VendaRegistrada } from "@/lib/vendas/registradas";

export const dynamic = "force-dynamic";

/** Tag do endpoint no recibo de idempotência. Muda de rota muda de recibo. */
const ENDPOINT = "POST /api/v1/vendas";

const COLUNAS = "id, lead_id, contact_id, valor_cents, currency, data, tags, observacao, created_by, created_at";

const listarSchema = z
  .object({
    lead_id: z.uuid().optional(),
    contact_id: z.uuid().optional(),
  })
  .refine((q) => q.lead_id !== undefined || q.contact_id !== undefined, {
    message: "Informe lead_id ou contact_id.",
  });

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "vendas", allowPlatformAdmin: "leitura" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const parsed = listarSchema.safeParse({
    lead_id: url.searchParams.get("lead_id") || undefined,
    contact_id: url.searchParams.get("contact_id") || undefined,
  });
  if (!parsed.success) return fail("validation_failed", "Informe o negócio ou o contato.", 422, { requestId });

  const supabase = await createClient();
  let consulta = supabase
    .from("vendas_registradas")
    .select(COLUNAS)
    .eq("organization_id", authz.org.orgId)
    .order("data", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(200);
  if (parsed.data.lead_id) consulta = consulta.eq("lead_id", parsed.data.lead_id);
  else if (parsed.data.contact_id) consulta = consulta.eq("contact_id", parsed.data.contact_id);

  const { data, error } = await consulta;
  if (error) return fail("internal_error", "Não foi possível carregar as vendas.", 500, { requestId });
  return ok((data ?? []) as VendaRegistrada[], { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "vendas" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  // Estreitados aqui: dentro de `registrarVenda()` o TypeScript não carrega o
  // `if` de cima.
  const atorId = authz.user.id;
  const moedaDaOrg = authz.org.currency;

  const parsed = criarVendaSchema().safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", parsed.error.issues[0]?.message ?? "Confira os dados da venda.", 422, {
      requestId,
      details: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  const venda = parsed.data;
  const admin = createAdminClient();

  // O cliente com SESSÃO serve às duas pontas: é ele que confere o negócio sob
  // a RLS de `crm_leads` e é ele que lê/grava o recibo de idempotência (a
  // policy `idempotency_tenant` recorta pela organização). Criado na primeira
  // necessidade — sem chave e sem negócio, ninguém precisa dele.
  let sessaoPromessa: ReturnType<typeof createClient> | null = null;
  const clienteDeSessao = () => (sessaoPromessa ??= createClient());

  /**
   * O EFEITO. Lança `Recusa` quando a operação recusa: o helper de
   * idempotência propaga sem gravar recibo (e solta a reserva), então a
   * retentativa com a mesma chave executa de novo em vez de receber o replay
   * de uma venda que não foi gravada.
   */
  async function registrarVenda(): Promise<VendaRegistrada> {
    // O NEGÓCIO: desta organização E visível a quem registra (sessão + RLS).
    let contactId = venda.contact_id ?? null;
    // A moeda da venda é a do NEGÓCIO (a soma do Valor só conta essa); venda só
    // de contato fica na da organização.
    let moedaDoNegocio: string | null = null;
    if (venda.lead_id) {
      const sessao = await clienteDeSessao();
      const { data: lead, error } = await sessao
        .from("crm_leads")
        .select("id, contact_id, currency")
        .eq("organization_id", orgId)
        .eq("id", venda.lead_id)
        .maybeSingle();
      if (error) throw new Recusa(fail("internal_error", "Não foi possível conferir o negócio.", 500, { requestId }));
      if (!lead) throw new Recusa(fail("not_found", "Negócio não encontrado.", 404, { requestId }));
      const doNegocio = (lead as { contact_id: string | null }).contact_id;
      moedaDoNegocio = (lead as { currency: string | null }).currency?.trim() || null;
      if (contactId && doNegocio && contactId !== doNegocio) {
        throw new Recusa(fail("validation_failed", "O contato não é o deste negócio.", 422, { requestId }));
      }
      contactId = contactId ?? doNegocio;
    }

    // O CONTATO: desta organização (filtro à mão — o admin bypassa a RLS).
    if (contactId) {
      const { data: contato, error } = await admin
        .from("contacts")
        .select("id")
        .eq("organization_id", orgId)
        .eq("id", contactId)
        .maybeSingle();
      if (error) throw new Recusa(fail("internal_error", "Não foi possível conferir o contato.", 500, { requestId }));
      if (!contato) throw new Recusa(fail("not_found", "Contato não encontrado.", 404, { requestId }));
    }

    const { data: criada, error } = await admin
      .from("vendas_registradas")
      .insert({
        organization_id: orgId,
        lead_id: venda.lead_id ?? null,
        contact_id: contactId,
        valor_cents: venda.valor_cents,
        currency: (moedaDoNegocio || moedaDaOrg?.trim() || MOEDA_PADRAO).toUpperCase(),
        data: venda.data,
        tags: venda.tags,
        observacao: venda.observacao,
        created_by: atorId,
      })
      .select(COLUNAS)
      .single();
    if (error || !criada) {
      throw new Recusa(fail("internal_error", "Não foi possível registrar a venda.", 500, { requestId }));
    }

    void audit({
      action: "venda.registrada",
      actorUserId: atorId,
      organizationId: orgId,
      resourceType: "venda_registrada",
      resourceId: (criada as VendaRegistrada).id,
      requestId,
      metadata: {
        lead_id: venda.lead_id ?? null,
        contact_id: contactId,
        valor_cents: venda.valor_cents,
        data: venda.data,
        tags: venda.tags,
      },
    });

    return criada as VendaRegistrada;
  }

  // ─── IDEMPOTÊNCIA (issue #5507) ────────────────────────────────────────────
  //
  // O `apiClient` marca todo POST com `Idempotency-Key` (`lib/api/client.ts`),
  // mas esta rota ignorava o cabeçalho: retry de rede e reenvio criavam uma
  // SEGUNDA venda, e o gatilho do Valor somava em dobro. Sem chave, o caminho
  // continua sendo o de hoje (quem não pede retentativa segura não paga por
  // ela). Com chave, `comIdempotencia` reserva ANTES do efeito: mesma chave +
  // mesmo corpo devolve o recibo da primeira (a MESMA venda, com o MESMO 201);
  // corpo diferente é 409. O corpo validado é a identidade da operação.
  //
  // Falha no efeito NÃO deixa recibo: `executar` lança, o helper solta a
  // reserva (`expires_at` = agora) e propaga — a retentativa executa de novo.
  const chave = chaveDaRequisicao(req);
  try {
    if (chave === null) {
      return ok(await registrarVenda(), { requestId, status: 201 });
    }

    const desfecho = await comIdempotencia<VendaRegistrada>({
      db: await clienteDeSessao(),
      organizationId: orgId,
      endpoint: ENDPOINT,
      chave,
      corpo: venda,
      executar: async () => ({ resposta: await registrarVenda(), status: 201 }),
    });

    if (desfecho.tipo === "conflito") {
      return fail(
        "idempotency_conflict",
        "Esta chave de idempotência já foi usada com outro conteúdo.",
        409,
        { requestId },
      );
    }
    if (desfecho.tipo === "em_curso") {
      return fail(
        "idempotency_in_progress",
        "A mesma venda ainda está em curso. Tente de novo em instantes.",
        409,
        { requestId },
      );
    }

    // O status gravado no recibo é o da primeira execução (201) — o replay
    // devolve o MESMO, não um 200 de leitura.
    return ok(desfecho.resposta, { requestId, status: desfecho.status as 200 | 201 | 204 });
  } catch (erro) {
    if (erro instanceof Recusa) return erro.resposta;
    throw erro;
  }
}

/** A recusa da operação, já como a resposta HTTP que ela vira. */
class Recusa extends Error {
  constructor(readonly resposta: Response) {
    super("recusa");
  }
}
