/**
 * GET /api/v1/contacts/[id]/para-a-agenda-do-celular — o contato da ficha vai
 * para a agenda do celular (#5011).
 *
 * ─── Por que um arquivo, e não o `PUT /contacts/{chatId}` do WAHA ───────────
 *
 * A issue sugeriu gravar direto na agenda pelo transporte (`PUT
 * /api/{session}/contacts/{chatId}`), que só funciona em contas que já
 * receberam a atualização do WhatsApp para gerenciar contatos. Enquanto o
 * número não tem essa atualização, o caminho não devolve NADA — e o produto não
 * tem como saber, antes do clique, se a conta está nela. O vCard é o formato
 * que Android e iOS importam de fábrica, não depende de atualização do
 * WhatsApp, e é o MESMO writer do export que já existe (#2759): o nome do CRM
 * chega ao aparelho com `N` e `FN` escapados como o RFC 6350 manda — `;` e `,`
 * dentro de um nome viajam como `\;` e `\,`, senão a agenda corta `Silva;
 * Filhos` em `Silva` (#5662).
 *
 * ─── Papel ─────────────────────────────────────────────────────────────────
 *
 * `agent`, e não o `manager` do export em lote: salvar UM contato com que se
 * está falando é rotina de atendimento, do mesmo jeito que cadastrar é. Levar a
 * base inteira embora continua sendo `manager` (`contacts/export`).
 *
 * ─── LGPD ──────────────────────────────────────────────────────────────────
 *
 * O titular anonimizado a pedido NÃO volta para a agenda do celular: a
 * anonimização zera nome e telefone, e a rota recusa antes de montar o cartão —
 * um resquício de dado não pode reabrir o cadastro. O audit registra quem pediu
 * e qual contato saiu, nunca o conteúdo.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  cartaoParaAAgenda,
  nomeDoArquivoDaAgenda,
  nomeParaAAgenda,
  type ContatoParaAAgenda,
} from "@/lib/contacts/para-a-agenda-do-celular";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/** Só o que o cartão usa — e o marcador do titular apagado. */
const COLUNAS: string = "name, display_name, phone_number, email, is_anonymized";

export async function GET(_req: NextRequest, ctx: Context): Promise<Response> {
  const requestId = randomUUID();
  const { id } = await ctx.params;

  const authz = await requireRole("agent", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const supabase = await createClient();
  // Filtro de organização EXPLÍCITO: a sessão tem RLS, mas a regra do
  // repositório é não depender só dela.
  const { data, error } = await supabase
    .from("contacts")
    .select(COLUNAS)
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();

  if (error) {
    return fail(
      "internal_error",
      t("Não foi possível ler o contato para salvar na agenda do celular."),
      500,
      { requestId },
    );
  }
  if (!data) {
    return fail("not_found", t("Contato não encontrado."), 404, { requestId });
  }

  const contato = data as ContatoParaAAgenda;
  if (contato.is_anonymized) {
    return fail(
      "validation_failed",
      t("Contato anonimizado (LGPD) não volta para a agenda do celular."),
      422,
      { requestId },
    );
  }

  const cartao = cartaoParaAAgenda(contato);
  if (!cartao) {
    return fail(
      "validation_failed",
      t("Este contato não tem nome nem telefone para salvar na agenda do celular."),
      422,
      { requestId },
    );
  }

  await audit({
    action: "contacts.exported",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "contact",
    resourceId: id,
    requestId,
    metadata: {
      actor_type: "user",
      formato: "vcf",
      total: 1,
      // A ORIGEM do arquivo: o export de gerente e o clique da ficha auditam a
      // mesma ação, e esta marca diz qual dos dois levou o dado.
      origem: "agenda-do-celular",
    },
  });

  return comIdDaRequisicao(
    new Response(cartao, {
      status: 200,
      headers: {
        "Content-Type": "text/vcard; charset=utf-8",
        "Content-Disposition": `attachment; filename="${nomeDoArquivoDaAgenda(nomeParaAAgenda(contato))}"`,
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    }),
    requestId,
  );
}
