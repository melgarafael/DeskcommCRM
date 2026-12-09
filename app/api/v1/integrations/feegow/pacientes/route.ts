import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { fail, ok } from "@/lib/api/wrappers";
import { filtroPaciente } from "@/lib/feegow/cliente";
import { apiDaConexao, bancoFeegow, carregarConexao, feegowLigado } from "@/lib/feegow/conexao";

export async function POST(req: Request) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const entrada = z.union([
    z.strictObject({ tipo: z.literal("aniversariantes"), valor: z.iso.date() }),
    filtroPaciente,
  ]);
  const filtro = entrada.safeParse(await req.json().catch(() => null));
  if (!filtro.success)
    return fail("validation_failed", "Informe o CPF de 11 dígitos, o telefone com DDD ou uma data válida.", 422, {
      requestId,
    });
  const auth = await requireRole("manager", { requestId });
  if (!auth.ok) return auth.response;
  const denied = await requireSupportWrite();
  if (denied) return denied;
  if (!(await feegowLigado())) return fail("not_found", "Módulo indisponível.", 404, { requestId });
  try {
    const db = bancoFeegow();
    const conexao = await carregarConexao(auth.org.orgId, db);
    if (!conexao)
      return fail("invalid_request", "Salve a conexão com o Feegow.", 409, { requestId });
    const api = await apiDaConexao(db, conexao.segredo);
    const pacientes = filtro.data.tipo === "aniversariantes"
      ? await api.aniversariantes(filtro.data.valor)
      : await api.buscarPacientes(filtro.data);
    return ok(pacientes, { requestId });
  } catch {
    return fail("upstream_unavailable", "Não foi possível buscar pacientes no Feegow.", 502, {
      requestId,
    });
  }
}
