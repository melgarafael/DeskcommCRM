import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import { validarHtmlDoModelo } from "./validar-html";
import { MAXIMO_HTML_LAYOUT, MAXIMO_RECURSOS_LAYOUT, PADRAO_IMAGEM_LAYOUT } from "./recursos-identidade";

export const BUCKET_LAYOUTS = "proposta-layouts";
export const MAXIMO_RECURSOS = MAXIMO_RECURSOS_LAYOUT;
const REFERENCIA = new RegExp(`cid:(${PADRAO_IMAGEM_LAYOUT})`, "g");
const TIPOS: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };
const MIME_BASE64 = /data:(?:image\/(?:png|jpeg|gif|webp|svg\+xml)|font\/(?:woff2?|ttf|otf));base64,([a-z0-9+/=\s]+)/gi;

export class RecursoDoLayoutInvalido extends Error {}
function recusar(mensagem: string): never { throw new RecursoDoLayoutInvalido(mensagem); }

export function caminhoDoRecurso(orgId: string, nome: string): string {
  // O nome nunca pode escolher diretório nem organização.
  if (!new RegExp(`^${PADRAO_IMAGEM_LAYOUT}$`).test(nome)) recusar("Imagem do layout inválida.");
  return `${orgId}/${nome}`;
}

function extensaoDosBytes(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpg";
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii"))) return "gif";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "webp";
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(bytes.toString("utf8"))) {
    const validado = validarHtmlDoModelo(bytes.toString("utf8"));
    if (validado.ok) return "svg";
  }
  return null;
}

/** Só lê objetos da organização confiável; não aceita URL, caminho ou bucket do cliente. */
export async function incorporarRecursosDoHtml(db: SupabaseClient, orgId: string, html: string): Promise<string> {
  let bytes = [...html.matchAll(MIME_BASE64)].reduce((soma, m) => soma + Buffer.from(m[1]!, "base64").length, 0);
  const nomes = [...new Set([...html.matchAll(REFERENCIA)].map((m) => m[1]!))];
  if (nomes.length > 20) recusar("Use no máximo 20 imagens no layout.");
  if (bytes > MAXIMO_RECURSOS) recusar("As imagens e fontes do layout ultrapassam 5 MB.");
  const imagens = new Map<string, string>();
  for (const nome of nomes) {
    const { data, error } = await db.storage.from(BUCKET_LAYOUTS).download(caminhoDoRecurso(orgId, nome));
    if (error || !data) recusar("Não foi possível carregar uma imagem do layout. Envie as imagens novamente.");
    bytes += data.size;
    if (bytes > MAXIMO_RECURSOS) recusar("As imagens e fontes do layout ultrapassam 5 MB.");
    const buffer = Buffer.from(await data.arrayBuffer());
    const ext = extensaoDosBytes(buffer);
    if (!ext || !nome.endsWith(`.${ext}`)) recusar("Imagem do layout inválida.");
    imagens.set(nome, `data:${TIPOS[ext]};base64,${buffer.toString("base64")}`);
  }
  // Um recurso repetido pode expandir muito mais do que seu tamanho no storage.
  // Confere ANTES de montar a string que atravessa o socket limitado a 8 MB.
  let tamanho = Buffer.byteLength(html);
  for (const m of html.matchAll(REFERENCIA)) tamanho += Buffer.byteLength(imagens.get(m[1]!)!) - Buffer.byteLength(m[0]);
  if (tamanho > 8 * 1024 * 1024) recusar("O layout preenchido ultrapassa 8 MB. Reduza as imagens repetidas.");
  return html.replace(REFERENCIA, (_m, nome: string) => imagens.get(nome)!);
}

