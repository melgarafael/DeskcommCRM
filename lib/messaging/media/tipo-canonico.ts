/**
 * O tipo de um arquivo em forma canônica — o ponto único.
 *
 * `tipo/subtipo` do RFC 6838, em minúsculas. O único parâmetro que fica é o
 * `codecs` de áudio e vídeo: a plataforma recusa nota de voz sem ele, e é por
 * ele que o aparelho decide se toca ou se pede a conversão. Os demais
 * parâmetros saem. Texto fora desse formato vale `application/octet-stream`.
 */
export const TIPO_GENERICO = "application/octet-stream";

const NOME = "[a-z0-9][a-z0-9!#$&^_.+-]{0,126}";
/** `; nome=valor`, com valor simples ou entre aspas; a vírgula não cabe em nenhum dos dois. */
const PARAMETRO = ';[ \\t]*(?:[\\w-]+=(?:[\\w.+-]+|"[^",\\\\\\x00-\\x1f\\x7f]*")[ \\t]*)?';
const FORMATO = new RegExp(`^[ \\t]*(${NOME}/${NOME})[ \\t]*((?:${PARAMETRO})*)$`, "i");
const CODEC = /;[ \t]*codecs=(?:"([\w.-]+)"|([\w.-]+))[ \t]*(?:;|$)/i;

/** O tipo canônico, ou `null` quando o texto não descreve um tipo de arquivo. */
export function lerTipoDeArquivo(mime: string | null | undefined): string | null {
  const partes = FORMATO.exec(mime ?? "");
  if (!partes) return null;
  const tipo = partes[1]!.toLowerCase();
  const codec = /^(audio|video)\//.test(tipo) ? CODEC.exec(partes[2]!) : null;
  return codec ? `${tipo}; codecs=${codec[1] ?? codec[2]}` : tipo;
}

export function tipoCanonico(mime: string | null | undefined): string {
  return lerTipoDeArquivo(mime) ?? TIPO_GENERICO;
}
