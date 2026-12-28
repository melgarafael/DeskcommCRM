import { resultadoDoPlano, resultadoSimples } from "@/lib/assistente-gerencial/resultado-do-pedido";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { Impedimento } from "@/lib/assistente-gerencial/preparar-plano";
import {
  cancelarPlano,
  listarProgresso,
  retomarPlano,
} from "@/lib/assistente-gerencial/progresso-do-plano";
const pedido = z.strictObject({ id: z.uuid(), acao: z.enum(["retomar", "encerrar"]) });
async function atender(req: Request, escrita: boolean) {
  const requestId = randomUUID();
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const org = auth.org.orgId,
    idioma = auth.user.idioma,
    fail = falhaDoAssistente(idioma);
  try {
    if (req.headers.has("authorization") || !(await assistenteHabilitado(org)))
      return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
    if (
      req.headers.get("X-Assistente-Empresa") !== org ||
      req.headers.get("X-Assistente-Pessoa") !== auth.user.id
    )
      return fail("conflict", "A organização mudou. Reabra a tela.", 409, { requestId });
    const c = { org, usuario: auth.user.id, requestId, db: await createClient() };
    if (!escrita)
      return ok(await listarProgresso(c), { requestId, meta: resultadoSimples("consulta") });
    const corpo = await lerCorpoComTeto(req, 1024, { requestId, idioma });
    if (!corpo.ok) return corpo.response;
    const entrada = pedido.safeParse(await corpo.corpo.json().catch(() => null));
    if (!entrada.success) return fail("validation_failed", "Dados inválidos.", 422, { requestId });
    if (entrada.data.acao === "retomar") {
      const atual = await retomarPlano(c, entrada.data.id);
      return ok(atual, {
        requestId,
        meta: resultadoDoPlano(atual.plano, atual.saldo, atual.incerto),
      });
    }
    await cancelarPlano(c, entrada.data.id);
    return ok({ encerrado: true }, { requestId, meta: resultadoSimples("interrompido") });
  } catch (e) {
    if (e instanceof Impedimento) return fail("conflict", e.message, 409, { requestId });
    return fail("internal_error", "Não foi possível consultar as revisões salvas.", 500, {
      requestId,
    });
  }
}
export async function GET(req: Request) {
  return atender(req, false);
}
export async function POST(req: Request) {
  const bloqueio = await requireSupportWrite();
  if (bloqueio) return bloqueio;
  return atender(req, true);
}