/** O HTML é validado antes do primeiro upload; falha parcial remove o lote. */
export async function guardarImagensDoLayout(db: SupabaseClient, orgId: string, html: string, arquivos: File[]): Promise<string> {
  if (Buffer.byteLength(html) > MAXIMO_HTML_LAYOUT) recusar("O HTML ultrapassa 2 MB.");
  if (arquivos.length < 1 || arquivos.length > 20) recusar("Envie de 1 a 20 imagens para o layout.");
  if (arquivos.reduce((n, f) => n + f.size, 0) > MAXIMO_RECURSOS) recusar("As imagens e fontes do layout ultrapassam 5 MB.");
  const preparados = new Map<string, { nome: string; bytes: Buffer; tipo: string }>();
  for (const arquivo of arquivos) {
    if (!arquivo.name || /[/\\]/.test(arquivo.name) || preparados.has(arquivo.name)) recusar("Envie imagens com nomes diferentes, sem pastas.");
    const bytes = Buffer.from(await arquivo.arrayBuffer());
    const ext = extensaoDosBytes(bytes);
    if (!ext) recusar("Envie imagens PNG, JPG, GIF, WebP ou SVG sem conteúdo externo.");
    preparados.set(arquivo.name, { nome: `${randomUUID()}.${ext}`, bytes, tipo: TIPOS[ext]! });
  }
  const usados = new Set<string>();
  const trocar = (valor: string) => {
    const imagem = preparados.get(valor.replace(/^\.\//, ""));
    if (!imagem) return valor;
    usados.add(imagem.nome);
    return `cid:${imagem.nome}`;
  };
  const css = (valor: string) => valor.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi,
    (_m, a: string | undefined, b: string | undefined, c: string | undefined) => `url("${trocar((a ?? b ?? c ?? "").trim())}")`);
  const documento = parse(html);
  const nos: Array<[DefaultTreeAdapterMap["node"], number]> = [[documento, 0]];
  while (nos.length) {
    const [no, profundidade] = nos.pop()!;
    if (profundidade > 128) recusar("O HTML ultrapassa o limite de aninhamento.");
    if ("attrs" in no) for (const atributo of no.attrs) {
      if (["src", "href", "poster", "background"].includes(atributo.name)) atributo.value = trocar(atributo.value);
      if (atributo.name === "style") atributo.value = css(atributo.value);
    }
    if (no.nodeName === "#text" && "parentNode" in no && no.parentNode?.nodeName === "style" && "value" in no) no.value = css(no.value);
    if ("childNodes" in no) for (const filho of no.childNodes) nos.push([filho, profundidade + 1]);
  }
  const normalizado = validarHtmlDoModelo(serialize(documento));
  if (!normalizado.ok) recusar(normalizado.motivo);
  if (!usados.size) recusar("O HTML não usa nenhuma das imagens enviadas. Confira os nomes dos arquivos.");
  const enviados: string[] = [];
  try {
    for (const imagem of preparados.values()) {
      if (!usados.has(imagem.nome)) continue;
      const caminho = caminhoDoRecurso(orgId, imagem.nome);
      const { error } = await db.storage.from(BUCKET_LAYOUTS).upload(caminho, imagem.bytes, { contentType: imagem.tipo, upsert: false });
      if (error) throw new Error("upload_failed");
      enviados.push(caminho);
    }
    await incorporarRecursosDoHtml(db, orgId, normalizado.html);
    return normalizado.html;
  } catch (erro) {
    if (enviados.length) await db.storage.from(BUCKET_LAYOUTS).remove(enviados);
    throw erro;
  }
}

/** Imagens base64 também vão para o storage; o modelo guarda referências curtas. */
export async function prepararHtmlDoModelo(db: SupabaseClient, orgId: string, html: string): Promise<string> {
  const validado = validarHtmlDoModelo(html);
  if (!validado.ok) recusar(validado.motivo);
  const imagens = new Map<string, File>();
  const compacto = validado.html.replace(/data:image\/(png|jpeg|gif|webp|svg\+xml);base64,([a-z0-9+/=\s]+)/gi,
    (original: string, tipo: string, base64: string) => {
      let arquivo = imagens.get(original);
      if (!arquivo) {
        const nome = `imagem-${imagens.size + 1}.${tipo === "jpeg" ? "jpg" : tipo === "svg+xml" ? "svg" : tipo}`;
        arquivo = new File([new Uint8Array(Buffer.from(base64, "base64"))], nome);
        imagens.set(original, arquivo);
      }
      return arquivo.name;
    });
  if (imagens.size) return guardarImagensDoLayout(db, orgId, compacto, [...imagens.values()]);
  await incorporarRecursosDoHtml(db, orgId, validado.html);
  return validado.html;
}
