/**
 * Uma comanda: ler, dar desconto, cancelar.
 *
 * ⚠️ CANCELAR É STATUS, NUNCA DELETE. Uma comanda cancelada continua contando o
 * que aconteceu — quem abriu, quando, e o que chegou a ser lançado nela. É o
 * invariante 1 do módulo, e o schema o sustenta: `sale_items` cascateia por
 * `sale_id`, o que só é seguro porque a comanda não é apagada.
 *
 * ⚠️ COMANDA FINALIZADA NÃO ACEITA DESCONTO. Depois de finalizada ela já virou
 * lançamento no financeiro e, se houver, comissão e ponto de fidelidade. Mudar
 * o desconto ali deixaria os quatro números discordando em silêncio. O caminho
 * de desfazer é o ESTORNO, que faz contra-lançamento.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { alterarComandaSchema } from "@/lib/financeiro/comanda";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { pessoaisEntre } from "@/lib/inbox/contato-e-pessoal";
import { moduloDaEmpresaLigado } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";
import { lerPaginado } from "@/lib/supabase/pagina";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  // #1907 item 4 — comanda é MÓDULO DE TABELA: sem `modulos_instalados` a
  // linha ativa as cinco tabelas não existem e a rota não existe. 404,
  // mesmo molde da cobrança desligada (falha fechada, dois lados).
  const admin = createAdminClient();
  // Leitura: sessão OU token `mcp:read`. O papel mínimo é o da sessão.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "financeiro",
    role: "viewer",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  // #5178 — módulo da EMPRESA por cima do teto da instalação: empresa ligada
  // na instalação e desligada aqui dá 404, a MESMA resposta do módulo ausente.
  if (!(await moduloDaEmpresaLigado(admin, authz.organizationId, "comandas"))) {
    return fail("not_found", "Not found", 404, { requestId });
  }
  const teto = await tetoDeEscritaDoToken(authz, "financeiro_comanda_ler", requestId);
  if (teto) return teto;

  const { id } = await ctx.params;
  const supabase = authz.supabase;
  const { data, error } = await supabase
    .from("sales")
    // Literal único — ver a nota em `comandas/route.ts`. Sem embed de `sale_items`:
    // os itens vêm na consulta abaixo, com a organização.
    .select(
      "id, number, status, contact_id, attendant_user_id, appointment_id, discount_cents, total_cents, currency, payment_method_id, notes, finalized_at, cancelled_at, cancel_reason, reversed_at, reverse_reason, created_at",
    )
    .eq("id", id)
    // #4845 — o id vem de uma lista que vazou, e a RLS de `sales` libera todas as
    // empresas de que a pessoa é membro. Sem este filtro a comanda da outra
    // empresa era lida inteira — itens, valores, observação.
    .eq("organization_id", authz.organizationId)
    .maybeSingle();

  if (error) return fail("internal_error", error.message, 500, { requestId });
  // Comanda de contato pessoal, pelo vínculo direto ou pelo compromisso, responde ao token como comanda que não existe.
  const alheiaAoToken =
    authz.via === "token" &&
    ((await pessoaisEntre(authz.organizationId, "contacts", [data?.contact_id])).size > 0 ||
      (await pessoaisEntre(authz.organizationId, "calendar_appointments", [data?.appointment_id])).size > 0);
  if (!data || alheiaAoToken) {
    return fail("not_found", "Comanda não encontrada.", 404, { requestId });
  }

  const { linhas: itens, erro, truncado } = await lerPaginado<{ total_cents: number }>(
    (inicio, fim, contar) =>
      supabase
        .from("sale_items")
        .select(
          "id, description, quantity, unit_price_cents, discount_cents, total_cents, commission_percent, attendant_user_id, event_type_id, created_at",
          contar ? { count: "exact" } : undefined,
        )
        .eq("sale_id", id)
        .eq("organization_id", authz.organizationId)
        .order("created_at")
        .order("id")
        .range(inicio, fim),
  );
  if (erro || truncado) {
    return fail("internal_error", "Não consegui carregar os dados agora.", 500, { requestId });
  }

  const soma = itens.reduce((acc, i) => acc + Number(i.total_cents), 0);
  return ok(
    {
      ...data,
      sale_items: itens,
      items_total_cents: soma,
      total_cents:
        data.status === "open"
          ? Math.max(soma - Number(data.discount_cents ?? 0), 0)
          : data.total_cents,
    },
    { requestId },
  );
}

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  // #1907 item 4 — comanda é MÓDULO DE TABELA: sem `modulos_instalados` a
  // linha ativa as cinco tabelas não existem e a rota não existe. 404,
  // mesmo molde da cobrança desligada (falha fechada, dois lados).
  const admin = createAdminClient();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("agent", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;
  // #5178 — módulo da EMPRESA por cima do teto da instalação: empresa ligada
  // na instalação e desligada aqui dá 404, a MESMA resposta do módulo ausente.
  if (!(await moduloDaEmpresaLigado(admin, authz.org.orgId, "comandas"))) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  const lido = alterarComandaSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "corpo inválido", 422, {
      requestId,
    });
  }

  const { id } = await ctx.params;
  const supabase = await createClient();

  const { data: atual } = await supabase
    .from("sales")
    .select("id, status, number")
    .eq("id", id)
    // #4845 — a conferência de empresa é ANTES de qualquer escrita, e a recusa é
    // o mesmo 404 da comanda inexistente: quem está na A não descobre, pela
    // resposta, que existe uma comanda com este id na B.
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();
  if (!atual) return fail("not_found", "Comanda não encontrada.", 404, { requestId });

  if (atual.status !== "open") {
    return fail(
      "conflict",
      atual.status === "finalized"
        ? "Comanda já finalizada. Para desfazer, use o estorno."
        : "Comanda cancelada não aceita alteração.",
      409,
      { requestId },
    );
  }

  const mudanca: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (lido.data.discount_cents !== undefined) mudanca.discount_cents = lido.data.discount_cents;
  if (lido.data.notes !== undefined) mudanca.notes = lido.data.notes;
  if (lido.data.cancel) {
    mudanca.status = "cancelled";
    mudanca.cancelled_at = new Date().toISOString();
  }

  // Checkout can commit after the status check. Recheck on the write so a
  // losing edit cannot change the closed sale or produce a success audit.
  const { data: alterada, error } = await supabase
    .from("sales")
    .update(mudanca)
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .eq("status", "open")
    .select("id")
    .maybeSingle();
  if (error) return fail("internal_error", error.message, 500, { requestId });
  if (!alterada) {
    return fail("conflict", "A comanda não está mais aberta. Atualize a tela.", 409, { requestId });
  }

  // ⚠️ NUNCA espalhe o corpo lido aqui. `lib/audit` grava `metadata` CRU em
  // `api_audit_log`, sem sanitizador, com retenção de anos — e a cascata de
  // anonimização da LGPD NÃO alcança essa tabela: nenhum papel tem GRANT de
  // UPDATE/DELETE nela, nem `service_role`. O que entra fica para sempre, e o
  // spread carregava `notes`, que é texto livre que a equipe escreve SOBRE A
  // PESSOA ("cliente reclamou do resultado"). Um titular que peça anonimização
  // teria a comanda redigida e a frase intacta no audit, fora de alcance.
  //
  // O que o audit precisa saber é O QUE MUDOU, não o que foi escrito: campos
  // derivados respondem "quem alterou a observação da comanda 42?" sem gravar
  // a observação. Este é o padrão que o POST de abertura já segue.
  await audit({
    action: lido.data.cancel ? "comanda.cancelada" : "comanda.alterada",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "sale",
    resourceId: id,
    requestId,
    metadata: {
      number: atual.number,
      alterou_notes: lido.data.notes !== undefined,
      discount_cents: lido.data.discount_cents ?? null,
      cancelada: lido.data.cancel === true,
    },
  });

  return ok({ id, status: lido.data.cancel ? "cancelled" : "open" }, { requestId });
}
