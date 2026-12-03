import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { mensagensDoAparelhoIgnoradasUpdateSchema } from "@/lib/channels/mensagens-do-aparelho-ignoradas";
import { gravarListaDoCanal, lerListaDoCanal } from "@/lib/channels/mensagens-do-aparelho-ignoradas-do-canal";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/**
 * AS MENSAGENS DO APARELHO QUE A IA IGNORA, POR CANAL.
 *
 * Fala de saída do celular cujo texto casa com uma entrada desta lista não conta como
 * "uma pessoa assumiu": a IA não é pausada. A regra, o motivo e a limitação aceita
 * estão em `lib/channels/mensagens-do-aparelho-ignoradas.ts`.
 *
 * ⚠️ O ADMIN CLIENT BYPASSA RLS: a organização vem da sessão, nunca do corpo nem do
 * path, e entra em toda leitura e na RPC de gravação.
 *
 * Só administrador: a lista decide quando a IA se cala, o mesmo poder do acesso da IA.
 */
export async function GET(_req: NextRequest, { params }: Context): Promise<Response> {
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: "leitura" });
  if (!auth.ok) return auth.response;
  const t = (texto: string) => traduzir(texto, auth.user.idioma);

  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", t("Canal inválido."), 422, { requestId });

  const lista = await lerListaDoCanal(createAdminClient(), auth.org.orgId, id);
  if (lista === "erro") return fail("internal_error", t("Não foi possível carregar a lista."), 500, { requestId });
  if (lista === null) return fail("not_found", t("Canal não encontrado."), 404, { requestId });
  return ok({ ignorar: lista }, { requestId });
}

export async function PATCH(req: NextRequest, { params }: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const auth = await requireRole("admin", { requestId, resource: "channel_sessions", allowPlatformAdmin: true });
  if (!auth.ok) return auth.response;
  const t = (texto: string) => traduzir(texto, auth.user.idioma);

  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return fail("validation_failed", t("Canal inválido."), 422, { requestId });

  const parsed = mensagensDoAparelhoIgnoradasUpdateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    // O primeiro problema do schema é uma frase fixa em português que diz o que corrigir. Um literal
    // `t("…")` por frase — o dicionário as conhece —, e não `t(variável)`.
    const frases: Record<string, string> = {
      "Escreva o texto.": t("Escreva o texto."),
      "Texto longo demais.": t("Texto longo demais."),
      "Entrada repetida.": t("Entrada repetida."),
      "Expressão regular longa demais.": t("Expressão regular longa demais."),
      "Expressão regular inválida.": t("Expressão regular inválida."),
      "Expressão regular com repetição dentro de repetição ou referência de volta — pode travar. Simplifique.": t(
        "Expressão regular com repetição dentro de repetição ou referência de volta — pode travar. Simplifique.",
      ),
    };
    const motivo = parsed.error.issues[0]?.message;
    return fail(
      "validation_failed",
      (motivo && frases[motivo]) || t("Use até 20 entradas, cada uma com texto e modo \"contem\" ou \"regex\"."),
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const gravada = await gravarListaDoCanal(createAdminClient(), auth.org.orgId, id, parsed.data.ignorar);
  if (gravada === "erro") {
    return fail("internal_error", t("Não foi possível salvar a lista. Verifique se o banco está atualizado."), 500, { requestId });
  }
  if (gravada === "inexistente") return fail("not_found", t("Canal não encontrado."), 404, { requestId });

  void audit({
    action: "channel.device_messages_ignored_updated",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "channel_session",
    resourceId: id,
    requestId,
    // Contagens, nunca os textos: o padrão pode carregar nome de cliente ou de campanha.
    metadata: {
      entries_count: parsed.data.ignorar.length,
      regex_count: parsed.data.ignorar.filter((e) => e.modo === "regex").length,
    },
  });
  return ok(parsed.data, { requestId });
}
