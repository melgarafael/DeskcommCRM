/**
 * As peças de NAVEGADOR das rotas públicas de captura de clique.
 *
 * As duas rotas (`/api/v1/anuncios/google/[org]` e `.../meta/[org]`) recebem
 * quem CLICOU no anúncio ou no botão da landing page, não o cliente do próprio
 * app: elas devolvem redirect ou HTML, nunca `ok`/`fail` de
 * `lib/api/wrappers.ts`. O que segue aqui é o que as duas fazem igual, e que
 * duplicado divergiria justamente no caminho de erro — o menos exercitado, e o
 * que custa o lead inteiro quando quebra.
 */
import { NextResponse, type NextRequest } from "next/server";

import { ipDoCliente } from "@/lib/http/ip-do-cliente";

/** Mesma lição de `lib/auth/rate-limit.ts`: sem IP identificável, não conta —
 * um balde global aqui trancaria a landing page da instalação inteira. */
export function clientIp(req: NextRequest): string | null {
  return ipDoCliente(req.headers);
}

/**
 * O texto pré-preenchido quando NÃO há ref para embutir (hit sem o que
 * capturar, ou falha ao gravar a linha do clique).
 *
 * Tira o MARCADOR inteiro, não só o `{token}`: trocar o placeholder por vazio
 * deixava `Olá! Vim pelo site. [ref:]` na mensagem que o lead manda — um
 * colchete órfão que não casa com padrão nenhum na ingestão e que quem recebe
 * lê como defeito do link. O `replace` do `{token}` continua depois, para o
 * template que escreve o placeholder fora de colchetes.
 */
export { textoSemRef } from "./texto-do-ref";

/** O aparelho de quem abriu o link, deduzido do User-Agent da requisição. */
export type AparelhoDoClique = "celular" | "computador";

const UA_DE_CELULAR = /Android|iPhone|iPad|iPod|Mobile|IEMobile|Opera Mini|Opera Mobi/i;
const UA_DE_COMPUTADOR = /Windows NT|Macintosh|X11|CrOS|Linux/i;

/**
 * Quem chega de computador precisa de um destino diferente: no desktop o
 * `wa.me` abre uma página intermediária antes do WhatsApp Web — mais um clique
 * no funil que o anúncio acabou de pagar.
 *
 * Só vai pelo caminho novo quem se declara navegador de computador. User-Agent
 * ausente ou desconhecido (robô, `curl`, pré-visualização de link) continua no
 * destino de sempre: trocar a rota fixa de quem não é navegador não paga nada e
 * ainda muda o que esses lados já consomem.
 */
export function aparelhoDoClique(req: NextRequest): AparelhoDoClique {
  const ua = req.headers.get("user-agent") ?? "";
  if (!ua || UA_DE_CELULAR.test(ua)) return "celular";
  return UA_DE_COMPUTADOR.test(ua) ? "computador" : "celular";
}

/**
 * `aparelho` tem padrão `celular` de propósito: quem chama sem saber de
 * requisição (o rastreio, que monta o link para outra pessoa clicar) mantém o
 * endereço que abre o aplicativo no aparelho de quem recebe.
 */
export function whatsAppUrl(
  whatsappE164: string,
  mensagem: string,
  aparelho: AparelhoDoClique = "celular",
): string {
  const digitos = whatsappE164.replace(/\D/g, "");
  const texto = encodeURIComponent(mensagem);
  if (aparelho === "computador") {
    return `https://web.whatsapp.com/send?phone=${digitos}&text=${texto}`;
  }
  return `https://wa.me/${digitos}?text=${texto}`;
}

/**
 * A página de saída para todo caminho que não é o feliz. Sem CSS de marca —
 * é intencionalmente neutra, porque o dono da organização é quem decide como
 * a própria landing se parece, e esta rota não é essa tela.
 */
export function paginaDeSaida(destino: string | null): NextResponse {
  if (destino) {
    return NextResponse.redirect(destino, { status: 302 });
  }
  return new NextResponse(
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link indisponível</title></head><body style="font-family:system-ui,sans-serif;padding:2rem;text-align:center;color:#333"><p>Este link não está disponível no momento.</p></body></html>`,
    { status: 404, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}
