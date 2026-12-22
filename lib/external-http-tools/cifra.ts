/**
 * Cifra do segredo da ferramenta externa HTTP — as mesmas três colunas de
 * `external_db_connections` (AES-256-GCM, `AI_CRED_AES_KEY`).
 *
 * O plaintext só existe no escopo da chamada. `abrirSegredo` devolve `null`
 * quando a coluna falta ou a cifra não abre (chave de instalação trocada), e a
 * execução trata segredo ausente como falha fechada — nunca sai chamada sem a
 * credencial que o cadastro exige.
 */
import { bufToBytea, byteaToBuffer, decryptKey, encryptKey } from "@/lib/crypto/aes_gcm";

export interface SegredoHttpCifrado {
  secret_encrypted: string;
  secret_iv: string;
  secret_tag: string;
  secret_last4: string;
}

export function cifrarSegredoHttp(segredo: string): SegredoHttpCifrado {
  const cifrada = encryptKey(segredo);
  return {
    secret_encrypted: bufToBytea(cifrada.ciphertext),
    secret_iv: bufToBytea(cifrada.iv),
    secret_tag: bufToBytea(cifrada.tag),
    secret_last4: cifrada.last4,
  };
}

export function abrirSegredoHttp(linha: Record<string, unknown> | null | undefined): string | null {
  if (!linha) return null;
  const ciphertext = linha.secret_encrypted;
  const iv = linha.secret_iv;
  const tag = linha.secret_tag;
  if (ciphertext == null || iv == null || tag == null) return null;
  try {
    return decryptKey({
      ciphertext: byteaToBuffer(ciphertext),
      iv: byteaToBuffer(iv),
      tag: byteaToBuffer(tag),
    });
  } catch {
    return null;
  }
}

/** O que substitui as colunas quando o cadastro não tem segredo (`auth_type = 'none'`). */
export const SEGREDO_HTTP_AUSENTE = {
  secret_encrypted: null,
  secret_iv: null,
  secret_tag: null,
  secret_last4: null,
} as const;
