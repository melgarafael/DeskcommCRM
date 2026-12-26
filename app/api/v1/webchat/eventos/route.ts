/**
 * GET /api/v1/webchat/eventos — o visitante recebe as respostas da conversa por stream
 * (spec 36, F1, Task 9).
 *
 * Pública, com o token de visitante no cabeçalho `Authorization: Bearer` (nunca na URL). A
 * conexão, a organização e a conversa saem do TOKEN e da linha da conexão no banco. O pedido
 * não traz parâmetro nenhum que escolha dado: a entrega é pelo estado da mensagem.
 *
 * A entrega é PUSH: o stream assina o canal do visitante (Supabase Realtime) e emite o que chega
 * por ele. Quando o canal não conecta, cai no fallback de leitura a cada 2 s. Em qualquer modo o
 * stream fecha em 60 s e a janela reabre — o que ainda estiver `sent` sai na recuperação.
 */
import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { conexaoPeloId, tokenDoBearer } from "@/lib/channels/webchat/conexao-pela-chave";
import { descreverErro } from "@/lib/channels/webchat/entrada-publica";
import { abrirFluxoDeEventos } from "@/lib/channels/webchat/eventos";
import { lerTokenDeVisitante } from "@/lib/channels/webchat/token";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Por visitante: 30 aberturas por minuto. Cada página do site abre um stream e cada aba aberta
 * reabre o seu por minuto; com um teto baixo, quem navega conversando ficava sem resposta.
 */
const LIMITE_DE_ABERTURAS = 30;
const JANELA_SEGUNDOS = 60;

function recusaPorLimite() {
  return fail("rate_limited", "Too many requests.", 429, {
    headers: { "Retry-After": String(JANELA_SEGUNDOS) },
  });
}

export async function GET(req: Request) {
  try {
    const token = tokenDoBearer(req.headers);
    if (!token) return fail("unauthenticated", "Missing token.", 401);

    const visitante = lerTokenDeVisitante(token, new Date());
    if (!visitante.ok) {
      // Sem segredo no servidor nenhum token pode ser conferido: defeito de configuração, e não
      // credencial errada. Por isso 500 e registro, e não 401.
      if (visitante.motivo === "segredo_ausente") {
        logger.error("webchat: INTERNAL_SECRET ausente; token de visitante não pode ser conferido", {
          rota: "eventos",
          motivo: visitante.motivo,
        });
        return fail("internal_error", "Internal error.", 500);
      }
      return fail("unauthenticated", "Invalid token.", 401);
    }

    const teto = await checkRateLimit(
      `webchat:eventos:visitante:${visitante.visitanteId}`,
      LIMITE_DE_ABERTURAS,
      JANELA_SEGUNDOS,
    );
    if (!teto.allowed) return recusaPorLimite();

    const admin = createAdminClient();
    const conexao = await conexaoPeloId(admin, visitante.channelSessionId);
    // Conexão arquivada, organização suspensa ou módulo desligado: o mesmo 404 da chave.
    if (!conexao) return fail("not_found", "Not found.", 404);

    const corpo = abrirFluxoDeEventos({
      admin,
      organizationId: conexao.organizationId,
      channelSessionId: conexao.id,
      visitanteId: visitante.visitanteId,
      sinal: req.signal,
    });

    return comIdDaRequisicao(
      new Response(corpo, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          // Proxy reverso (nginx e afins) não pode segurar o stream em buffer.
          "X-Accel-Buffering": "no",
        },
      }),
      req,
    );
  } catch (erro) {
    logger.error("webchat: erro na rota pública de eventos", {
      rota: "eventos",
      ...descreverErro(erro),
    });
    return fail("internal_error", "Internal error.", 500);
  }
}
