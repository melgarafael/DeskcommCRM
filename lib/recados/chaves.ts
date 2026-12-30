/**
 * As chaves públicas que autenticam o arquivo de recados (desenho: C2).
 *
 * Cada chave tem um papel. A de USO assina o dia a dia; a de RESERVA fica fora do
 * computador de assinatura e é a única que revoga. O `id` dá nome à marca de
 * piso que a chave deixa no verificador (`RECADOS_VERIFICADOR`) e à revogação
 * dela; é curto e em maiúsculas para caber nos dois.
 */
import { createPublicKey, verify } from "node:crypto";

import { env } from "@/lib/env";

export type PapelDaChave = "uso" | "reserva";

export interface ChaveDeRecados {
  readonly id: string;
  readonly papel: PapelDaChave;
  /** SPKI DER em base64. */
  readonly spki: string;
}

/**
 * As chaves do mantenedor, geradas na cerimônia de 2026-12-29. Trocar uma linha
 * daqui troca quem pode falar com toda instalação: a impressão digital de cada
 * uma está presa em `quem-ve.test.ts`, e uma chave nova sempre ganha `id` novo
 * (R2, R3...), nunca reaproveita um.
 *
 * Lista vazia desliga o canal inteiro (`canalAtivo`): sem faixa, sem ícone, sem
 * pedido de rede. É o que um fork faz para não ter canal nenhum.
 */
export const CHAVES_EMBUTIDAS: readonly ChaveDeRecados[] = [
  { id: "R1", papel: "uso", spki: "MCowBQYDK2VwAyEAXygwxrM+qNZ50sdsaamEO9QnZwzYKwcZovru4Kk7HhQ=" },
  { id: "R0", papel: "reserva", spki: "MCowBQYDK2VwAyEAoZclNTTu4WknoAkwB7jhwvcp1B9rVCr707a+TjsWjdg=" },
];

/** O id que a chave do `.env` recebe — uma só, de uso. */
const ID_DA_CHAVE_DO_AMBIENTE = "LOCAL";

/**
 * As chaves que valem nesta instalação. A do `.env` SUBSTITUI as embutidas, não
 * soma: o canal de um fork (ou o do e2e) nunca se mistura com o oficial.
 */
export function chavesEmVigor(): readonly ChaveDeRecados[] {
  const doAmbiente = env.RECADOS_CHAVE_PUBLICA.trim();
  if (doAmbiente.length > 0) return [{ id: ID_DA_CHAVE_DO_AMBIENTE, papel: "uso", spki: doAmbiente }];
  return CHAVES_EMBUTIDAS;
}

export function canalAtivo(): boolean {
  return chavesEmVigor().length > 0;
}

/** Prefixo de domínio de uso: uma assinatura de recados não serve para outra coisa. */
const DOMINIO = "recados-v1\n";

/**
 * A assinatura confere com a chave? Assina-se a STRING `conteudo`, não o JSON
 * interpretado: o que foi verificado é exatamente o que será lido, sem
 * canonicalização no meio. Chave malformada ou que não é Ed25519 → `false`.
 */
export function assinaturaConfere(chave: ChaveDeRecados, conteudo: string, assinatura: Buffer): boolean {
  try {
    const publica = createPublicKey({ key: Buffer.from(chave.spki, "base64"), format: "der", type: "spki" });
    if (publica.asymmetricKeyType !== "ed25519") return false;
    return verify(null, Buffer.from(DOMINIO + conteudo, "utf8"), publica, assinatura);
  } catch {
    // Chave embutida ilegível é defeito de código; o efeito seguro é "não confere".
    return false;
  }
}
