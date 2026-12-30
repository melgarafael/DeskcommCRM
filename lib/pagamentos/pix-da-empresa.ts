/**
 * O PIX COM A CHAVE DA EMPRESA (ADR-0009, Entrega 3): o código copia e cola montado
 * aqui, sem meio de pagamento e sem taxa. Ninguém avisa que pagou: quem confere o
 * extrato e marca como paga é uma pessoa.
 *
 * Só chave aleatória e CNPJ. Telefone, e-mail e CPF são dado pessoal de alguém e
 * apareceriam para todo cliente cobrado.
 */
import { z } from "zod";

import { isValidCnpj } from "@/lib/cobranca/documento";
import { crc16 } from "@/lib/messaging/codigo-pix";

const ALEATORIA = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A chave como o banco a guarda, ou `null`. */
export function chaveDaEmpresa(bruto: string): string | null {
  const s = bruto.trim();
  if (ALEATORIA.test(s.toLowerCase())) return s.toLowerCase();
  return isValidCnpj(s) ? s.replace(/[.\-/\s]/g, "").toUpperCase() : null;
}

/** O padrão do Pix só garante letra sem acento, número e espaço. */
const semAcento = (s: string, maximo: number) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9 ]/g, " ").replace(/\s+/g, " ").trim().toUpperCase().slice(0, maximo).trim();

export const pixDaEmpresaSchema = z.strictObject({
  chave: z.string().max(80).transform((s, ctx) => chaveDaEmpresa(s) ?? (ctx.addIssue({ code: "custom", message: "chave" }), z.NEVER)),
  /** Quem recebe, como o banco mostra. */
  nome: z.string().trim().max(100).refine((s) => semAcento(s, 25) !== "", "nome"),
  cidade: z.string().trim().max(60).refine((s) => semAcento(s, 15) !== "", "cidade"),
});
export type PixDaEmpresa = z.infer<typeof pixDaEmpresaSchema>;

const campo = (id: string, valor: string) => `${id}${String(valor.length).padStart(2, "0")}${valor}`;

/** BR Code estático do Banco Central, com valor e referência. */
export function montarCodigoPix(pix: PixDaEmpresa, valorCents: number, referencia: string): string {
  const corpo =
    campo("00", "01") +
    campo("26", campo("00", "br.gov.bcb.pix") + campo("01", pix.chave)) +
    campo("52", "0000") +
    campo("53", "986") +
    campo("54", `${Math.floor(valorCents / 100)}.${String(valorCents % 100).padStart(2, "0")}`) +
    campo("58", "BR") +
    campo("59", semAcento(pix.nome, 25)) +
    campo("60", semAcento(pix.cidade, 15)) +
    campo("62", campo("05", referencia)) +
    "6304";
  return corpo + crc16(corpo);
}
