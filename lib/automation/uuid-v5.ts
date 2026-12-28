import { createHash } from "node:crypto";

/**
 * uuid v5 (RFC 9562 §5.5): SHA-1 de namespace + nome, com os bits de versão e
 * de variante. Sem dependência nova — o projeto não tem `uuid` instalado, e o
 * algoritmo cabe aqui (o teste confere contra o vetor do próprio RFC).
 */
export function uuidV5(nome: string, namespace: string): string {
  const bytes = createHash("sha1")
    .update(Buffer.from(namespace.replace(/-/g, ""), "hex"))
    .update(nome, "utf8")
    .digest()
    .subarray(0, 16);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x50, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
