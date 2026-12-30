/**
 * A senha com que a ABA do CRM fala com o NOSSO Asterisk. Não é a senha do ramal: aquela
 * fica cifrada no servidor e nunca sai dele.
 *
 * Derivada, e não guardada: o app (que a entrega) e o voice-agent (que a cadastra no
 * Asterisk) chegam ao mesmo valor pelo `INTERNAL_SECRET`, sem mais um segredo no banco.
 * Muda quando a credencial do ramal muda, e para de valer quando o ramal é desligado,
 * porque o voice-agent apaga o endpoint.
 */
import { createHmac } from "node:crypto";

export function senhaDoNavegador(segredo: string, ramalId: string, credencialEm: string): string {
  if (!segredo) throw new Error("INTERNAL_SECRET ausente");
  const versao = Date.parse(credencialEm);
  if (Number.isNaN(versao)) throw new Error("credencial_em inválido");
  return createHmac("sha256", segredo).update(`ramal-web:${ramalId}:${versao}`).digest("hex").slice(0, 48);
}
