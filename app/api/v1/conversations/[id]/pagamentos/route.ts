/**
 * POST /api/v1/conversations/[id]/pagamentos — REGISTRAR um recebimento na
 * conversa e entregar o ENDEREÇO DE AVISO dele (issue #3509, degrau 1).
 *
 * ─── Empresa ucraniana (monobank) ───────────────────────────────────────────
 *
 * O meio de pagamento sai do país da organização. Para `UA` a rota CRIA o link
 * no monobank, em UAH, e devolve `link_de_pagamento`; a URL do aviso vai direto
 * ao banco e não volta na resposta. Enviar o link continua sendo da pessoa.
 *
 * ─── O que esta rota NÃO faz (InfinitePay) ──────────────────────────────────────────
 *
 * Não gera link, não chama provedor e não envia mensagem. Gerar o link é da
 * conta do dono no aplicativo do meio de pagamento, e enviar é sempre um clique
 * humano. O que a rota faz é criar o recebimento (`pendente`) e devolver a URL
 * que a atendente cola como "URL do Webhook" ao criar o link
 * (`lib/pagamentos/registrar.ts` explica a ordem).
 *
 * ─── O segredo é mostrado UMA vez ───────────────────────────────────────────
 *
 * A URL leva o segredo deste recebimento, e só o hash fica no banco. Repetir o
 * registro cria OUTRO recebimento com outra URL; o anterior fica pendente e
 * ninguém o confirma. Por isso a resposta não é cacheável.
 *
 * ─── Quem pode ──────────────────────────────────────────────────────────────
 *
 * `agent` para cima, com o módulo `link_de_pagamento` ligado (desligado: 404).
 * A organização vem da SESSÃO, nunca do corpo. A conversa é lida com o cliente
 * da REQUISIÇÃO antes de registrar, como em `pause-ai` e `close`: é a policy
 * `conversations_select` que aplica o escopo de visibilidade do atendimento, e
 * conversa que quem pede não enxerga responde 404, igual a id de outra empresa.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { env } from "@/lib/env";
import { conversaForaDoAlcance } from "@/lib/inbox/conversa-ao-alcance";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { urlDoAviso } from "@/lib/pagamentos/assinatura";
import { criarLinkDaMono, lerCredencialDaMono } from "@/lib/pagamentos/monobank-cobranca";
import { registrarRecebimento } from "@/lib/pagamentos/registrar";
import { PROVEDORES_DE_RECEBIMENTO, VALOR_MAXIMO_CENTS, provedorDoPais } from "@/lib/pagamentos/vocabulario";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const corpoSchema = z.strictObject({
  /** Opcional: sai do país da organização; se vier, tem de ser o dela. */
  provedor: z.enum(PROVEDORES_DE_RECEBIMENTO).optional(),
  /** Valor em CENTAVOS (o repo inteiro fala centavos). É o que o aviso tem de trazer. */
  valor_cents: z.number().int().positive().max(VALOR_MAXIMO_CENTS),
  /** Cada provedor cobra numa moeda só; outra é 400, não um link que nunca bate. */
  moeda: z.enum(["BRL", "UAH"]).optional(),
});

interface Contexto {
  params: Promise<{ id: string }>;
}

/** Há como gerar o link agora? O diálogo pergunta antes de oferecer o formulário. */
export async function GET(_req: NextRequest, ctx: Contexto) {
  const requestId = randomUUID();
  const { id: conversationId } = await ctx.params;
  const authz = await requireRole("agent", { requestId, resource: "pagamento_recebimentos" });
  if (!authz.ok) return authz.response;
  if (!z.string().uuid().safeParse(conversationId).success) {
    return fail("validation_failed", "Conversa inválida.", 400, { requestId });
  }
  const admin = createAdminClient();
  const disponivel =
    (await moduloLigado(admin, "link_de_pagamento")) &&
    (await lerCredencialDaMono(admin, authz.org.orgId)) !== null;
  return ok({ disponivel }, { requestId });
}

