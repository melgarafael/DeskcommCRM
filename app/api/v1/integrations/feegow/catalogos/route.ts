import { requireRole } from "@/lib/auth/require-role";
import { fail, ok } from "@/lib/api/wrappers";
import { catalogoFeegow, filtrosDaAgenda } from "@/lib/feegow/cliente";
import { apiDaConexao, bancoFeegow, carregarConexao, feegowLigado } from "@/lib/feegow/conexao";

export async function GET(req: Request) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const query = new URL(req.url).searchParams;
  const categoria = catalogoFeegow.safeParse(query.get("categoria"));
  const filtros = filtrosDaAgenda(query);
  if (!categoria.success || !filtros.success)
    return fail("validation_failed", "Escolha um catálogo válido.", 422, { requestId });
  const auth = await requireRole("manager", { requestId });
  if (!auth.ok) return auth.response;
  if (!(await feegowLigado())) return fail("not_found", "Módulo indisponível.", 404, { requestId });
  try {
    const db = bancoFeegow();
    const conexao = await carregarConexao(auth.org.orgId, db);
    if (!conexao)
      return fail("invalid_request", "Configure a conexão com o Feegow.", 409, { requestId });
    const api = await apiDaConexao(db, conexao.segredo);
    return ok(
      await api.catalogo(
        categoria.data,
        { ...conexao.agenda, ...filtros.data },
        filtros.data.especialidade_id !== undefined,
      ),
      { requestId },
    );
  } catch {
    return fail(
      "upstream_unavailable",
      "Não foi possível consultar este catálogo no Feegow.",
      502,
      { requestId },
    );
  }
}
