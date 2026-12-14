/**
 * GET /api/v1/webchat/bolha/<chave> — a aparência da bolha do chat no site.
 *
 * Pública: quem chama é `public/webchat.js`, rodando no SITE DO CLIENTE, sem sessão e sem
 * cookie. A chave pública (`wck_`) está na URL e não é segredo (está no código colado no site,
 * como em `/chat/<chave>`). Ela só identifica a conexão; a organização sai da LINHA da conexão.
 *
 * Devolve SÓ aparência: da bolha (frase, imagem, cor e cor do texto) e `janela_com_tema`, um
 * sim ou não que diz se a janela desta conexão tem tema (é o que deixa o quadro abrir já no
 * tamanho do tema, antes de a janela carregar). Tudo montado por `aparenciaDaBolha`, em lista
 * fechada: nenhum valor do tema da janela, e nada mais da configuração, sai por aqui.
 *
 * ─── Por que esta rota responde a outra origem ─────────────────────────────
 *
 * O pedido vem da página do cliente, que é outra origem: sem `Access-Control-Allow-Origin` o
 * navegador não entrega a resposta ao script. É `*`, e não a lista de domínios da conexão, por
 * três razões: (1) o que sai é o mesmo que qualquer um vê olhando a bolha no site; (2) o pedido
 * vai sem credencial (`credentials: "omit"`), e `*` nunca vale junto com credencial; (3) a
 * resposta fica igual para todo mundo e pode ir para o cache do navegador. A rota não muda nada
 * e não lê cookie: não há o que um site de fora consiga fazer com ela além de ler uma cor.
 *
 * Chave inexistente, conexão arquivada, organização suspensa, módulo desligado e chat pausado
 * saem com o MESMO 404, como nas outras rotas públicas do chat. Sem tema de bolha, responde 200
 * com tudo `null`, e a bolha fica como sempre foi.
 *
 * ─── Ordem: limite, forma da chave, cache, banco ───────────────────────────
 *
 * O limite por IP vem antes de tudo, inclusive do cache: pedido respondido de memória também
 * conta. Depois o cache em memória (`bolha-cache.ts`, um minuto por chave, inclusive do "não
 * existe"), e só então o banco. A bolha pede esta rota a cada página do site do cliente; sem o
 * cache, um site movimentado viraria três consultas por página.
 */
import { fail, ok } from "@/lib/api/wrappers";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { aparenciaDaBolha, type AparenciaDaBolha } from "@/lib/channels/webchat/bolha";
import { guardarNoCacheDaBolha, lerDoCacheDaBolha } from "@/lib/channels/webchat/bolha-cache";
import { conexaoPelaChave } from "@/lib/channels/webchat/conexao-pela-chave";
import { descreverErro } from "@/lib/channels/webchat/entrada-publica";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const CHAVE = /^wck_[A-Za-z0-9_-]{1,64}$/;

/** Por IP: 60 leituras por minuto. A bolha pede uma por página, e o navegador guarda a resposta. */
const LIMITE_POR_IP = 60;
const JANELA_SEGUNDOS = 60;
/** Um minuto de cache no navegador: quem troca o tema vê a bolha nova sem esperar muito. */
const CACHE_SEGUNDOS = 60;

const DE_QUALQUER_ORIGEM = { "Access-Control-Allow-Origin": "*" };
const SEM_CACHE = { ...DE_QUALQUER_ORIGEM, "Cache-Control": "no-store" };

function naoEncontrado() {
  return fail("not_found", "Not found.", 404, { headers: SEM_CACHE });
}

/** A resposta para uma aparência já decidida: `null` é o 404 de sempre. */
function responder(aparencia: AparenciaDaBolha | null) {
  if (aparencia === null) return naoEncontrado();
  return ok(aparencia, {
    headers: {
      ...DE_QUALQUER_ORIGEM,
      "Cache-Control": `public, max-age=${CACHE_SEGUNDOS}`,
    },
  });
}

export async function GET(req: Request, { params }: { params: Promise<{ chave: string }> }) {
  try {
    // O balde por IP vem ANTES de qualquer consulta ao banco.
    const ip = ipDoCliente(req.headers) ?? "sem-ip";
    const teto = await checkRateLimit(`webchat:bolha:ip:${ip}`, LIMITE_POR_IP, JANELA_SEGUNDOS);
    if (!teto.allowed) {
      return fail("rate_limited", "Too many requests.", 429, {
        headers: { ...SEM_CACHE, "Retry-After": String(JANELA_SEGUNDOS) },
      });
    }

    const { chave } = await params;
    if (!CHAVE.test(chave)) return naoEncontrado();

    const agoraMs = Date.now();
    const guardada = lerDoCacheDaBolha(chave, agoraMs);
    if (guardada.achou) return responder(guardada.aparencia);

    const conexao = await conexaoPelaChave(createAdminClient(), chave);
    // Os cinco casos (chave, arquivada, suspensa, módulo, pausado) saem como o mesmo 404, e vão
    // para o cache como o mesmo `null`. Se a consulta lançar, nada é guardado.
    const aparencia = conexao ? aparenciaDaBolha(conexao.config, conexao.tema) : null;
    guardarNoCacheDaBolha(chave, aparencia, agoraMs);
    return responder(aparencia);
  } catch (erro) {
    // Sem a chave no log: ela identifica a conexão do cliente.
    logger.error("webchat: erro na rota pública da bolha", { rota: "bolha", ...descreverErro(erro) });
    return fail("internal_error", "Internal error.", 500, { headers: SEM_CACHE });
  }
}
