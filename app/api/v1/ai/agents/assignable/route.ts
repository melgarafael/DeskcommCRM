/**
 * GET /api/v1/ai/agents/assignable — destinos de atribuição que são AGENTES
 * (CRM Vivo Wave 1 / migration 0070): o par de /api/v1/team/assignable, que
 * lista os humanos.
 *
 * Por que uma rota nova em vez de reusar GET /api/v1/ai/agents: aquela é
 * manager+ (configuração de agente, com system_prompt e guardrails). Um `agent`
 * (vendedor) precisa apenas escolher o destino de um negócio — mesma exceção
 * deliberada e MÍNIMA que a rota de humanos já documenta. Exposto o mínimo: id,
 * nome e a versão PUBLICADA no momento da leitura.
 *
 * Esta rota é um PICKER, e só isso: agente desligado não deve receber negócio
 * novo. Quem é o dono ATUAL de um lead é outra pergunta e NÃO se responde aqui
 * — vem resolvido do board (`owner_agent`), sem esses filtros. Relaxar o filtro
 * daqui para "consertar" um nome que não aparece no card é consertar no lugar
 * errado.
 *
 * ⚠️ O filtro era `.eq("is_active", true)`, e ele errava nos DOIS sentidos —
 * porque `is_active` não é "está ligado" para `mcp_agent`, que é o que a tela
 * cria:
 *
 *   - **escondia quem atende:** "Novo agente" grava `is_active: false`
 *     (`app/app/ai/agents/[id]/_actions.ts`) e publicar nunca religa. Todo
 *     agente criado pela tela e publicado ficava fora deste picker enquanto
 *     respondia no WhatsApp;
 *   - **oferecia quem não atende:** `is_active` fica de pé quando o agente é
 *     pausado, então o agente pausado seguia listado como destino de negócio.
 *     (Pausar limpava `published_version_id` quando este filtro foi trocado;
 *     hoje grava só `paused_at`, e a versão segue publicada — por isso a
 *     régua precisa ler a pausa, não o ponteiro.)
 *
 * A régua agora é `agenteAtende` (`lib/ai/agents/no-ar.ts`), a mesma da tela e
 * dos workers.
 *
 * Auth: sessão OU token de integração (Spec 33, R1), por `resolveAuthDual`;
 * organization_id vem do JWT (sessão) ou da linha do token — nunca do
 * body/query. O token precisa de `config:read` e de papel admin (`tokenRole`).
 * Pela sessão o cliente é RLS-scoped; pelo token é a service role, que ignora a
 * RLS — por isso o `organization_id` das duas consultas abaixo é explícito e,
 * no ramo do token, é a única barreira.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { agenteAtende } from "@/lib/ai/agents/no-ar";
import { aplicarReguaDoAgenteDeVoz } from "@/lib/ai/agents/regua-do-agente-de-voz";

export const dynamic = "force-dynamic";

export interface AssignableAgent {
  agent_id: string;
  name: string;
  /** null para agentes sem versão, como os de telefonia. */
  version_number: number | null;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "ai_agents",
    role: "agent",
    scope: "config:read",
    tokenRole: "admin",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "ai_agents", requestId);
  if (teto) return teto;
  const orgId = authz.organizationId;

  // Filtro opcional por canal: quem monta um picker de destino de VOZ (ex.:
  // cadastro de número de telefone) não pode oferecer um agente de WhatsApp
  // como opção — ele simplesmente não sabe atender ligação nenhuma.
  const channel = new URL(req.url).searchParams.get("channel");

  const supabase = authz.supabase;
  let query = supabase
    .from("ai_agents")
    .select("id, name, published_version_id, kind, is_active, paused_at, archived_at")
    .eq("organization_id", orgId)
    .is("archived_at", null);
  if (channel === "whatsapp" || channel === "voice") query = query.eq("channel", channel);
  // Agente de voz pausado não atende ligação (#6776) — não pode ser oferecido
  // como destino do número. Mesma régua do worker de voz e do portão de
  // POST /api/v1/calls (`aplicarReguaDoAgenteDeVoz`), para os três lerem igual.
  if (channel === "voice") query = aplicarReguaDoAgenteDeVoz(query);
  const { data: agents, error } = await query
    .order("priority", { ascending: false })
    .order("created_at", { ascending: true });

  if (error) return fail("internal_error", error.message, 500, { requestId });

  const rows = (
    (agents ?? []) as Array<{
      id: string;
      name: string;
      published_version_id: string | null;
      kind: string | null;
      is_active: boolean | null;
      paused_at: string | null;
      archived_at: string | null;
    }>
  // O runtime da telefonia lê is_active no cadastro e não usa a versão; a pausa
  // já saiu na consulta (régua da voz), mas is_active segue aqui
  // porque o seletor não pode oferecer agente desligado.
  ).filter((agente) => channel === "voice" ? agente.is_active === true : agenteAtende(agente));

  const publishedIds = rows.map((a) => a.published_version_id).filter((v): v is string => !!v);
  const versionById = new Map<string, number>();
  if (publishedIds.length > 0) {
    const { data: versions, error: versionsErr } = await supabase
      .from("ai_agent_versions")
      .select("id, version_number")
      .eq("organization_id", orgId)
      .in("id", publishedIds);
    if (versionsErr) return fail("internal_error", versionsErr.message, 500, { requestId });
    for (const v of (versions ?? []) as Array<{ id: string; version_number: number }>) {
      versionById.set(v.id, v.version_number);
    }
  }

  const result: AssignableAgent[] = rows.map((a) => ({
    agent_id: a.id,
    name: a.name,
    version_number: a.published_version_id
      ? (versionById.get(a.published_version_id) ?? null)
      : null,
  }));

  return ok(result, { requestId });
}
