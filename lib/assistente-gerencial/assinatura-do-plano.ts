import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import { dadosDoPlano, type DadosDoPlano, type Plano } from "./plano";

function digest(valor: unknown) {
  const raiz = Buffer.from(env.AI_CRED_AES_KEY ?? "", "base64");
  if (raiz.length !== 32) throw Error("Assinatura indisponível");
  const chave = createHmac("sha256", raiz).update("assistente/plano/1").digest();
  return createHmac("sha256", chave).update(JSON.stringify(valor)).digest();
}
export function assinarPlano(entrada: DadosDoPlano): Plano {
  // Zod também fixa ordem e campos dos objetos antes de assinar.
  const dados = dadosDoPlano.parse(entrada);
  return { dados, assinatura: digest(dados).toString("hex") };
}
export function planoValido(plano: Plano, org: string, usuario: string) {
  const { dados, assinatura } = plano;
  const esperada = assinarPlano(dados).assinatura;
  return (
    dados.org === org &&
    dados.usuario === usuario &&
    Date.parse(dados.vence) > Date.now() &&
    dados.conferidos.length < dados.passos.length &&
    assinatura.length === esperada.length &&
    timingSafeEqual(Buffer.from(assinatura), Buffer.from(esperada))
  );
}
// A chave da operação nativa permanece a mesma inclusive se duas abas prepararem
// o mesmo pedido. O hash do corpo da rota nativa recusa dados divergentes.
export function chaveDoPasso(org: string, tipo: string, alvo: unknown) {
  const bytes = digest(["passo", org, tipo, alvo]).subarray(0, 16);
  bytes[6] = 0x40 | (bytes[6]! & 15);
  bytes[8] = 0x80 | (bytes[8]! & 63);
  const h = bytes.toString("hex");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
}
