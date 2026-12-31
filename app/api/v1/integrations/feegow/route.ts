import { z } from "zod";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  configuracaoAgendaSchema,
  clienteFeegow,
  permissoesCatalogoSchema,
} from "@/lib/feegow/cliente";
import {
  apiDaConexao,
  bancoFeegow,
  carregarConexao,
  feegowLigado,
  salvarConexao,
} from "@/lib/feegow/conexao";

const token = z.string().trim().max(8192).optional();
const entrada = z.strictObject({
  token,
  agenda: configuracaoAgendaSchema.extend({
    agenda_principal: z.boolean().default(false),
    agente_profissional_id: z.number().int().positive().optional(),
    agente_pode_consultar: z.boolean(),
    operacoes_catalogo: permissoesCatalogoSchema,
  }),
  agente_pode_agendar: z.boolean(),
});

export async function POST(req: Request) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const entrada = z
    .strictObject({ token, unidade_id: z.number().int().nonnegative().optional() })
    .safeParse(await req.json().catch(() => null));
  if (!entrada.success)
    return fail("validation_failed", "Confira o token da API.", 422, { requestId });
  const auth = await requireRole("admin", { requestId });
  if (!auth.ok) return auth.response;
  const denied = await requireSupportWrite();
  if (denied) return denied;
  if (!(await feegowLigado())) return fail("not_found", "Módulo indisponível.", 404, { requestId });
  try {
    const db = bancoFeegow();
    const conexao = entrada.data.token ? null : await carregarConexao(auth.org.orgId, db);
    if (!entrada.data.token && !conexao)
      return fail("validation_failed", "Informe o token da API do Feegow.", 422, { requestId });
    const api = entrada.data.token
      ? clienteFeegow(entrada.data.token)
      : await apiDaConexao(db, conexao!.segredo);
    const unidades = await api.unidades();
    const unidade = entrada.data.unidade_id;
    const profissionais =
      unidade !== undefined && unidades.some((item) => item.id === unidade)
        ? await api.catalogo("profissionais", { unidade_id: unidade })
        : [];
    return ok(
      { unidades, profissionais: profissionais.map(({ id, nome }) => ({ id, nome })) },
      { requestId },
    );
  } catch {
    return fail(
      "upstream_unavailable",
      "O Feegow não confirmou a conexão. Confira o token e tente novamente.",
      502,
      { requestId },
    );
  }
}

export async function PUT(req: Request) {
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const input = entrada.safeParse(await req.json().catch(() => null));
  if (!input.success)
    return fail("validation_failed", "Confira os campos da integração.", 422, { requestId });
  const auth = await requireRole("admin", { requestId });
  if (!auth.ok) return auth.response;
  const denied = await requireSupportWrite();
  if (denied) return denied;
  if (!(await feegowLigado())) return fail("not_found", "Módulo indisponível.", 404, { requestId });
  try {
    await salvarConexao(
      auth.org.orgId,
      input.data.agenda,
      input.data.token,
      input.data.agente_pode_agendar,
    );
    await audit({
      action: "feegow.configured",
      organizationId: auth.org.orgId,
      actorUserId: auth.user.id,
      resourceType: "feegow_connection",
      requestId,
      metadata: {
        agente_pode_agendar: input.data.agente_pode_agendar,
        agenda_principal: input.data.agenda.agenda_principal,
      },
    });
    return ok({ configurado: true }, { requestId });
  } catch {
    return fail(
      "upstream_unavailable",
      "Confira o token, os dados da agenda e tente novamente.",
      503,
      { requestId },
    );
  }
}
