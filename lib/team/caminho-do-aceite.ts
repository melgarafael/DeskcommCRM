/**
 * O caminho do link de aceite de convite — uma fonte só, para quem MONTA o link
 * (`linkDeAceite`) e para quem precisa RECONHECÊ-LO num texto (a ingestão do
 * WhatsApp, que não pode arrastar `lib/env` e a assinatura do token só para isso).
 */
export const CAMINHO_DO_ACEITE = "/team/accept-invite/";

/** O texto leva um link de aceite de convite de equipe? Pura. */
export function levaLinkDeConvite(texto: string | null | undefined): boolean {
  return typeof texto === "string" && texto.includes(CAMINHO_DO_ACEITE);
}
