/**
 * GET /api/v1/conversations/ocultas-por-pausa: os canais PAUSADOS que estão
 * escondendo conversa de quem pergunta (#6216).
 *
 * A lista e os contadores tiram as conversas de canal pausado, e isso está
 * certo. O que faltava era o Inbox dizer que tirou: quem relatou só descobriu
 * horas depois por que a caixa tinha esvaziado.
 *
 * O client é o da SESSÃO, então a RLS de `conversations` decide o que conta:
 * canal pausado cujas conversas esta pessoa não poderia ver não sai na resposta.
 * Contato pessoal fica fora, como nas abas de atendimento.
 *
 * Sem quantidade, de propósito: contar o histórico inteiro de um canal é a
 * leitura cara que o #4325 tirou do Inbox. Aqui cada canal pausado custa uma
 * linha (`limit(1)`), e a tela só chama esta rota quando há canal pausado.
 */
import { randomUUID } from "node:crypto";

import { ok, fail } from "@/lib/api/wrappers";
import { orgAtivaDaApi } from "@/lib/auth/require-role";
import { loadAuthUser } from "@/lib/auth/server";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { DISABLED_KEY } from "@/lib/channels/desativado";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const user = await loadAuthUser();
  if (!user) return fail("unauthenticated", "Auth required.", 401, { requestId });
  const ativa = await orgAtivaDaApi(user, requestId);
  if (!ativa.ok) return ativa.response;
  if (!ativa.org) {
    return fail("no_active_org", traduzir("No active organization.", user.idioma), 403, { requestId });
  }
  const org = ativa.org.orgId;
  const supabase = await createClient();

  const pausados = () =>
    supabase
      .from("channel_sessions")
      .select("id")
      .eq("organization_id", org)
      .in("provider", [...PROVIDERS_DE_MENSAGEM])
      .filter(`metadata->>${DISABLED_KEY}`, "eq", "true");
  // Arquivado é canal excluído, não pausado: não há o que retomar.
  const canais = await queryTolerantToMissingArchived(
    () => pausados().is(ARCHIVED_AT, null),
    () => pausados(),
  );
  if (canais.error) return fail("internal_error", canais.error.message, 500, { requestId });

  const leituras = await Promise.all(
    (canais.data ?? []).map(async ({ id }) => ({
      id,
      ...(await supabase
        .from("conversations")
        .select("id")
        .eq("organization_id", org)
        .eq("channel_session_id", id)
        .eq("contato_pessoal", false)
        .limit(1)),
    })),
  );
  const falha = leituras.find((l) => l.error)?.error;
  if (falha) return fail("internal_error", falha.message, 500, { requestId });

  return ok(
    { canais: leituras.filter((l) => (l.data ?? []).length > 0).map((l) => l.id) },
    { requestId },
  );
}
