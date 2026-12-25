import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { POST as criarTarefa } from "@/app/api/v1/tasks/route";
import { requireRole } from "@/lib/auth/require-role";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { requireSupportWrite } from "@/lib/impersonate/support";

export async function POST(req: NextRequest) {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const fail = falhaDoAssistente(auth.user.idioma);
  if (
    req.headers.has("Authorization") ||
    auth.org.orgId !== req.headers.get("x-assistente-empresa") ||
    auth.user.id !== req.headers.get("x-assistente-usuario")
  )
    return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
  if (!(await assistenteHabilitado(auth.org.orgId)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  if (!z.uuid().safeParse(req.headers.get("Idempotency-Key")).success)
    return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  // A rota nativa valida os campos, exige crm_tasks, grava com idempotência e audita.
  return criarTarefa(req);
}
