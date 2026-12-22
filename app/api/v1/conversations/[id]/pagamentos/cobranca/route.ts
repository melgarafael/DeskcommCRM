/**
 * POST /api/v1/conversations/[id]/pagamentos/cobranca — EMITIR a cobrança no
 * gateway da própria organização e ENVIÁ-LA na conversa (issue #4058, fatia 2).
 *
 * ─── Quem pode ──────────────────────────────────────────────────────────────
 *
 * `agent` para cima. O módulo `link_de_pagamento` precisa estar INSTALADO
 * (ADR-0002) e LIGADO nesta empresa (`settings.pagamento_na_conversa.ativa`);
 * sem isso a rota responde 404, igual a id de outra empresa. A conversa é lida
 * com o cliente da REQUISIÇÃO antes de qualquer efeito, como em `pause-ai`: a
 * RLS de `conversations` decide o que quem pede enxerga.
 *
 * ─── O que ela faz, e o que NÃO faz ─────────────────────────────────────────
 *
 * Emite no gateway DA ORGANIZAÇÃO (nunca na conta da instalação), grava UMA
 * linha em `cobrancas_avulsas` e envia o link como mensagem de texto na
 * conversa, com o usuário da sessão como autor. Não guarda dado de cartão, não
 * confirma pagamento (isso é o aviso do provedor + releitura no gateway) e não
 * herda credencial de ninguém.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { criarCobrancaNaConversa, DESCRICAO_MAXIMA } from "@/lib/pagamentos/cobranca-na-conversa";
import { VALOR_MAXIMO_CENTS } from "@/lib/pagamentos/vocabulario";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const corpoSchema = z.strictObject({
  descricao: z.string().trim().min(1).max(DESCRICAO_MAXIMA),
  /** Valor em CENTAVOS, como no resto do repositório. */
  valor_cents: z.number().int().positive().max(VALOR_MAXIMO_CENTS),
  vencimento: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

interface Contexto {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, ctx: Contexto) {
  const requestId = randomUUID();
  const { id: conversationId } = await ctx.params;

  const suporte = await requireSupportWrite();
  if (suporte) return suporte;

  const authz = await requireRole("agent", { requestId, resource: "pagamento_cobrancas" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  if (!z.string().uuid().safeParse(conversationId).success) {
    return fail("validation_failed", t("Conversa inválida."), 400, { requestId });
  }

  const corpo = corpoSchema.safeParse(await req.json().catch(() => ({})));
  if (!corpo.success) {
    return fail("validation_failed", t("Pedido inválido."), 400, {
      requestId,
      details: corpo.error.flatten(),
    });
  }

  const admin = createAdminClient();

  // A conversa precisa ser visível pela sessão, como no registro do link (#3509).
  const supabase = await createClient();
  const { data: visivel, error: erroDaLeitura } = await supabase
    .from("conversations")
    .select("id")
    .eq("id", conversationId)
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();
  if (erroDaLeitura) {
    return fail("internal_error", t("Não foi possível ler a conversa."), 500, { requestId });
  }
  if (!visivel) return fail("not_found", t("Conversa não encontrada."), 404, { requestId });

  const r = await criarCobrancaNaConversa(admin, {
    organizationId: authz.org.orgId,
    conversationId,
    userId: authz.user.id,
    descricao: corpo.data.descricao,
    valorCents: corpo.data.valor_cents,
    vencimento: corpo.data.vencimento ?? null,
  });

  if (!r.ok) {
    if (r.codigo === "modulo_desligado" || r.codigo === "not_found") {
      return fail("not_found", "Not found", 404, { requestId });
    }
    const codigo =
      r.codigo === "validation_failed" ? "validation_failed" : r.codigo;
    return fail(codigo, t(r.mensagem), r.status, {
      requestId,
      ...(r.detalhes === undefined ? {} : { details: r.detalhes }),
    });
  }

  return ok(
    {
      cobranca_id: r.cobranca.id,
      status: "pendente",
      valor_cents: r.cobranca.valor_cents,
      moeda: r.cobranca.moeda,
      link_url: r.cobranca.link_url,
      provedor: r.cobranca.provedor,
      mensagem_id: r.mensagemId,
    },
    { requestId, status: 201, headers: { "Cache-Control": "no-store" } },
  );
}
