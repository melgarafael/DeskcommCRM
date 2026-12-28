import { randomUUID } from "node:crypto";
import { ok } from "@/lib/api/wrappers";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";
import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { falhaDoAssistente } from "@/lib/assistente-gerencial/falha";
import { planoValido } from "@/lib/assistente-gerencial/assinatura-do-plano";
import { confirmacaoDePasso } from "@/lib/assistente-gerencial/plano";
import { avancarPersistido, cancelarPlano } from "@/lib/assistente-gerencial/progresso-do-plano";
import { avancar, incerto } from "@/lib/assistente-gerencial/executar-plano";
import { Impedimento } from "@/lib/assistente-gerencial/preparar-plano";

export async function POST(req: Request) {
  const requestId = randomUUID();
  const bloqueio = await requireSupportWrite();
  if (bloqueio) return bloqueio;
  const auth = await requireRole("manager", { requestId, resource: "metrics" });
  if (!auth.ok) return auth.response;
  const org = auth.org.orgId,
    usuario = auth.user.id,
    idioma = auth.user.idioma;
  const fail = falhaDoAssistente(idioma);
  if (req.headers.has("authorization") || !(await assistenteHabilitado(org)))
    return fail("not_found", "O assistente está desligado nesta empresa.", 404, { requestId });
  const corpo = await lerCorpoComTeto(req, 60000, { requestId, idioma });
  if (!corpo.ok) return corpo.response;
  const entrada = confirmacaoDePasso.safeParse(await corpo.corpo.json().catch(() => null));
  if (!entrada.success) return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  const { plano, acao } = entrada.data;
  try {
    if (!planoValido(plano, org, usuario))
      return fail(
        "conflict",
        acao === "conferir"
          ? incerto
          : "Revisão inválida ou vencida. Confira os registros e peça outra.",
        409,
        { requestId },
      );
    // A rota nativa audita cada efeito com a sessão e o recurso próprios.
    const c = { org, usuario, requestId, db: await createClient() };
    const persistir = plano.dados.passos.length > 1;
    if (acao === "encerrar") {
      if (persistir) await cancelarPlano(c, plano.dados.id, plano);
      return ok({ encerrado: true }, { requestId });
    }
    const resultado = persistir
      ? await avancarPersistido(c, plano, acao === "confirmar", req.url)
      : await avancar(c, plano.dados, acao === "confirmar", req.url);
    return ok(resultado, { requestId });
  } catch (e) {
    if (e instanceof Impedimento) return fail("conflict", e.message, 409, { requestId });
    return fail("internal_error", incerto, 500, { requestId });
  }
}
