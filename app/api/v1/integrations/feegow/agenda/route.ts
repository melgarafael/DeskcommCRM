import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import {
  agendaDeLeitura,
  conferirSelecaoFeegow,
  filtrosDaAgenda,
  selecaoAgenda,
} from "@/lib/feegow/cliente";
import { fail, ok } from "@/lib/api/wrappers";
import { apiDaConexao, bancoFeegow, carregarConexao, feegowLigado } from "@/lib/feegow/conexao";

export async function GET(req: Request) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const query = new URL(req.url).searchParams;
  const visao = z.literal("geral").nullable().safeParse(query.get("visao"));
  const dia = z.iso.date().safeParse(query.get("data"));
  const filtros = filtrosDaAgenda(query);
  if (!dia.success || !filtros.success || !visao.success)
    return fail("validation_failed", "Escolha uma data válida.", 422, { requestId });
  const auth = await requireRole("manager", { requestId });
  if (!auth.ok) return auth.response;
  if (!(await feegowLigado())) return fail("not_found", "Módulo indisponível.", 404, { requestId });
  try {
    const db = bancoFeegow();
    const conexao = await carregarConexao(auth.org.orgId, db);
    if (!conexao)
      return fail("invalid_request", "Configure a conexão com o Feegow.", 409, { requestId });
    const api = await apiDaConexao(db, conexao.segredo);
    if (visao.data === "geral") {
      const [agenda, situacoes] = await Promise.allSettled([
        api.agendaGeral(conexao.agenda.unidade_id, dia.data),
        api.situacoes(),
      ]);
      if (agenda.status === "rejected") {
        return fail(
          "upstream_unavailable",
          "O Feegow não retornou a agenda. Confira a conexão e tente novamente.",
          502,
          { requestId },
        );
      }
      return ok(
        {
          vagas: null,
          agenda: agenda.value,
          situacoes: situacoes.status === "fulfilled" ? situacoes.value : [],
        },
        { requestId },
      );
    }
    const resolvida = z
      .object(agendaDeLeitura.shape)
      .safeParse({ ...conexao.agenda, ...filtros.data });
    if (!resolvida.success)
      return fail(
        "validation_failed",
        "Selecione local, especialidade, profissional e consulta.",
        422,
        { requestId },
      );
    const escolha = resolvida.data;
    if (Object.keys(filtros.data).length > 0) {
      if (!selecaoAgenda.safeParse(filtros.data).success)
        return fail("validation_failed", "Selecione especialidade, profissional e consulta.", 422, {
          requestId,
        });
      if (!(await conferirSelecaoFeegow(api, escolha))) {
        return fail("validation_failed", "Selecione uma combinação disponível no Feegow.", 422, {
          requestId,
        });
      }
    }
    const [vagas, agenda, situacoes] = await Promise.allSettled([
      api.vagas(escolha, dia.data, dia.data),
      api.consultas(escolha, dia.data),
      api.situacoes(),
    ]);
    if (vagas.status === "rejected" && agenda.status === "rejected") {
      return fail(
        "upstream_unavailable",
        "O Feegow não retornou a agenda. Confira a conexão e tente novamente.",
        502,
        { requestId },
      );
    }
    return ok(
      {
        vagas: vagas.status === "fulfilled" ? vagas.value : null,
        agenda: agenda.status === "fulfilled" ? agenda.value : null,
        situacoes: situacoes.status === "fulfilled" ? situacoes.value : [],
      },
      { requestId },
    );
  } catch {
    return fail("upstream_unavailable", "Não foi possível consultar a agenda do Feegow.", 502, {
      requestId,
    });
  }
}
