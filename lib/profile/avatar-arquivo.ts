/**
 * O que ENTRA como foto de perfil — decidido pelos BYTES, nunca pelo
 * `file.type` que o cliente escolhe.
 *
 * `lib/branding/logo-arquivo.ts` já reconhece PNG e JPEG e já bane SVG; este
 * módulo acrescenta WebP (o formato que câmera de celular e app de mensagem
 * entregam hoje) e reexporta o farejador de SVG, para que rota e teste leiam a
 * MESMA régua. O `file.type` entra só no `details` do erro: é o campo que o
 * atacante controla, e guardá-lo é o que permite ver a mentira no log depois.
 *
 * ─── Por que WebP entra aqui e não em `logo-arquivo.ts` ─────────────────────
 *
 * Aquele arquivo alimenta o LOGO da instalação, que vai para o `<img>` da tela
 * de login em toda página; ali o teto é 512 KB e o conjunto aceito foi decidido
 * com essa conta. Avatar de perfil tem teto próprio (2 MB) e outra conta — o
 * farejador base continua sendo um só, o que muda é o conjunto aceito.
 *
 * ─── SVG continua BANIDO ────────────────────────────────────────────────────
 *
 * SVG é XML com `<script>` executável. Hoje ele seria servido pela nossa rota
 * com `image/svg+xml` e aberto direto no endereço da imagem, no NOSSO origin —
 * o pior lugar possível para script de terceiro rodar. A recusa tem frase
 * própria porque mandar SVG é o erro natural de quem tem um arquivo vetorial.
 */

import { pareceSvg } from "@/lib/branding/logo-arquivo";

export { pareceSvg };

/** Os três tipos aceitos como foto de perfil. */
export type TipoDeAvatarDoPerfil = "image/png" | "image/jpeg" | "image/webp";

export const TIPOS_DE_AVATAR_DO_PERFIL: readonly TipoDeAvatarDoPerfil[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
];

/** `89 50 4E 47 0D 0A 1A 0A` — PNG (RFC 2083 §3.1). */
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** `FF D8 FF` — SOI + primeiro marcador de um JFIF/EXIF. */
const JPEG = [0xff, 0xd8, 0xff] as const;

function comecaCom(bytes: Uint8Array, assinatura: readonly number[], inicio = 0): boolean {
  if (bytes.length < inicio + assinatura.length) return false;
  return assinatura.every((b, i) => bytes[inicio + i] === b);
}

/** `52 49 46 46` ("RIFF") + 4 bytes de tamanho + `57 45 42 50` ("WEBP"). */
function ehWebp(bytes: Uint8Array): boolean {
  if (!comecaCom(bytes, [0x52, 0x49, 0x46, 0x46])) return false;
  return comecaCom(bytes, [0x57, 0x45, 0x42, 0x50], 8);
}

/**
 * O tipo REAL do arquivo, pela assinatura. `null` = nenhum dos três.
 *
 * Lista fechada: "não reconheci" e "reconheci algo que não aceito" levam ao
 * mesmo lugar, e distingui-los só daria ao atacante um oráculo de formato.
 */
export function farejarTipoDeAvatar(bytes: Uint8Array): TipoDeAvatarDoPerfil | null {
  if (comecaCom(bytes, PNG)) return "image/png";
  if (comecaCom(bytes, JPEG)) return "image/jpeg";
  if (ehWebp(bytes)) return "image/webp";
  return null;
}

/** A frase de recusa por tipo, uma só para rota e tela não divergirem. */
export const RECUSA_DE_FORMATO = "A foto precisa ser PNG, JPG ou WebP.";
export const RECUSA_DE_SVG =
  "SVG não é aceito como foto de perfil: ele pode executar código quando aberto direto do endereço da imagem. Exporte o mesmo arquivo em PNG ou JPG.";
