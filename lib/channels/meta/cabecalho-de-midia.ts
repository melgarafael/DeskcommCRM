/**
 * O CABEÇALHO DE MÍDIA DE UM MODELO NO CANAL OFICIAL — link do nosso storage →
 * identificador da Meta, pelo Resumable Upload.
 *
 * ─── O defeito (medido em 17/12) ──────────────────────────────────────────────
 *
 * A rota de mídia devolve um link ASSINADO do nosso storage, e a tela (ou quem
 * integra pela API) o punha em `example.header_handle`. O canal de parceiro
 * aceita link; a Graph da Meta NÃO: `header_handle` pede o identificador que a
 * própria Meta devolve no Resumable Upload (`4::…` / `h:…`). Com o link, a
 * criação voltava `400 code 100 Invalid parameter` e o modelo com imagem nunca
 * nascia pela tela do canal oficial.
 *
 * ─── O conserto ──────────────────────────────────────────────────────────────
 *
 * Antes de criar/editar no canal oficial, cada cabeçalho IMAGE/DOCUMENT/VIDEO
 * cujo exemplo é um link do NOSSO bucket, no prefixo `{org}/templates/`, vira:
 *
 *   1. `GET  /app` com o token do canal → o app dono do token;
 *   2. `POST /{app_id}/uploads?file_name&file_length&file_type` → `upload:…`;
 *   3. `POST /{upload:…}` com `Authorization: OAuth`, `file_offset: 0` e os
 *      bytes → `{ h }`, que é o que vai em `header_handle`.
 *
 * O app vem do PRÓPRIO token (passo 1) porque o canal pode usar um app da
 * empresa e não o da instalação (migration 8001): subir pelo app errado devolve
 * um handle que a WABA não aceita. Se `/app` não responder, vale o app da
 * instalação (`platform_meta_app.app_id`, depois `META_APP_ID`).
 *
 * ─── O que NÃO muda ───────────────────────────────────────────────────────────
 *
 * - Modelo só de texto: nenhum componente de mídia, nenhuma chamada a mais.
 * - Handle que já é da Meta, ou link que não é do nosso bucket: passa como veio
 *   (a plataforma decide, como antes).
 * - O canal de parceiro não passa por aqui.
 *
 * ─── Isolamento ──────────────────────────────────────────────────────────────
 *
 * O arquivo é lido pelo CAMINHO, com o cliente admin, e só se o caminho começar
 * com `{org da sessão}/templates/`. O host do link não é buscado nunca (nada de
 * `fetch` em URL vinda do corpo): o link serve só para achar o caminho. Uma
 * organização não consegue subir à Meta o arquivo de outra colando o link dela.
 */
import { createAdminClient } from "@/lib/supabase/admin";

import { appIdDaInstalacao } from "./app";

const BUCKET = "whatsapp-media";
const FORMATOS_DE_MIDIA = new Set(["IMAGE", "DOCUMENT", "VIDEO"]);

/** Extensão do caminho → tipo que vai ao `file_type` do upload. */
const TIPO_POR_EXTENSAO: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  pdf: "application/pdf",
  mp4: "video/mp4",
};

/** Que formato de cabeçalho aceita cada tipo. */
const FORMATO_DO_TIPO: Record<string, string> = {
  "image/jpeg": "IMAGE",
  "image/png": "IMAGE",
  "application/pdf": "DOCUMENT",
  "video/mp4": "VIDEO",
};

/**
 * Recusa NOSSA, antes da plataforma — o operador precisa saber o que corrigir.
 * `motivo` é diagnóstico (vai em `details`), nunca contém token.
 */
export class ErroDoCabecalhoDeMidia extends Error {
  constructor(readonly motivo: string) {
    super(`meta_cabecalho_midia: ${motivo}`);
    this.name = "ErroDoCabecalhoDeMidia";
  }
}

/**
 * O caminho no NOSSO bucket a partir do link, ou `null` se o link não é dele.
 *
 * Aceita os três formatos do endpoint de objeto do storage (`sign`, `public`,
 * `authenticated`). Segmento `..` ou vazio derruba: o caminho precisa ser
 * literalmente o que a rota de mídia gravou.
 */
