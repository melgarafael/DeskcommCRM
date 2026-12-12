/**
 * GET /api/v1/conversations/[id]/ritmo-de-conversas-novas — o sinal de ritmo da
 * conexão que fala nesta conversa (#5893).
 *
 * ## O que devolve
 *
 * Quantas conversas NOVAS o número abriu na última hora e nas últimas 24h, os
 * limites que valem para ele (a coluna da conexão, ou o default do degrau de
 * aquecimento) e o nível — `ok` ou `atencao`, a partir de 80% do limite. É o que
 * a faixa do inbox desenha.
 *
 * ## O que NÃO faz
 *
 * Não recusa nada e não é consultado pelo envio: `POST /api/v1/messages` segue
 * intocado por este aviso. A faixa é o produto, e ela não pode virar porta.
 *
 * ## `null` é resposta legítima
 *
 * Canal sem risco de ban (Meta Cloud e afins) não é restringido por volume, e
 * avisar ali seria ruído. A rota responde `{ ritmo: null }` nesse caso — e não
 * 404, porque a conversa EXISTE e o inbox só não tem o que mostrar. A conversa
 * de outra organização continua dando 404, como em `notes`: o 404 honesto evita
 * vazar existência entre tenants.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  avaliarRitmoDaConversa,
  depsDoRitmoDeConversasNovas,
} from "@/lib/messaging/ritmo-de-conversas-novas";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, { params }: RouteParams): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "conversations",
    // `viewer`, como o GET da conversa e o das mensagens: é leitura, e a sessão
    // de suporte em modo somente leitura também abre o inbox.
    role: "viewer",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "conversations", requestId);
  if (teto) return teto;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? "pt-BR");
  const { organizationId } = authz;
  const { id } = await params;

  // A conversa é confirmada com o cliente da SESSÃO (a RLS decide o que existe
  // para quem pergunta); a contagem é da CONEXÃO, então ela usa o admin — toda
  // consulta filtra `organization_id`, como em `depsDoRitmo`.
  const { data: conversa } = await authz.supabase
    .from("conversations")
    .select("id")
    .eq("id", id)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!conversa) return fail("not_found", t("Conversa não encontrada."), 404, { requestId });

  try {
    const ritmo = await avaliarRitmoDaConversa(depsDoRitmoDeConversasNovas(createAdminClient()), {
      organizationId,
      conversationId: id,
    });
    return ok({ ritmo }, { requestId });
  } catch {
    // Leitura que falha não derruba o inbox: a faixa simplesmente não aparece.
    // Um 500 aqui pintaria a tela de erro por um aviso.
    return ok({ ritmo: null }, { requestId });
  }
}
