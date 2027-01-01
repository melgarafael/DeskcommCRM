/**
 * PATCH /api/v1/admin/cobranca/modelos — os modelos que rodam com a chave da instalação
 * (`lib/ai/modelos-do-plano/regra.ts`). A única escritora de `COBRANCA_MODELOS_DE_IA`.
 * Lista vazia = sem limite.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdminEscrita, type PlatformAdminContext } from "@/lib/auth/requirePlatformAdmin";
import { modelosLiberados } from "@/lib/ai/modelos-do-plano/regra";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { gravarPelaTela, voltarAoAmbiente } from "@/lib/instalacao/config";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { listaDeModelosSchema } from "@/lib/schemas/cobranca-modelos";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  let ctx: PlatformAdminContext;
  try {
    ctx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }
  if (!(await moduloLigado(createAdminClient(), "cobranca"))) return fail("not_found", "Not found", 404, { requestId });
  const corpo = listaDeModelosSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", "Escolha os modelos da lista.", 422, { requestId, details: corpo.error.flatten() });

  const de = await modelosLiberados();
  const para = [...new Set(corpo.data.modelos)].sort();
  const gravado = para.length === 0
    ? await voltarAoAmbiente("COBRANCA_MODELOS_DE_IA")
    : await gravarPelaTela("COBRANCA_MODELOS_DE_IA", para.join(","), { ehSegredo: false, ator: ctx.user.id });
  if (!gravado.ok) return fail("internal_error", "Não foi possível salvar.", 500, { requestId });
  void audit({
    action: "cobranca.modelos_salvos",
    actorUserId: ctx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    resourceType: "platform_config",
    requestId,
    metadata: { de, para },
  });
  return ok({ modelos: para }, { requestId });
}