export function caminhoDoNossoStorage(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const m = /^\/storage\/v1\/object\/(?:sign|public|authenticated)\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (!m || m[1] !== BUCKET) return null;
  let caminho: string;
  try {
    caminho = decodeURIComponent(m[2]!);
  } catch {
    return null;
  }
  const partes = caminho.split("/");
  if (partes.some((p) => p === "" || p === "." || p === "..")) return null;
  return caminho;
}

/** O arquivo é desta organização e da pasta de modelos? */
export function caminhoDaOrganizacao(caminho: string, organizationId: string): boolean {
  return caminho.startsWith(`${organizationId}/templates/`);
}

function tipoDoCaminho(caminho: string): string | null {
  const ext = caminho.split(".").pop()?.toLowerCase() ?? "";
  return TIPO_POR_EXTENSAO[ext] ?? null;
}

export interface ContextoDoUpload {
  organizationId: string;
  /** Token do canal oficial — o mesmo que cria o modelo. */
  token: string;
  /** Base da Graph com a versão, sem barra final (`graphBaseUrl()`). */
  base: string;
}

/** Dependências trocáveis no teste. */
export interface PortasDoUpload {
  baixar: (caminho: string) => Promise<Uint8Array | null>;
  appIdConfigurado: () => Promise<string | null>;
}

const portasReais: PortasDoUpload = {
  async baixar(caminho) {
    const { data, error } = await createAdminClient().storage.from(BUCKET).download(caminho);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  },
  appIdConfigurado: appIdDaInstalacao,
};

async function jsonDe(res: Response): Promise<Record<string, unknown> | null> {
  return (await res.json().catch(() => null)) as Record<string, unknown> | null;
}

function textoDoErro(json: Record<string, unknown> | null): string {
  const e = json?.error as { message?: unknown; code?: unknown } | undefined;
  const msg = typeof e?.message === "string" ? e.message : "";
  const code = e?.code === undefined ? "" : ` (code ${String(e.code)})`;
  return `${msg}${code}`.trim();
}

/** O app dono do token; se a Graph não disser, o da instalação. */
async function appIdDoToken(ctx: ContextoDoUpload, portas: PortasDoUpload): Promise<string> {
  try {
    const res = await fetch(`${ctx.base}/app?fields=id`, {
      headers: { Authorization: `Bearer ${ctx.token}` },
    });
    const json = await jsonDe(res);
    const id = json?.id;
    if (res.ok && typeof id === "string" && /^\d+$/.test(id)) return id;
  } catch {
    // Rede falhou: tenta o app configurado abaixo.
  }
  const configurado = (await portas.appIdConfigurado())?.trim();
  if (configurado && /^\d+$/.test(configurado)) return configurado;
  throw new ErroDoCabecalhoDeMidia(
    "falta o App ID da Meta: o token do canal não informou o app (GET /app) e a instalação não tem app_id (platform_meta_app.app_id / META_APP_ID).",
  );
}

/** Os passos 2 e 3 do Resumable Upload. Devolve o handle (`h`). */
async function subirParaMeta(
  ctx: ContextoDoUpload,
  appId: string,
  nome: string,
  tipo: string,
  bytes: Uint8Array,
): Promise<string> {
  const qs = new URLSearchParams({
    file_name: nome,
    file_length: String(bytes.byteLength),
    file_type: tipo,
  });
  const abre = await fetch(`${ctx.base}/${encodeURIComponent(appId)}/uploads?${qs.toString()}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ctx.token}` },
  });
  const sessao = await jsonDe(abre);
  const uploadId = sessao?.id;
  if (!abre.ok || typeof uploadId !== "string" || !uploadId.startsWith("upload:")) {
    throw new ErroDoCabecalhoDeMidia(
      `a Meta não abriu a sessão de upload (${abre.status}) ${textoDoErro(sessao)}`.trim(),
    );
  }

  // O id da sessão vai CRU no caminho: `upload:<id>?sig=…` é a forma documentada,
  // e codificar o `:` ou o `?` quebra a assinatura da sessão.
  const envia = await fetch(`${ctx.base}/${uploadId}`, {
    method: "POST",
    headers: { Authorization: `OAuth ${ctx.token}`, file_offset: "0" },
    // Cópia com `ArrayBuffer` próprio: é o que `BodyInit` aceita no tipo.
    body: new Uint8Array(bytes),
  });
  const fim = await jsonDe(envia);
  const h = fim?.h;
  if (!envia.ok || typeof h !== "string" || h.length === 0) {
    throw new ErroDoCabecalhoDeMidia(
      `a Meta não devolveu o identificador do arquivo (${envia.status}) ${textoDoErro(fim)}`.trim(),
    );
  }
  return h;
}

