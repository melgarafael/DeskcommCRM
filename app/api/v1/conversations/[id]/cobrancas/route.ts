/**
 * /api/v1/conversations/[id]/cobrancas — COBRAR o cliente desta conversa, na conta
 * da empresa (ADR-0009). GET diz ao diálogo o que dá para fazer antes de a pessoa
 * digitar; POST cria a cobrança e, se pedido, a envia em nome de quem clicou.
 *
 * O CPF/CNPJ do corpo vai ao gateway e não é gravado, logado nem auditado.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { chaveDaRequisicao } from "@/lib/api/idempotency";
import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { conversaForaDoAlcance } from "@/lib/inbox/conversa-ao-alcance";
import { adaptadorDeRecebimento } from "@/lib/pagamentos/adaptadores";
import { lerAjustes } from "@/lib/pagamentos/ajustes";
import { PIX_DA_EMPRESA, cobrancaParaTela, lerCobranca } from "@/lib/pagamentos/cobranca";
import { criarCobranca, INSTRUMENTO_PADRAO, MAXIMO_DE_ABERTAS_POR_CONTATO, type MotivoDaRecusaDaCobranca } from "@/lib/pagamentos/cobrar";
import { contaAtiva } from "@/lib/pagamentos/conta";
import { hojeNaEmpresa } from "@/lib/pagamentos/dia";
import { FRASE_DO_IMPEDIMENTO, entregarCobranca, prepararEntrega } from "@/lib/pagamentos/entregar";
import { AO_PAGAR, VALOR_MAXIMO_CENTS } from "@/lib/pagamentos/vocabulario";
import { createClient } from "@/lib/supabase/server";

import { portaoDosPagamentos } from "../../../pagamentos/_portao";

export const dynamic = "force-dynamic";

const corpoSchema = z.strictObject({
  valor_cents: z.number().int().positive().max(VALOR_MAXIMO_CENTS),
  descricao: z.string().trim().min(1).max(200),
  vence_em: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Ausente = o único negócio aberto do contato; `null` = nenhum. */
  lead_id: z.string().uuid().nullable().optional(),
  ao_pagar: z.enum(AO_PAGAR).optional(),
  vence_sozinha: z.boolean().optional(),
  documento: z.string().trim().max(20).optional(),
  /** Ausente = a conta conectada. */
  via: z.enum(["conta", PIX_DA_EMPRESA]).optional(),
  enviar: z.boolean(),
  /** A sugestão da IA que a pessoa revisou: a mesma linha vira a cobrança. */
  sugestao_id: z.string().uuid().optional(),
});

const FRASE_DA_RECUSA: Record<MotivoDaRecusaDaCobranca, string> = {
  sem_conta: "Conecte uma conta em Receber pagamentos para cobrar.",
  sem_chave_pix: "Cadastre a chave Pix da empresa em Receber pagamentos para cobrar assim.",
  conta_nao_abre: "A conta de recebimento precisa ser conectada de novo em Receber pagamentos.",
  valor_invalido: "Informe um valor válido.",
  valor_abaixo_do_minimo: "O valor está abaixo do mínimo aceito pelo meio de pagamento.",
  prazo_invalido: "Escolha um prazo entre hoje e um ano.",
  contato_indisponivel: "Este contato não está mais disponível para cobrança.",
  negocio_invalido: "O negócio escolhido não está mais aberto.",
  limite_de_abertas: "Este contato já tem cobranças abertas demais. Cancele uma antes de criar outra.",
  limite_do_dia: "Este contato já recebeu cobranças demais nas últimas 24 horas.",
  falta_documento: "Informe o CPF ou CNPJ de quem vai pagar.",
  documento_invalido: "O CPF ou CNPJ não é válido.",
  chave_recusada: "O meio de pagamento recusou a chave da empresa. Peça a quem administra para trocá-la em Receber pagamentos.",
  gateway_fora: "O meio de pagamento não respondeu. Nada foi criado. Tente de novo em alguns minutos.",
  gateway_recusou: "O meio de pagamento recusou a cobrança.",
  proposta_ja_cobrada: "Esta proposta já tem outra cobrança aberta. Envie de novo a que existe ou cancele antes de criar outra.",
  sugestao_ja_decidida: "Esta sugestão já foi cobrada ou descartada.",
};

interface Contexto {
  params: Promise<{ id: string }>;
}

async function abrir(ctx: Contexto) {
  const { id: conversationId } = await ctx.params;
  const p = await portaoDosPagamentos("agent");
  if (!p.ok) return p;
  // O cliente da SESSÃO decide o alcance; as tabelas de pagamento só o servidor lê por inteiro.
  const sessao = await createClient();
  const ator = { type: "user", id: p.user.id, role: p.papel } as const;
  const fora = await conversaForaDoAlcance(sessao, { organizationId: p.organizationId, actor: ator }, conversationId, { requestId: p.requestId, t: p.t });
  if (fora) return { ok: false, response: fora } as const;
  return { ...p, conversationId, sessao, ator };
}

