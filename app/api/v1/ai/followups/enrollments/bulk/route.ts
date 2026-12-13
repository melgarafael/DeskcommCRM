import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/ai/followups/enrollments/bulk — inscreve VÁRIOS contatos num
 * fluxo com ritmo por número de saída (#5349).
 *
 * A inscrição individual (`POST /api/v1/ai/followups/enrollments`) NÃO muda:
 * continua imediata. Este é o caminho do lote, e a única coisa que ele
 * acrescenta é o `next_eval_at` escalonado — sem ele, inscrever 92 negócios de
 * uma vez vira dezenas de primeiras mensagens do mesmo número na mesma janela,
 * o padrão que já rendeu bloqueio de 12 horas.
 *
 * O corpo aceita `ritmo` (`por_dia`, `hora_inicio`, `hora_fim`, `fuso`); sem
 * ele vale o exemplo da issue: 20 por dia por número, a partir de amanhã às 10h.
 * A resposta traz a prévia por número (quantos entram por dia, quantos dias) e,
 * para cada contato recusado, o motivo — recusa de um não derruba o lote.
 *
 * O lote é visível e cancelável como qualquer inscrição: cada contato aceito é
 * uma linha normal de `followup_enrollments`, pausável/cancelável pelas rotas
 * que já existem.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { enrollFollowupFlow } from "@/lib/followup/enroll";
import {
  MAX_CONTATOS_POR_LOTE,
  inscreverEmLote,
  preverEmLote,
  type DbDaInscricaoEmLote,
} from "@/lib/followup/inscricao-em-lote";
import { RITMO_DO_LOTE_PADRAO, ritmoDoLoteSchema, type RitmoDoLote } from "@/lib/followup/ritmo-do-lote";
import { fusoUtilizavel, fusoValido } from "@/lib/tempo/fusos";
import { traduzir } from "@/lib/i18n/dicionario";

export const dynamic = "force-dynamic";

const inscricaoEmLoteSchema = z.strictObject({
  pointer_id: z.string().uuid(),
  contact_ids: z.array(z.string().uuid()).min(1).max(MAX_CONTATOS_POR_LOTE),
  ritmo: ritmoDoLoteSchema.optional(),
  /**
   * `true` = só a PRÉVIA (#5411): a rota resolve os números e devolve
   * `previa`/`total` sem chamar `inscreve`. É o que a tela usa para mostrar
   * "quantos entram por dia, quantos dias e a primeira vaga" antes de
   * confirmar. Sem o campo, inscreve de verdade (padrão de antes).
   */
  simular: z.boolean().optional(),
});

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  // Lote é operação de carteira inteira, não do cliente aberto na tela: o piso
  // aqui é `manager`+, ao contrário do POST individual (`agent`+ com posse).
  const authz = await requireRole("manager", { requestId, resource: "followup_enrollments" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { user, org: activeOrg } = authz;
  const organizationId = activeOrg.orgId;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail("invalid_request", t("Body JSON inválido."), 400, { requestId });
  }

  const parsed = inscricaoEmLoteSchema.safeParse(raw);
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  /**
   * O FUSO VEM DA ORGANIZAÇÃO QUANDO O CORPO NÃO O TRAZ (#5411).
   *
   * Antes, o schema preenchia `America/Sao_Paulo` em silêncio e o lote de uma
   * organização em Manaus, Assunção ou Lisboa agendava no relógio de Brasília.
   * `fusoUtilizavel` é a cadeia que o resto do produto usa: aceita o valor da
   * coluna só se o `Intl` o reconhecer, senão cai no padrão — a coluna é texto
   * livre e não tem CHECK (`supabase/baseline.sql`).
   */
  let fuso: string;
  if (parsed.data.ritmo?.fuso !== undefined) {
    // Fuso EXPLÍCITO e inexistente vira 422 ANTES de chegar ao `Intl`, que
    // lançaria `RangeError` e derrubaria a chamada em 500. É o mesmo código e
    // o mesmo formato dos outros erros de validação da rota.
    if (!fusoValido(parsed.data.ritmo.fuso)) {
      return fail("validation_failed", t("Campos inválidos."), 422, {
        requestId,
        details: {
          formErrors: [],
          fieldErrors: { "ritmo.fuso": [t("Fuso horário inexistente.")] },
        },
      });
    }
    fuso = parsed.data.ritmo.fuso;
  } else {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("organizations")
      .select("timezone")
      .eq("id", organizationId)
      .maybeSingle();
    if (error) {
      return fail("internal_error", t("Não foi possível ler o fuso da organização."), 500, {
        requestId,
      });
    }
    fuso = fusoUtilizavel((data as { timezone?: string | null } | null)?.timezone);
  }

  const ritmo: RitmoDoLote = { ...RITMO_DO_LOTE_PADRAO, ...parsed.data.ritmo, fuso };

  const admin = createAdminClient();
  const db: DbDaInscricaoEmLote = {
    // O número é o da conversa mais recente do contato — a mesma sessão que o
    // `fn_service_begin` vai escolher ao abrir a fronteira da inscrição.
    async numeroDoContato(contactId) {
      const { data, error } = await admin
        .from("conversations")
        .select("channel_session_id")
        .eq("organization_id", organizationId)
        .eq("contact_id", contactId)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data?.channel_session_id ?? null;
    },
    async inscreve(contactId, nextEvalAt) {
      const resultado = await enrollFollowupFlow(admin, {
        organizationId,
        pointerId: parsed.data.pointer_id,
        contactId,
        actorUserId: user.id,
        requestId,
        nextEvalAt,
      });
      if (!resultado.ok) {
        return { ok: false, code: resultado.code, message: resultado.message };
      }
      const id = resultado.enrollment.id;
      return { ok: true, enrollment_id: typeof id === "string" ? id : null };
    },
  };

  if (parsed.data.simular) {
    const previa = await preverEmLote(
      { db, clock: () => new Date() },
      { contactIds: parsed.data.contact_ids, ritmo },
    );
    return ok({ simulado: true, ...previa }, { requestId });
  }

  const resumo = await inscreverEmLote(
    { db, clock: () => new Date() },
    {
      contactIds: parsed.data.contact_ids,
      ritmo,
    },
  );

  return ok(resumo, { requestId, status: 201 });
}
