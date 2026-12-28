import { resultadoDoPlano, resultadoSimples } from "@/lib/assistente-gerencial/resultado-do-pedido";
import { guardaProgresso } from "@/lib/assistente-gerencial/janelas-do-plano";
import {
  limiteArquivo,
  validarArquivo,
} from "@/lib/assistente-gerencial/catalogo/arquivo-da-inbox";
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
import {
  avancarPersistido,
  cancelarPlano,
  conferirResultado,
} from "@/lib/assistente-gerencial/progresso-do-plano";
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
  const multipart = /^multipart\/form-data;/i.test(req.headers.get("content-type") ?? "");
  const corpo = await lerCorpoComTeto(req, multipart ? limiteArquivo + 65536 : 60000, {
    requestId,
    idioma,
  });
  if (!corpo.ok) return corpo.response;
  const partes = multipart ? await corpo.corpo.formData().catch(() => null) : null;
  const pedido = partes?.get("pedido");
  const arquivo = partes?.get("arquivo");
  if (
    multipart &&
    (!partes ||
      [...partes.keys()].length !== 2 ||
      typeof pedido !== "string" ||
      Buffer.byteLength(pedido) > 60000 ||
      !arquivo ||
      typeof arquivo === "string")
  )
    return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  let dados: unknown;
  try {
    dados = typeof pedido === "string" ? JSON.parse(pedido) : await corpo.corpo.json();
  } catch {
    return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  }
  const entrada = confirmacaoDePasso.safeParse(dados);
  if (!entrada.success) return fail("validation_failed", "Dados inválidos.", 422, { requestId });
  const { plano, acao, outras } = entrada.data;
  if (outras && (acao !== "confirmar" || !plano.dados.catalogo))
    return fail("validation_failed", "Dados inválidos.", 422, { requestId });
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
    const passo = plano.dados.passos[plano.dados.conferidos.length];
    const atual = passo?.tipo === "catalogo" ? passo.acao : null;
    const anexando =
      acao === "confirmar" &&
      atual?.tipo === "apoio_inbox" &&
      atual.efeito.acao === "arquivo_inbox";
    const documento = arquivo && typeof arquivo !== "string" ? arquivo : undefined;
    if (anexando !== multipart || (documento && !(await validarArquivo(documento))))
      return fail("validation_failed", "Escolha um PDF, PNG ou JPEG de até 10 MB.", 422, {
        requestId,
      });
    const c = {
      org,
      usuario,
      requestId,
      db: await createClient(),
      ...(documento && { arquivo: documento }),
    };

    const persistir = guardaProgresso(plano.dados);
    if (acao === "encerrar") {
      if (persistir) await cancelarPlano(c, plano.dados.id, plano);
      return ok({ encerrado: true }, { requestId, meta: resultadoSimples("interrompido") });
    }
    const resultado = persistir
      ? await avancarPersistido(c, plano, acao === "confirmar", req.url, outras)
      : await avancar(c, plano.dados, acao === "confirmar", req.url);
    const saldo =
      resultado.dados.conferidos.length === resultado.dados.passos.length
        ? await conferirResultado(c, resultado)
        : undefined;
    return ok(resultado, { requestId, meta: resultadoDoPlano(resultado, saldo) });
  } catch (e) {
    if (e instanceof Impedimento) return fail("conflict", e.message, 409, { requestId });
    return fail("internal_error", incerto, 500, { requestId });
  }
}
