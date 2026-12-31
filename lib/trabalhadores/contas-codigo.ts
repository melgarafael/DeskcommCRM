import { createHmac } from "node:crypto";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { timingSafeStringEqual } from "@/lib/auth/cron-auth";
import { env } from "@/lib/env";

import type { Programa } from "./contratos";
import { ErroDeTrabalhador } from "./modulo";

/** A mesma conta de `codigo_de_ligar` em `docker/trabalhadores/porteiro.py`: um teste compara as duas. */
const LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32, sem I, O, 0 e 1
const TAMANHO = 10;
const JANELA_SEGUNDOS = 30 * 60;
const TENTATIVAS_POR_PESSOA = 10;
const TENTATIVAS_POR_EMPRESA = 40;

const janelaDe = (agora: Date) => Math.floor(agora.getTime() / 1000 / JANELA_SEGUNDOS);

export function codigoDeLigar(segredo: string, programa: Programa, janela: number, sessao: string): string {
  const resumo = createHmac("sha256", segredo).update(`ligar-conta|${programa}|${janela}|${sessao}`).digest();
  return [...resumo.subarray(0, TAMANHO)].map((b) => LETRAS[b % LETRAS.length]).join("");
}

/** Só quem fez o login no servidor viu o código, e ele é daquela entrada. Vale o da meia hora atual e o da anterior. */
export async function conferirCodigo(
  orgId: string,
  pessoa: string,
  programa: Programa,
  codigo: string | undefined,
  sessao: string | null,
  agora = new Date(),
): Promise<void> {
  const cabe = async (quem: string, limite: number) =>
    (await checkRateLimit(`trabalhadores_codigo:${quem}`, limite, JANELA_SEGUNDOS)).allowed;
  // A pessoa primeiro: quem já passou do limite dela não gasta o da empresa.
  if (!(await cabe(`${orgId}:${pessoa}`, TENTATIVAS_POR_PESSOA)) || !(await cabe(orgId, TENTATIVAS_POR_EMPRESA))) {
    throw new ErroDeTrabalhador("tentativas_demais");
  }
  const limpo = (codigo ?? "").replace(/[\s-]/g, "").toUpperCase();
  const segredo = env.TRABALHADORES_SECRET;
  const janela = janelaDe(agora);
  const confere = [janela, janela - 1].map((j) => timingSafeStringEqual(limpo, codigoDeLigar(segredo, programa, j, sessao ?? "")));
  if (segredo.length < 32 || !sessao || !confere.includes(true)) throw new ErroDeTrabalhador("codigo_invalido");
}
