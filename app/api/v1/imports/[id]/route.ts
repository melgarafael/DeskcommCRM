import { parametrosDaPagina } from "@/lib/crm-b2b/paginacao-lista";
import { type NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import {
  fail,
  handleRouteError,
  ok,
  requestIdOf,
  seModuloB2bDesligado,
} from "@/lib/crm-b2b/route-helpers";
import { linhasDeContatoPessoal, loteSemAsLinhas } from "@/lib/crm-b2b/linhas-de-contato-pessoal";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A linha como o token a lê. Sem ficha ligada, não há como saber de quem são os dados: a linha da planilha
 * (`raw_data`, com colunas que ninguém mapeou) não sai, e `normalized_data` sai só na linha só de empresa.
 */
function linhaParaOToken<T extends { contact_id: string | null; normalized_data: unknown }>(linha: T): T {
  if (linha.contact_id) return linha;
  const dados = linha.normalized_data as { person_name?: unknown; phone?: unknown; email?: unknown } | null;
  const dePessoa = Boolean(dados?.person_name || dados?.phone || dados?.email);
  return { ...linha, raw_data: null, normalized_data: dePessoa ? null : dados };
}

/**
 * GET /api/v1/imports/[id] — um lote da org e as linhas dele.
 *
 * Sessão OU token de servidor `dsk_…` (`mcp:read`, piso viewer). O lote e as
 * linhas são filtrados pela organização da sessão ou da LINHA do token, nunca
 * pelo id do path sozinho.
 *
 * O token não lê linha de contato pessoal: ela sai da lista e das contagens. A linha
 * sem ficha ligada sai sem a linha da planilha e, se cita pessoa, telefone ou e-mail, sem os dados.
 */
export async function GET(req: NextRequest, { params }: Ctx): Promise<Response> {
  const requestId = requestIdOf(req);
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "imports",
    role: "viewer",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "imports", requestId);
  if (teto) return teto;
  const { id } = await params;

  try {
    const supabase = authz.supabase;
    const { data: lote, error } = await supabase
      .from("import_batches")
      .select("*")
      .eq("organization_id", authz.organizationId)
      .eq("id", id)
      .maybeSingle();
    if (error) return fail("internal_error", error.message, 500, { requestId });
    if (!lote) return fail("not_found", "Importação não encontrada.", 404, { requestId });
    const porToken = authz.via === "token";
    const fora = porToken ? await linhasDeContatoPessoal(authz.organizationId, [id]) : [];
    const numerosFora = `(${fora.map((linha) => linha.row_number).join(",")})`;
    const batch = loteSemAsLinhas(lote, fora);

    const statusFilter = req.nextUrl.searchParams.get("status");
    const pagina = parametrosDaPagina(
      req.nextUrl.searchParams,
      ["row_number", "status"],
      "row_number",
    );
    let rowsQ = supabase
      .from("import_rows")
      .select(
        "id, row_number, status, error, company_id, person_id, contact_id, raw_data, normalized_data, created_at",
        pagina ? { count: "exact" } : undefined,
      )
      .eq("organization_id", authz.organizationId)
      .eq("batch_id", id);
    if (pagina) {
      const inicio = (pagina.page - 1) * pagina.limit;
      rowsQ = rowsQ
        .order(pagina.order_by, { ascending: pagina.order_dir === "asc" })
        .order("id", { ascending: true })
        .range(inicio, inicio + pagina.limit - 1);
    } else {
      rowsQ = rowsQ.order("row_number", { ascending: true }).limit(500);
    }

    if (statusFilter) rowsQ = rowsQ.eq("status", statusFilter);
    // Pelo número da linha, único no lote e curto: a lista viaja no endereço da consulta.
    // ponytail: lote com milhares de linhas de contato pessoal passa do tamanho do endereço e responde 500;
    // a saída é filtrar por campo calculado em `import_rows`.
    if (fora.length) rowsQ = rowsQ.not("row_number", "in", numerosFora);

    const { data: rows, error: erroRows, count } = await rowsQ;
    if (pagina && erroRows?.code === "PGRST103") {
      let contagem = supabase
        .from("import_rows")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", authz.organizationId)
        .eq("batch_id", id);
      if (statusFilter) contagem = contagem.eq("status", statusFilter);
      if (fora.length) contagem = contagem.not("row_number", "in", numerosFora);
      const { count: total, error: falha } = await contagem;
      if (falha || total === null)
        return fail("internal_error", falha?.message ?? "Falha ao contar linhas.", 500, {
          requestId,
        });
      return ok(
        { batch, rows: [] },
        { requestId, meta: { total, page: pagina.page, page_size: pagina.limit } },
      );
    }
    if (erroRows) return fail("internal_error", erroRows.message, 500, { requestId });
    const linhas = porToken ? (rows ?? []).map(linhaParaOToken) : (rows ?? []);
    return ok(
      { batch, rows: linhas },
      {
        requestId,
        ...(pagina
          ? { meta: { total: count ?? 0, page: pagina.page, page_size: pagina.limit } }
          : {}),
      },
    );
  } catch (e) {
    return handleRouteError(e, requestId);
  }
}
