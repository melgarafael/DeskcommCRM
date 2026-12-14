/**
 * A navegação de DOCUMENTO cujo initiator NÃO é o nosso site — a única em que o
 * cookie de sessão `SameSite=Strict` some.
 *
 * Fonte única da regra: o `proxy.ts` usa para as TELAS (issue #1646) e a rota de
 * mídia da mensagem usa para o GET de topo em `/api/*` (#5466) — o cartão de
 * documento do Inbox abre a mídia numa aba nova, e no app instalado no Android
 * essa aba é um Custom Tab "de fora".
 *
 * Sem `Sec-Fetch-*` (navegador antigo) não há como distinguir: devolve `false` e
 * quem chamou segue o caminho de sempre (401/redirect), que é o conservador.
 * `fetch`/`cors` também não entram: só navegação de topo (`mode: navigate`),
 * porque é só nela que o navegador retém o cookie e é só ela que o usuário vê.
 */
export function navegacaoDeFora(request: {
  method: string;
  headers: { get(nome: string): string | null };
}): boolean {
  if (request.method !== "GET") return false;
  if (request.headers.get("sec-fetch-mode") !== "navigate") return false;
  const site = request.headers.get("sec-fetch-site");
  return site === "none" || site === "cross-site";
}
