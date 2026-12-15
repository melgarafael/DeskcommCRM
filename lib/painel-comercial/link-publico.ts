/**
 * O LINK PÚBLICO DO PAINEL COMERCIAL — o painel numa TV, sem login.
 *
 * Mora em `organizations.settings.painel_comercial.link_publico`, ao lado da
 * configuração do painel: `{ hash, criado_em, criado_por }`. Só o HASH da
 * chave é guardado (SHA-256, hex); a chave em texto existe uma vez, na resposta
 * de quem gerou. Gerar de novo troca o hash (a chave anterior para de valer na
 * hora); revogar apaga a entrada.
 *
 * A chave é `pnl_` + 32 bytes aleatórios em base64url (43 caracteres). O
 * prefixo só ajuda a reconhecer a chave num log ou num varredor de segredo.
 *
 * Puro: sem banco. A leitura do settings nunca lança — entrada malformada vale
 * como "sem link" (falha fechada: o link não abre).
 */
import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import { CHAVE_DO_PAINEL } from "./config";

/** A chave dentro de `settings.painel_comercial`. */
export const CHAVE_DO_LINK = "link_publico";

export const PREFIXO_DA_CHAVE = "pnl_";

/** `pnl_` + 32 bytes em base64url sem preenchimento. A mesma forma está em `lib/auth/public-paths.ts`. */
export const FORMATO_DA_CHAVE = /^pnl_[A-Za-z0-9_-]{43}$/;

/** O caminho da página pública (fora de `/app`). */
export const caminhoDoPainelPublico = (chave: string) => `/painel/${chave}`;

export function gerarChaveDoLink(): string {
  return `${PREFIXO_DA_CHAVE}${randomBytes(32).toString("base64url")}`;
}

export function hashDaChave(chave: string): string {
  return createHash("sha256").update(chave, "utf8").digest("hex");
}

export const linkPublicoSchema = z.object({
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  criado_em: z.iso.datetime({ offset: true }),
  /** Usuário que gerou (id). Só para a tela e a auditoria; nunca vai à página pública. */
  criado_por: z.string().nullable(),
});
export type LinkPublico = z.infer<typeof linkPublicoSchema>;

function objeto(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** `organizations.settings` → o link público gravado, ou `null`. Nunca lança. */
export function linkPublicoDoSettings(settings: unknown): LinkPublico | null {
  const bruto = objeto(objeto(settings)?.[CHAVE_DO_PAINEL])?.[CHAVE_DO_LINK];
  const lido = linkPublicoSchema.safeParse(bruto);
  return lido.success ? lido.data : null;
}

/** Um link novo para gravar: a chave (para mostrar uma vez) e o que fica no banco. */
export function novoLinkPublico(criadoPor: string | null, agora: Date): { chave: string; link: LinkPublico } {
  const chave = gerarChaveDoLink();
  return { chave, link: { hash: hashDaChave(chave), criado_em: agora.toISOString(), criado_por: criadoPor } };
}
