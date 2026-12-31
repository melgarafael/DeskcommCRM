/**
 * Text chunker for the RAG indexing pipeline.
 *
 * Semantic-aware: splits by paragraphs first, then by sentence boundaries
 * for oversized chunks. Applies overlap between consecutive chunks to preserve
 * cross-boundary context for retrieval.
 */

import { createHash } from "node:crypto";

export interface ChunkOptions {
  /** Maximum characters per chunk before sub-splitting. Default: 1500 */
  maxChars?: number;
  /** Characters of overlap between consecutive chunks. Default: 200 */
  overlapChars?: number;
}

/**
 * Splits `text` into overlapping chunks suitable for embedding.
 *
 * Strategy:
 *   1. Split by double-newline (paragraph boundaries).
 *   2. If any paragraph exceeds `maxChars`, sub-split by `. ` (sentence boundaries).
 *   3. Add `overlapChars` of the previous chunk's tail to the next chunk's head.
 *   4. Trim and remove empty results.
 *
 * Antes do passo 1, as quebras de linha do Windows (CRLF) viram `\n`: com elas
 * `\n\n` nunca aparecia e um `.md` salvo no Bloco de Notas virava um parágrafo
 * só. E depois do passo 2, o segmento que ainda passa de `maxChars` (sem ponto
 * final: lista separada por `;`, por exemplo) é cortado nos espaços — sem isso
 * saía um trecho de dezenas de milhares de caracteres e o embedding recusava o
 * lote inteiro ("maximum input length is 8192 tokens").
 */
export function chunkText(text: string, opts?: ChunkOptions): string[] {
  const maxChars = opts?.maxChars ?? 1500;
  const overlapChars = opts?.overlapChars ?? 200;

  // Step 1: paragraph split
  const paragraphs = text
    .replace(/\r\n?/g, "\n")
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  // Step 2: sub-split oversized paragraphs
  const sentenceSegments: string[] = [];
  for (const para of paragraphs) {
    if (para.length <= maxChars) {
      sentenceSegments.push(para);
    } else {
      // Split by sentence boundaries (". " or ".\n")
      const sentences = para.split(/\.(?:\s|\n)/).filter((s) => s.trim().length > 0);
      let current = "";
      for (const sentence of sentences) {
        const candidate = current ? `${current}. ${sentence.trim()}` : sentence.trim();
        if (candidate.length > maxChars && current.length > 0) {
          sentenceSegments.push(current.trim());
          current = sentence.trim();
        } else {
          current = candidate;
        }
      }
      if (current.trim().length > 0) {
        sentenceSegments.push(current.trim());
      }
    }
  }
  // Segmento sem ponto final ainda pode passar do limite: corta nos espaços.
  const segments = sentenceSegments.flatMap((s) => cutAtLimit(s, maxChars));

  if (segments.length === 0) return [];
  if (segments.length === 1) {
    const only = segments[0];
    return only ? [only] : [];
  }

  // Step 3: apply overlap
  const chunks: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) continue;
    if (i === 0) {
      chunks.push(seg);
      continue;
    }
    const prev = chunks[chunks.length - 1] ?? "";
    const tail = prev.length > overlapChars ? prev.slice(-overlapChars) : prev;
    const chunk = `${tail}\n${seg}`.trim();
    chunks.push(chunk);
  }

  // Step 4: deduplicate and filter empties
  return chunks.filter((c) => c.length > 0);
}

/**
 * Último recurso do chunker: corta `text` em pedaços de até `maxChars` nos
 * espaços, preservando as quebras de linha de dentro de cada pedaço. Uma
 * palavra que sozinha passa do limite é cortada no meio — melhor um trecho
 * partido do que um lote de embedding recusado.
 */
function cutAtLimit(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const pieces: string[] = [];
  let current = "";
  const close = () => {
    const piece = current.trim();
    if (piece) pieces.push(piece);
    current = "";
  };
  // Cada token leva o espaço (ou a quebra de linha) que vem antes da palavra.
  for (const token of text.match(/\s*\S+/g) ?? []) {
    const word = token.trim();
    if (word.length > maxChars) {
      close();
      for (let i = 0; i < word.length; i += maxChars) pieces.push(word.slice(i, i + maxChars));
      continue;
    }
    if ((current + token).trim().length > maxChars) {
      close();
      current = word;
    } else {
      current += token;
    }
  }
  close();
  return pieces;
}

/**
 * Computes a SHA-256 hex digest of `content` for change detection / dedup.
 */
export function computeContentHash(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}