type Bruto = Record<string, unknown>;

/**
 * Troca, nos `components`, cada exemplo de cabeçalho de mídia que aponta para o
 * NOSSO storage pelo handle da Meta. Devolve uma CÓPIA; a entrada não muda.
 *
 * Varre também os cards de carrossel. Sem nada a trocar, não chama a rede.
 */
export async function prepararCabecalhosDeMidia(
  components: Bruto[],
  ctx: ContextoDoUpload,
  portas: PortasDoUpload = portasReais,
): Promise<Bruto[]> {
  let appId: string | null = null;
  const cache = new Map<string, string>();

  async function handleDe(caminho: string, formato: string): Promise<string> {
    const pronto = cache.get(caminho);
    if (pronto) return pronto;
    if (!caminhoDaOrganizacao(caminho, ctx.organizationId)) {
      throw new ErroDoCabecalhoDeMidia("o arquivo do cabeçalho não pertence a esta organização.");
    }
    const tipo = tipoDoCaminho(caminho);
    if (!tipo) throw new ErroDoCabecalhoDeMidia("tipo de arquivo do cabeçalho não suportado.");
    if (FORMATO_DO_TIPO[tipo] !== formato) {
      throw new ErroDoCabecalhoDeMidia(
        `o cabeçalho ${formato} não aceita arquivo ${tipo} (IMAGE = JPG/PNG, DOCUMENT = PDF, VIDEO = MP4).`,
      );
    }
    const bytes = await portas.baixar(caminho);
    if (!bytes || bytes.byteLength === 0) {
      throw new ErroDoCabecalhoDeMidia("o arquivo do cabeçalho não foi encontrado no storage. Suba de novo.");
    }
    appId ??= await appIdDoToken(ctx, portas);
    const nome = caminho.split("/").pop() ?? "arquivo";
    const h = await subirParaMeta(ctx, appId, nome, tipo, bytes);
    cache.set(caminho, h);
    return h;
  }

  async function visitar(lista: Bruto[]): Promise<Bruto[]> {
    const saida: Bruto[] = [];
    for (const c of lista) {
      let novo: Bruto = c;
      if (Array.isArray(c.cards)) {
        const cards: Bruto[] = [];
        for (const card of c.cards as Bruto[]) {
          cards.push(
            Array.isArray(card?.components)
              ? { ...card, components: await visitar(card.components as Bruto[]) }
              : card,
          );
        }
        novo = { ...novo, cards };
      }
      const tipo = String(c.type ?? "").toUpperCase();
      const formato = String(c.format ?? "").toUpperCase();
      const exemplo = c.example as Bruto | undefined;
      const handles = exemplo?.header_handle;
      if (tipo === "HEADER" && FORMATOS_DE_MIDIA.has(formato) && Array.isArray(handles)) {
        const trocados: unknown[] = [];
        let mudou = false;
        for (const h of handles) {
          const caminho = typeof h === "string" ? caminhoDoNossoStorage(h.trim()) : null;
          if (caminho) {
            trocados.push(await handleDe(caminho, formato));
            mudou = true;
          } else {
            trocados.push(h);
          }
        }
        if (mudou) novo = { ...novo, example: { ...exemplo, header_handle: trocados } };
      }
      saida.push(novo);
    }
    return saida;
  }

  return visitar(components);
}
