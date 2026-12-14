/**
 * GET /api/v1/webchat/historico — as mensagens da conversa do visitante, para a janela
 * redesenhar depois de uma recarga da página.
 *
 * Pública, com o token de visitante no cabeçalho `Authorization: Bearer` (nunca na URL). A
 * conexão, a organização e a conversa saem do TOKEN e da linha da conexão no banco. O pedido não
 * traz corpo nem parâmetro nenhum: não há por onde escolher a conversa de outro visitante. O que
 * volta, e o que nunca volta, está em `lib/channels/webchat/historico.ts`.
 *
 * Responde `{ data: { mensagens: [...] } }`. Sem conversa, com a conversa parada há mais de 24
 * horas ou com o contato anonimizado, a lista vem vazia (200): a janela abre limpa.
 */
import { fail, ok } from "@/lib/api/wrappers";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { conexaoPeloId, tokenDoBearer } from "@/lib/channels/webchat/conexao-pela-chave";
import { descreverErro } from "@/lib/channels/webchat/entrada-publica";
import { lerHistoricoDoVisitante } from "@/lib/channels/webchat/historico";
import { lerTokenDeVisitante } from "@/lib/channels/webchat/token";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Por visitante: 6 leituras por minuto. A janela pede uma por carga da página. */
const LIMITE_POR_VISITANTE = 6;
const JANELA_SEGUNDOS = 60;

const SEM_CACHE = { "Cache-Control": "no-store" };

export async function GET(req: Request) {
  try {
    const token = tokenDoBearer(req.headers);
    if (!token) return fail("unauthenticated", "Missing token.", 401, { headers: SEM_CACHE });

    const agora = new Date();
    const visitante = lerTokenDeVisitante(token, agora);
    if (!visitante.ok) {
      // Sem segredo no servidor nenhum token pode ser conferido: defeito de configuração, e não
      // credencial errada. Por isso 500 e registro, e não 401.
      if (visitante.motivo === "segredo_ausente") {
        logger.error("webchat: INTERNAL_SECRET ausente; token de visitante não pode ser conferido", {
          rota: "historico",
          motivo: visitante.motivo,
        });
        return fail("internal_error", "Internal error.", 500, { headers: SEM_CACHE });
      }
      return fail("unauthenticated", "Invalid token.", 401, { headers: SEM_CACHE });
    }

    // O limite vem antes de qualquer consulta ao banco.
    const teto = await checkRateLimit(
      `webchat:historico:visitante:${visitante.visitanteId}`,
      LIMITE_POR_VISITANTE,
      JANELA_SEGUNDOS,
    );
    if (!teto.allowed) {
      return fail("rate_limited", "Too many requests.", 429, {
        headers: { ...SEM_CACHE, "Retry-After": String(JANELA_SEGUNDOS) },
      });
    }

    const admin = createAdminClient();
    const conexao = await conexaoPeloId(admin, visitante.channelSessionId);
    // Conexão arquivada, organização suspensa, módulo desligado ou chat pausado: o mesmo 404.
    if (!conexao) return fail("not_found", "Not found.", 404, { headers: SEM_CACHE });

    const mensagens = await lerHistoricoDoVisitante(admin, {
      organizationId: conexao.organizationId,
      channelSessionId: conexao.id,
      visitanteId: visitante.visitanteId,
      agora,
    });
    return ok({ mensagens }, { headers: SEM_CACHE });
  } catch (erro) {
    // Sem o token e sem texto de mensagem no log.
    logger.error("webchat: erro na rota pública de histórico", { rota: "historico", ...descreverErro(erro) });
    return fail("internal_error", "Internal error.", 500, { headers: SEM_CACHE });
  }
}
