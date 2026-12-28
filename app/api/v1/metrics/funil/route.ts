/**
 * GET /api/v1/metrics/funil — análise do funil (issue #1750).
 *
 * Três perguntas que o painel não respondia: quantos passam de cada etapa para
 * a seguinte, quanto tempo leva do primeiro contato ao fechamento, e de que
 * origem vêm os que fecham. A conta é `lib/metrics/funil.ts`; as leituras e a
 * montagem são `lib/metrics/funil-da-organizacao.ts`, a MESMA que a ferramenta
 * `crm_get_funnel_report` do servidor MCP chama. Aqui ficam a autorização e a
 * janela. Nenhuma tabela nova, nenhum SQL em banco de produção: as passagens
 * saem das atividades `stage_changed` que o relógio de etapa já grava
 * (dependência declarada no corpo da issue).
 *
 * Sessão OU token de servidor `dsk_…` com `mcp:read` (Spec 33, R3). Pelo token
 * não há RLS por atendente: o cliente é o de serviço, a organização vem da
 * LINHA do token e cada leitura da montagem filtra `organization_id` à mão;
 * como o token vê a organização inteira, ele exige papel `manager`.
 *
 * Escopo na sessão = a PRÓPRIA RLS, igual às rotas irmãs de métricas: leitura
 * com o client de sessão, então `crm_leads` (`fn_can_view_lead`) e
 * `crm_lead_activities` (policy que passa pelo mesmo `fn_can_view_lead`)
 * filtram sozinhos — atendente vê só os próprios negócios, gestor vê a
 * organização (spec 13, decisão G1-06e). A org vem do cookie validado, NUNCA
 * do query. Read-only ⇒ sem audit.
 *
 * CONTRA-MÉTRICA NO MESMO CORPO (doutrina `03-medida-do-proposito.md` §3.3):
 * a taxa de conversão só responde sozinha se vier junto com o custo de
 * empurrá-la — turnos até o desfecho e opt-outs. Os dois números já saem de
 * `fn_atrito_metrics` na MESMA janela, então este payload os repete em vez de
 * recalcular: mesma fonte, mesmo denominador, zero SQL novo. Se a RPC falhar,
 * a contra-métrica vem `null` com a razão escrita — nunca some e nunca vira 0.
 *
 * ─── As duas parcelas do período (fatia 2, item 1, da #3602) ────────────────
 * `valores_do_periodo` devolve "vendido único" (`value_cents`) e "recorrência
 * nova mensal" (`recurring_value_cents` dos ganhos da janela) SEPARADOS, mais a
 * contagem de negócios com recorrência. É aditivo: org que não usa recorrência
 * recebe zero nos dois e nada mais muda. Nunca existe um campo com a soma das
 * duas — a régua mora em `lib/metrics/valores-do-periodo.ts`.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import {
  carregarFunilDaOrganizacao,
  JANELA_PADRAO_DO_FUNIL_MS,
} from "@/lib/metrics/funil-da-organizacao";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  // piso agent (vê as próprias); a RLS é quem garante o escopo de cada linha.
  // O token vê a organização inteira, então exige `manager`.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "metrics",
    role: "agent",
    scope: "mcp:read",
    tokenRole: "manager",
  });
  if (!authz.ok) return authz.response;
  // Está em PUBLIC_PATHS: o teto do token é a única contagem das chamadas dele.
  const teto = await tetoDeEscritaDoToken(authz, "metrics", requestId);
  if (teto) return teto;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);

  const url = new URL(req.url);
  const parsed = querySchema.safeParse({
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
  });
  if (!parsed.success) {
    return fail("validation_failed", t("Query inválida."), 422, {
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
      requestId,
    });
  }

  const to = parsed.data.to ? new Date(parsed.data.to) : new Date();
  const from = parsed.data.from
    ? new Date(parsed.data.from)
    : new Date(to.getTime() - JANELA_PADRAO_DO_FUNIL_MS);
  if (from.getTime() >= to.getTime()) {
    return fail("validation_failed", t("Janela inválida: 'from' deve ser anterior a 'to'."), 422, {
      requestId,
    });
  }
  const de = from.toISOString();
  const ate = to.toISOString();

  const resultado = await carregarFunilDaOrganizacao(authz.supabase, {
    organizationId: authz.organizationId,
    de,
    ate,
  });
  if (!resultado.ok) {
    // Sem funil pedido, o único motivo possível é o erro de leitura.
    return fail(
      "internal_error",
      resultado.motivo === "leitura" ? resultado.erro : resultado.motivo,
      500,
      { requestId },
    );
  }

  return ok(resultado.relatorio, { requestId });
}
