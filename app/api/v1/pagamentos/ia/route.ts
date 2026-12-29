/**
 * /api/v1/pagamentos/ia — como a IA cobra nesta empresa (ADR-0009, desenho §11.1):
 * os ajustes e quais agentes podem cobrar. Só administrador.
 *
 * Ligar ou desligar publica uma versão nova, igual à que está no ar com a
 * ferramenta a mais ou a menos. Religar só solta o freio: não mexe em versão.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { reverterParaVersao } from "@/lib/ai/agents/edicao";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { TETO_TOOLS_POR_AGENTE, excedeuTeto } from "@/lib/mcp/tools/selecao-por-pacote";
import { TEXTO_PADRAO_DO_AVISO, TEXTO_PADRAO_DO_LEMBRETE, gravarAjustes, lerAjustes, mudancaDosAjustes } from "@/lib/pagamentos/ajustes";
import { encerrarAvisoDoFreio } from "@/lib/pagamentos/freio";
import { contarLembretes } from "@/lib/pagamentos/lembrete";

import { portaoDosPagamentos } from "../_portao";

export const dynamic = "force-dynamic";

const FERRAMENTA = "crm_solicitar_pagamento";
const acaoSchema = z.strictObject({ agente_id: z.string().uuid(), acao: z.enum(["ligar", "desligar", "religar"]) });

interface LinhaDoAgente {
  id: string;
  name: string;
  published_version_id: string | null;
  cobranca_freada_em: string | null;
}
type Portao = Extract<Awaited<ReturnType<typeof portaoDosPagamentos>>, { ok: true }>;

async function agentesNoAr(p: Portao): Promise<(LinhaDoAgente & { ferramentas: string[] })[]> {
  const { data, error } = await p.admin
    .from("ai_agents")
    .select("id, name, published_version_id, cobranca_freada_em")
    .eq("organization_id", p.organizationId)
    .is("archived_at", null)
    .not("published_version_id", "is", null)
    .order("name");
  if (error) throw new Error(`agentes ilegíveis (${error.code})`);
  const agentes = (data ?? []) as LinhaDoAgente[];
  if (agentes.length === 0) return [];
  const { data: versoes, error: erroDasVersoes } = await p.admin
    .from("ai_agent_versions")
    .select("id, tool_ids")
    .eq("organization_id", p.organizationId)
    .in("id", agentes.map((a) => a.published_version_id!));
  if (erroDasVersoes) throw new Error(`versões ilegíveis (${erroDasVersoes.code})`);
  const porVersao = new Map(((versoes ?? []) as { id: string; tool_ids: string[] | null }[]).map((v) => [v.id, v.tool_ids ?? []]));
  return agentes.map((a) => ({ ...a, ferramentas: porVersao.get(a.published_version_id!) ?? [] }));
}

export async function GET() {
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  try {
    const [ajustes, agentes, lembretes] = await Promise.all([lerAjustes(p.admin, p.organizationId), agentesNoAr(p), contarLembretes(p.admin, p.organizationId)]);
    return ok(
      {
        ajustes,
        texto_padrao: p.t(TEXTO_PADRAO_DO_AVISO),
        texto_padrao_do_lembrete: p.t(TEXTO_PADRAO_DO_LEMBRETE),
        lembretes,
        agentes: agentes.map((a) => ({ id: a.id, nome: a.name, cobra: a.ferramentas.includes(FERRAMENTA), freado: a.cobranca_freada_em !== null })),
      },
      { requestId: p.requestId, headers: { "cache-control": "no-store" } },
    );
  } catch (e) {
    return p.falhou(e);
  }
}

export async function PATCH(req: NextRequest) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  const { requestId, admin, organizationId } = p;
  const corpo = mudancaDosAjustes.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", p.t("Pedido inválido."), 400, { requestId });
  try {
    const ajustes = await gravarAjustes(admin, organizationId, corpo.data);
    if (!ajustes) throw new Error("ajustes não gravados");
    await audit({
      action: "pagamento.ajustes_alterados",
      actorUserId: p.user.id,
      organizationId,
      bypassedRls: true,
      resourceType: "organization",
      resourceId: organizationId,
      requestId,
      metadata: { prazo_dias: ajustes.prazo_dias, avisar_cliente: ajustes.avisar_cliente, texto_proprio: ajustes.texto_do_aviso !== "", lembrar_cliente: ajustes.lembrar_cliente },
    });
    return ok({ ajustes }, { requestId });
  } catch (e) {
    return p.falhou(e);
  }
}

export async function POST(req: NextRequest) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  const { requestId, admin, organizationId, t } = p;
  const corpo = acaoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", t("Pedido inválido."), 400, { requestId });
  const { agente_id, acao } = corpo.data;
  try {
    const agente = (await agentesNoAr(p)).find((a) => a.id === agente_id);
    if (!agente) return fail("not_found", t("Este agente não está mais no ar."), 404, { requestId });

    if (acao === "religar") {
      const { error } = await admin
        .from("ai_agents")
        .update({ cobranca_freada_em: null, cobranca_religada_em: new Date().toISOString() })
        .eq("organization_id", organizationId)
        .eq("id", agente.id);
      if (error) throw new Error(`freio não solto (${error.code})`);
      await encerrarAvisoDoFreio(admin, organizationId, agente.name);
      await audit({
        action: "pagamento.agente_religado",
        actorUserId: p.user.id,
        organizationId,
        bypassedRls: true,
        resourceType: "ai_agent",
        resourceId: agente.id,
        requestId,
        metadata: { freado_em: agente.cobranca_freada_em },
      });
      return ok({ cobra: agente.ferramentas.includes(FERRAMENTA), freado: false }, { requestId });
    }

    const cobra = agente.ferramentas.includes(FERRAMENTA);
    if (cobra === (acao === "ligar")) return ok({ cobra, freado: agente.cobranca_freada_em !== null }, { requestId });
    const toolIds = acao === "ligar" ? [...agente.ferramentas, FERRAMENTA] : agente.ferramentas.filter((f) => f !== FERRAMENTA);
    if (acao === "ligar" && excedeuTeto(toolIds)) {
      return fail(
        "state_conflict",
        t("Este agente já usa o máximo de {maximo} capacidades. Desligue uma na tela dele e volte aqui.").replace("{maximo}", String(TETO_TOOLS_POR_AGENTE)),
        409,
        { requestId, details: { motivo: "teto_de_capacidades" } },
      );
    }
    const r = await reverterParaVersao(admin, {
      orgId: organizationId,
      agentId: agente.id,
      versionId: agente.published_version_id!,
      toolIds,
      ator: { userId: p.user.id, apiTokenId: null, requestId },
    });
    if (!r.ok) {
      return fail("state_conflict", t("Não consegui publicar o agente com essa mudança. Abra a tela dele, confira o que está pendente e publique por lá."), 409, {
        requestId,
        details: { motivo: r.error },
      });
    }
    return ok({ cobra: !cobra, freado: agente.cobranca_freada_em !== null }, { requestId });
  } catch (e) {
    return p.falhou(e);
  }
}
