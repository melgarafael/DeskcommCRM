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
import { mensagemDoErro } from "@/lib/atendimento/erro-de-canal";
import { enrollFollowupFlow } from "@/lib/followup/enroll";
import {
  MAX_CONTATOS_POR_LOTE,
  NUMERO_DESCONHECIDO,
  inscreverEmLote,
  preverEmLote,
  type DbDaInscricaoEmLote,
  type PreviaDoNumero,
} from "@/lib/followup/inscricao-em-lote";
import { nomeDoCanal } from "@/lib/channels/estado";
import { RITMO_DO_LOTE_PADRAO, ritmoDoLoteSchema, type RitmoDoLote } from "@/lib/followup/ritmo-do-lote";
import { fusoUtilizavel, fusoValido } from "@/lib/tempo/fusos";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * Uma leitura do lote que não respondeu. Sobe até o fim da rota, que registra a
 * causa no log, com o `request_id`, e responde no envelope de erro da API.
 */
class LeituraDoLoteNaoConcluiu extends Error {
  constructor(
    readonly onde: string,
    readonly causa: { message?: string; code?: string },
  ) {
    super("leitura_do_lote_nao_concluiu");
  }
}

const inscricaoEmLoteSchema = z
  .strictObject({
    pointer_id: z.string().uuid(),
    /**
     * A seleção do quadro é por NEGÓCIO (`lead.id`). A rota resolve
     * `crm_leads.contact_id` dentro da organização (#5411); negócio sem contato
     * vira recusa com motivo, não inscrição silenciosa de outra pessoa.
     */
    lead_ids: z.array(z.string().uuid()).min(1).max(MAX_CONTATOS_POR_LOTE).optional(),
    /** Compatibilidade com quem já chama a rota pelo id do contato. */
    contact_ids: z.array(z.string().uuid()).min(1).max(MAX_CONTATOS_POR_LOTE).optional(),
    ritmo: ritmoDoLoteSchema.optional(),
    /**
     * `true` = só a PRÉVIA (#5411): a rota resolve os números e devolve
     * `previa`/`total` sem chamar `inscreve`. É o que a tela usa para mostrar
     * "quantos entram por dia, quantos dias e a primeira vaga" antes de
     * confirmar. Sem o campo, inscreve de verdade (padrão de antes).
     */
    simular: z.boolean().optional(),
  })
  .superRefine((valor, ctx) => {
    if (!valor.lead_ids && !valor.contact_ids) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["lead_ids"],
        message: "Informe lead_ids ou contact_ids.",
      });
    }
    if (valor.lead_ids && valor.contact_ids) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["lead_ids"],
        message: "Informe lead_ids OU contact_ids, não os dois.",
      });
    }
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
      logger.error("[followups/bulk] o lote não concluiu", {
        onde: "organizations",
        organization_id: organizationId,
        requestId,
        error: (error.message ?? "sem detalhe").slice(0, 500),
        ...(error.code ? { code: error.code } : {}),
      });
      return fail("internal_error", t("Não foi possível ler o fuso da organização."), 500, {
        requestId,
      });
    }
    fuso = fusoUtilizavel((data as { timezone?: string | null } | null)?.timezone);
  }

  const ritmo: RitmoDoLote = { ...RITMO_DO_LOTE_PADRAO, ...parsed.data.ritmo, fuso };

  const admin = createAdminClient();
  // Quantos contatos ESTA chamada já inscreveu: se o lote parar no meio, a
  // resposta diz que parte já entrou, em vez de mandar repetir.
  let inscritos = 0;
  const db: DbDaInscricaoEmLote = {
    // A seleção do quadro traz NEGÓCIOS, não contatos: resolve o contato DENTRO
    // da organização (o filtro de tenancy vai na própria consulta; negócio de
    // outra org não é encontrado e vira recusa `sem_contato`).
    async contatoDoNegocio(leadId) {
      const { data, error } = await admin
        .from("crm_leads")
        .select("contact_id")
        .eq("organization_id", organizationId)
        .eq("id", leadId)
        .maybeSingle();
      if (error) throw new LeituraDoLoteNaoConcluiu("crm_leads", error);
      return (data as { contact_id?: string | null } | null)?.contact_id ?? null;
    },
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
      if (error) throw new LeituraDoLoteNaoConcluiu("conversations", error);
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
      inscritos += 1;
      const id = resultado.enrollment.id;
      return { ok: true, enrollment_id: typeof id === "string" ? id : null };
    },
  };

  /**
   * A prévia agrupa pelo `channel_session_id` da conversa — um UUID. A tela
   * mostra o nome que o operador reconhece (o mesmo da tela de canais), lido de
   * `channel_sessions` DENTRO da organização; o grupo sem número vira "Sem
   * número", nunca o literal `sem_numero`.
   */
  async function rotular(previa: PreviaDoNumero[]): Promise<PreviaDoNumero[]> {
    const ids = previa.map((p) => p.numero).filter((n) => n !== NUMERO_DESCONHECIDO);
    const sessoes = new Map<string, { display_name: string | null; phone_number: string | null }>();
    if (ids.length > 0) {
      const { data, error } = await admin
        .from("channel_sessions")
        .select("id, display_name, phone_number")
        .eq("organization_id", organizationId)
        .in("id", ids);
      if (error) throw new LeituraDoLoteNaoConcluiu("channel_sessions", error);
      for (const s of data ?? []) sessoes.set(s.id, s);
    }
    return previa.map((p) => ({
      ...p,
      rotulo:
        p.numero === NUMERO_DESCONHECIDO ? t("Sem número") : nomeDoCanal(sessoes.get(p.numero) ?? {}, t),
    }));
  }

  try {
    if (parsed.data.simular) {
      const simulacao = await preverEmLote(
        { db, clock: () => new Date() },
        {
          leadIds: parsed.data.lead_ids,
          contactIds: parsed.data.contact_ids,
          ritmo,
        },
      );
      return ok(
        { simulado: true, ...simulacao, previa: await rotular(simulacao.previa) },
        { requestId },
      );
    }

    const resumo = await inscreverEmLote(
      { db, clock: () => new Date() },
      {
        leadIds: parsed.data.lead_ids,
        contactIds: parsed.data.contact_ids,
        ritmo,
      },
    );

    return ok({ ...resumo, previa: await rotular(resumo.previa) }, { requestId, status: 201 });
  } catch (erro) {
    // Com parte do lote já inscrita, qualquer exceção responde quantos contatos
    // já entraram. Sem ninguém inscrito, só a leitura do lote responde aqui: a
    // outra exceção segue subindo.
    const leitura = erro instanceof LeituraDoLoteNaoConcluiu ? erro : null;
    if (leitura === null && inscritos === 0) throw erro;
    const causa: { message?: string; code?: string } = leitura?.causa ?? { message: mensagemDoErro(erro) };
    logger.error("[followups/bulk] o lote não concluiu", {
      onde: leitura?.onde ?? "excecao",
      organization_id: organizationId,
      requestId,
      inscritos,
      error: (causa.message ?? "sem detalhe").slice(0, 500),
      ...(causa.code ? { code: causa.code } : {}),
    });
    const investigar = `informe o request_id ${requestId} a quem administra a instalação (o detalhe fica no log do servidor).`;
    return fail(
      "internal_error",
      inscritos > 0
        ? "Não foi possível concluir o lote, e o motivo não está no seu pedido. Parte do lote JÁ foi inscrita por " +
            `esta chamada (${inscritos} contato(s)): antes de repetir, confira quem já entrou no fluxo. ` +
            `Para investigar, ${investigar}`
        : "Não foi possível concluir o lote agora, e o motivo não está no seu pedido. Tente de novo em instantes; " +
            `se repetir, ${investigar}`,
      500,
      { requestId },
    );
  }
}