export async function GET(_req: NextRequest, ctx: Contexto) {
  const p = await abrir(ctx);
  if (!p.ok) return p.response;
  const { admin, organizationId, conversationId, requestId, t } = p;
  try {
    const [conta, entrega, hoje, ajustes] = await Promise.all([
      contaAtiva(admin, organizationId),
      prepararEntrega(admin, { organizationId, conversationId, userId: p.user.id }),
      hojeNaEmpresa(admin, organizationId),
      lerAjustes(admin, organizationId),
    ]);
    // Pela sessão: a pessoa só escolhe entre os negócios que enxerga.
    const { data: negocios, error } = entrega?.contactId
      ? await p.sessao
          .from("crm_leads")
          .select("id, title")
          .eq("organization_id", organizationId)
          .eq("contact_id", entrega.contactId)
          .eq("status", "open")
          .order("created_at", { ascending: false })
          .limit(20)
      : { data: [], error: null };
    if (error) throw new Error(`negocios ilegíveis (${error.code})`);
    return ok(
      {
        conectada: conta !== null,
        pix_da_empresa: ajustes.pix !== null,
        teste: conta?.mode === "teste",
        minimo_cents: conta ? (adaptadorDeRecebimento(conta.provider)?.instrumentos[INSTRUMENTO_PADRAO]?.minimoCents ?? 0) : 0,
        hoje,
        impedimento: entrega?.impedimento ? { motivo: entrega.impedimento, mensagem: t(FRASE_DO_IMPEDIMENTO[entrega.impedimento]) } : null,
        cobravel: entrega?.contactId != null && entrega.impedimento !== "conversa_de_grupo" && entrega.impedimento !== "contato_pessoal",
        negocios: (negocios ?? []).map((n) => ({ id: n.id as string, titulo: (n.title as string | null) ?? "" })),
      },
      { requestId, headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return p.falhou(e);
  }
}

export async function POST(req: NextRequest, ctx: Contexto) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await abrir(ctx);
  if (!p.ok) return p.response;
  const { admin, organizationId, conversationId, requestId, t, user, ator } = p;

  const chave = chaveDaRequisicao(req);
  if (chave === null || !z.string().uuid().safeParse(chave).success) {
    // Sem ela, um clique repetido por rede lenta viraria duas cobranças.
    return fail("validation_failed", t("Pedido inválido."), 400, { requestId, details: { falta: "Idempotency-Key" } });
  }
  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    // Só os nomes dos campos: `flatten` de um corpo estranho poderia repetir o CPF.
    return fail("validation_failed", t("Pedido inválido."), 400, { requestId, details: { campos: corpo.error.issues.map((i) => i.path.join(".")) } });
  }
  const d = corpo.data;
  try {
    const entrega = await prepararEntrega(admin, { organizationId, conversationId, userId: user.id });
    if (!entrega?.contactId) return fail("not_found", t("Conversa não encontrada."), 404, { requestId });
    const impede = entrega.impedimento;
    if (impede && (d.enviar || impede === "conversa_de_grupo" || impede === "contato_pessoal")) {
      return fail("cobranca_recusada", t(FRASE_DO_IMPEDIMENTO[impede]), 422, { requestId, details: { motivo: impede, sem_enviar: impede !== "conversa_de_grupo" && impede !== "contato_pessoal" } });
    }
    if (d.lead_id) {
      const { data: visivel } = await p.sessao.from("crm_leads").select("id").eq("organization_id", organizationId).eq("id", d.lead_id).maybeSingle();
      if (!visivel) return fail("cobranca_recusada", t(FRASE_DA_RECUSA.negocio_invalido), 422, { requestId, details: { motivo: "negocio_invalido" } });
    }

    const sugestao = d.sugestao_id ? await lerCobranca(admin, organizationId, d.sugestao_id) : null;
    // O contato pode ter mudado desde a sugestão: ela só vale para quem a recebeu.
    if (d.sugestao_id && (sugestao?.conversation_id !== conversationId || sugestao.contact_id !== entrega.contactId)) {
      return fail("cobranca_recusada", t(FRASE_DA_RECUSA.sugestao_ja_decidida), 422, { requestId, details: { motivo: "sugestao_ja_decidida" } });
    }

    const r = await criarCobranca(admin, {
      sugestao,
      organizationId,
      conversationId,
      contactId: entrega.contactId,
      ...(d.lead_id === undefined ? {} : { leadId: d.lead_id }),
      valorCents: d.valor_cents,
      descricao: d.descricao,
      venceEm: d.vence_em,
      ...(d.vence_sozinha ? { venceSozinha: true } : {}),
      ...(d.ao_pagar ? { aoPagar: d.ao_pagar } : {}),
      ...(d.via === PIX_DA_EMPRESA ? { pelaChaveDaEmpresa: true } : {}),
      documento: d.documento?.replace(/\D/g, "") || null,
      chaveDeIdempotencia: chave,
      origem: sugestao ? "ia" : "pessoa",
      criadoPorUserId: user.id,
      ator,
      requestId,
    });
    if (!r.ok && r.motivo === "ainda_criando") {
      return ok({ cobranca: cobrancaParaTela(r.cobranca), entrega: null }, { requestId, headers: { "cache-control": "no-store" } });
    }
    if (!r.ok) {
      const fora = r.motivo === "gateway_fora";
      return fail("cobranca_recusada", t(FRASE_DA_RECUSA[r.motivo]), fora ? 503 : 422, {
        requestId,
        details: { motivo: r.motivo, ...(r.detalhe ?? {}), ...(r.motivo === "limite_de_abertas" ? { maximo: MAXIMO_DE_ABERTAS_POR_CONTATO } : {}) },
      });
    }
    // A chave de idempotência é da empresa: a de outra conversa não abre a cobrança dela aqui.
    if (r.cobranca.conversation_id !== conversationId) return fail("state_conflict", t("Pedido inválido."), 409, { requestId });
    const entregue = d.enviar && r.cobranca.status === "pendente" ? await entregarCobranca(admin, p.sessao, r.cobranca, { ator, requestId, idioma: user.idioma }) : null;
    return ok(
      { cobranca: { ...cobrancaParaTela(r.cobranca), ...(entregue?.enviada ? { enviado_em: entregue.enviadoEm } : {}) }, entrega: entregue },
      { requestId, status: r.repetida ? 200 : 201, headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return p.falhou(e);
  }
}
