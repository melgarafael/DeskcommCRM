import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { CORES_DE_CANAL } from "@/lib/channels/cor-do-canal";
import { isColumnMissing } from "@/lib/channels/archived";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { normalizarCorDeEtiqueta } from "@/lib/tags/cor-da-etiqueta";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/**
 * O rótulo interno do canal tem DUAS propriedades editáveis: o nome e a cor
 * (#5469, item 1). As duas são opcionais no corpo, mas pelo menos uma tem de
 * vir — um PATCH sem nada não é "nada mudou", é um pedido que não se entende.
 */
const nameSchema = z
  .object({
    display_name: z.string().trim().min(1).max(80).optional(),
    label_color: z.string().trim().nullable().optional(),
  })
  .strict()
  .refine((body) => body.display_name !== undefined || body.label_color !== undefined, {
    message: "Informe o nome ou a cor do canal.",
  });

/**
 * A cor aceita é a da PALETA (`PALETA_DE_ETIQUETAS`), não hex livre: é a mesma
 * régua dos chips, medida para dar texto legível e separação sob dicromacia. Um
 * seletor livre recriaria em cada instalação o problema que a paleta veio
 * consertar. `null` limpa a escolha — o número volta à cor derivada do id.
 */
function corDoCorpo(
  valor: string | null | undefined,
): { ok: true; cor: string | null } | { ok: false } {
  if (valor === null) return { ok: true, cor: null };
  const normalizada = normalizarCorDeEtiqueta(valor);
  if (normalizada === null || !CORES_DE_CANAL.includes(normalizada)) return { ok: false };
  return { ok: true, cor: normalizada };
}

/** Altera somente o rótulo interno (nome e/ou cor); nada é enviado ao provedor. */
export async function PATCH(req: NextRequest, { params }: Context): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const auth = await requireRole("admin", {
    requestId,
    resource: "channel_sessions",
    allowPlatformAdmin: true,
  });
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!z.uuid().safeParse(id).success)
    return fail("validation_failed", "Canal inválido.", 422, { requestId });

  const parsed = nameSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Informe um nome interno com até 80 caracteres.", 422, {
      requestId,
    });

  let corPedida: string | null | undefined;
  if (parsed.data.label_color !== undefined) {
    const cor = corDoCorpo(parsed.data.label_color);
    if (!cor.ok)
      return fail("validation_failed", "Escolha uma das cores da paleta.", 422, { requestId });
    corPedida = cor.cor;
  }

  const db = createAdminClient();
  // Literais: o Supabase infere o tipo da linha do TEXTO do `select`; uma
  // coluna por parâmetro cairia em `GenericStringError`.
  const lerComCor = () =>
    db
      .from("channel_sessions")
      .select("display_name, label_color")
      .eq("organization_id", auth.org.orgId)
      .eq("id", id)
      .is("archived_at", null)
      .maybeSingle();
  const lerSemCor = () =>
    db
      .from("channel_sessions")
      .select("display_name")
      .eq("organization_id", auth.org.orgId)
      .eq("id", id)
      .is("archived_at", null)
      .maybeSingle();

  const comCor = await lerComCor();
  let before = comCor.data;
  let readError = comCor.error;
  // Banco sem a migration 9660 (código subiu antes dela): a LEITURA cai para a
  // coluna que já existia — renomear continua funcionando. Pedir COR nesse
  // estado é recusado com o motivo, não com um 500 mudo.
  if (isColumnMissing(readError, "label_color")) {
    if (corPedida !== undefined)
      return fail(
        "schema_outdated",
        "A cor do rótulo ainda não está disponível nesta instalação: rode as migrations.",
        503,
        { requestId },
      );
    const semCor = await lerSemCor();
    before = semCor.data ? { ...semCor.data, label_color: null } : null;
    readError = semCor.error;
  }
  if (readError)
    return fail("internal_error", "Não foi possível ler o nome da conexão.", 500, { requestId });
  if (!before) return fail("not_found", "Canal não encontrado.", 404, { requestId });
  const displayName = parsed.data.display_name;
  const corAtual = before.label_color ?? null;
  const corFinal = corPedida === undefined ? corAtual : corPedida;
  const nomeMudou = displayName !== undefined && before.display_name !== displayName;
  const corMudou = corFinal !== corAtual;

  if (!nomeMudou && !corMudou)
    return ok({ id, display_name: before.display_name ?? null, label_color: corAtual }, { requestId });

  // Só os campos que MUDARAM vão no UPDATE: reescrever o nome quando o pedido
  // era só a cor faria a trilha dizer "renomeou" para quem não renomeou nada.
  const patch: { display_name?: string; label_color?: string | null } = {};
  if (nomeMudou && displayName !== undefined) patch.display_name = displayName;
  if (corMudou) patch.label_color = corFinal;

  const { data, error } = await db
    .from("channel_sessions")
    .update(patch)
    .eq("organization_id", auth.org.orgId)
    .eq("id", id)
    .is("archived_at", null)
    .select("id, display_name, label_color")
    .maybeSingle();
  if (error)
    return fail("internal_error", "Não foi possível salvar o nome da conexão.", 500, {
      requestId,
    });
  if (!data) return fail("not_found", "Canal não encontrado.", 404, { requestId });

  void audit({
    // A trilha diz o que mudou: cor sem renomear não é "renomeou".
    action: corMudou && !nomeMudou ? "channel.recolored" : "channel.renamed",
    actorUserId: auth.user.id,
    organizationId: auth.org.orgId,
    resourceType: "channel_session",
    resourceId: id,
    requestId,
    metadata: {
      previous_display_name: before.display_name,
      display_name: data.display_name,
      previous_label_color: corAtual,
      label_color: data.label_color,
    },
  });
  return ok(data, { requestId });
}