export async function POST(req: NextRequest, ctx: Contexto) {
  const requestId = randomUUID();
  const { id: conversationId } = await ctx.params;

  // O acompanhamento administrativo é LEITURA por desenho: registrar pagamento
  // em nome do cliente durante um suporte é escrita, e a guarda de efeito vem
  // antes de qualquer service role (não substitui o RBAC abaixo).
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;

  const authz = await requireRole("agent", { requestId, resource: "pagamento_recebimentos" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  // Depois da autorização: quem não pode registrar recebe a recusa do papel,
  // não a validação do id.
  if (!z.string().uuid().safeParse(conversationId).success) {
    return fail("validation_failed", t("Conversa inválida."), 400, { requestId });
  }

  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "link_de_pagamento"))) {
    return fail("not_found", "Not found", 404, { requestId });
  }

  const corpo = corpoSchema.safeParse(await req.json().catch(() => ({})));
  if (!corpo.success) {
    return fail("validation_failed", t("Pedido inválido."), 400, {
      requestId,
      details: corpo.error.flatten(),
    });
  }
  const d = corpo.data;

  const { data: empresa, error: erroDaEmpresa } = await admin
    .from("organizations")
    .select("country")
    .eq("id", authz.org.orgId)
    .maybeSingle();
  if (erroDaEmpresa) {
    return fail("internal_error", t("Não foi possível ler a empresa."), 500, { requestId });
  }
  const provedor = provedorDoPais((empresa as { country: string | null } | null)?.country);
  const mono = provedor === "monobank";
  const moeda = mono ? "UAH" : "BRL";
  if ((d.provedor && d.provedor !== provedor) || (d.moeda && d.moeda !== moeda)) {
    return fail("validation_failed", t("Pedido inválido."), 400, { requestId, details: { provedor, moeda } });
  }

  // Antes de gravar: sem endereço público, o aviso nunca chegaria e o
  // recebimento ficaria pendente para sempre com cara de que vai confirmar.
  const base = env.NEXT_PUBLIC_APP_URL ?? "";
  if (urlDoAviso(base, provedor, "00000000-0000-4000-8000-000000000000", "x") === null) {
    return fail("unavailable", t("Esta instalação não tem um endereço público https para receber o aviso de pagamento."), 503, {
      requestId,
      details: { falta: "NEXT_PUBLIC_APP_URL" },
    });
  }

  // Client da REQUISIÇÃO, nunca admin: o registro só acontece numa conversa que
  // quem pede enxerga. O `registrarRecebimento` lê de novo com o admin para
  // achar o contato; esta leitura é a que decide se pode.
  const supabase = await createClient();
  const foraDoAlcance = await conversaForaDoAlcance(
    supabase,
    { organizationId: authz.org.orgId, actor: { type: "user", id: authz.user.id } },
    conversationId,
    { requestId, t },
  );
  if (foraDoAlcance) return foraDoAlcance;

  if (mono && !(await lerCredencialDaMono(admin, authz.org.orgId))) {
    return fail("unprocessable", t("Conecte o monobank antes de gerar o link de pagamento."), 422, { requestId });
  }

  const r = await registrarRecebimento(admin, {
    organizationId: authz.org.orgId,
    conversationId,
    provedor,
    valorCents: d.valor_cents,
    ...(mono ? { moeda } : d.moeda === undefined ? {} : { moeda: d.moeda }),
  });

  if (r.ok) {
    const aviso = urlDoAviso(base, r.recebimento.provedor as typeof provedor, r.recebimento.id, r.token)!;
    let entrega: { url_do_aviso: string } | { link_de_pagamento: string } = { url_do_aviso: aviso };
    if (mono) {
      const link = await criarLinkDaMono(admin, r.recebimento, aviso);
      if (!link.ok) {
        return fail("unavailable", t("O monobank não criou o link de pagamento. Confira o token e tente de novo."), 503, {
          requestId,
          details: { motivo: link.motivo },
        });
      }
      entrega = { link_de_pagamento: link.link };
    }
    logger.info("[pagamentos.registrar] recebimento registrado na conversa", {
      requestId,
      organization_id: authz.org.orgId,
      conversation_id: conversationId,
      provedor,
    });
    await audit({
      action: "pagamento.link_registrado",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "pagamento_recebimento",
      resourceId: r.recebimento.id,
      requestId,
      metadata: {
        conversation_id: conversationId,
        provedor,
        valor_cents: r.recebimento.valor_cents,
        moeda: r.recebimento.moeda,
      },
    });
    return ok(
      {
        recebimento_id: r.recebimento.id,
        status: r.recebimento.status,
        valor_cents: r.recebimento.valor_cents,
        moeda: r.recebimento.moeda,
        lead_id: r.recebimento.lead_id,
        // InfinitePay: a URL aparece uma vez (o segredo dela não fica no banco).
        ...entrega,
      },
      { requestId, status: 201, headers: { "Cache-Control": "no-store" } },
    );
  }

  return fail(r.code, t(r.message), r.status, {
    requestId,
    ...(r.details === undefined ? {} : { details: r.details }),
  });
}
