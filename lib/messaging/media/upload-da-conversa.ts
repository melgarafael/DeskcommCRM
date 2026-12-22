/**
 * Subir um arquivo outbound numa conversa — a REGRA, uma vez só (issue #5836).
 *
 * Nasceu presa em `app/api/v1/conversations/[id]/media/route.ts`. Com a
 * ferramenta `crm_upload_conversation_media` do MCP, DUAS portas passam a subir
 * arquivo para o bucket `whatsapp-media`: a rota REST (multipart, sessão ou
 * token) e a ferramenta do MCP (base64). A regra que as duas têm de cumprir é a
 * mesma — a conversa é da organização ativa, o mime está na allowlist de
 * `validateOutboundMedia`, a nota de voz é transcodificada, e o objeto mora em
 * `{org}/{conversa}/out-<uuid>.<ext>` —, e duas cópias dela divergiriam no
 * primeiro mime/limite novo. Aqui mora a regra; a rota continua dona do HTTP
 * (auth, teto de corpo, multipart, status) e a ferramenta do MCP, do base64.
 *
 * ⚠️ NÃO existe segundo caminho de storage: quem grava é esta função, chamada
 * pelas duas portas, e o `storage_path` que ela devolve é exatamente o que
 * `crm_send_whatsapp_message` valida no envio (`isMediaPathOwnedBy`).
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";

import { nomeDeArquivoLimpo, NOME_DE_ARQUIVO_MAX } from "./nome-de-arquivo";
import { extFromMime } from "./types";
import { mimeParaUpload, type MessageKind, validateOutboundMedia } from "./upload-validation";
import { transcodificarNotaDeVoz } from "./voice-transcode";

/** O bucket onde a mídia outbound mora — o mesmo do envio e do download. */
export const BUCKET_DA_MIDIA_OUTBOUND = "whatsapp-media";

/**
 * Teto do arquivo quando o conteúdo chega em BASE64 por uma ferramenta do MCP.
 *
 * Não é o teto do bucket (`MAX_MEDIA_BYTES`, 50 MB): é o teto do TRANSPORTE. O
 * base64 infla ~33% e viaja dentro do corpo JSON-RPC, na memória do processo —
 * 10 MB de arquivo já são ~13,3 MB de string, e o limite protege o servidor de
 * um cliente que mande um PDF de 300 MB em base64. A rota REST não o aplica:
 * lá o corpo é multipart e o teto é o do bucket.
 */
export const MAX_MEDIA_BASE64_BYTES = 10 * 1024 * 1024;

/** O arquivo guardado, com o que o envio precisa para referenciá-lo. */
export interface MidiaDaConversa {
  /** `{org}/{conversa}/out-<uuid>.<ext>` — o que vai em `media_storage_path`. */
  storagePath: string;
  /** Nome original limpo; `null` quando o pedido não trouxe nome utilizável. */
  filename: string | null;
  /** O mime do arquivo QUE FOI GRAVADO (a nota de voz pode ter sido convertida). */
  mime: string;
  sizeBytes: number;
  kind: MessageKind;
}

export type CodigoDeRecusaDeMidia =
  | "not_found"
  | "validation_failed"
  | "unsupported_media_type"
  | "payload_too_large"
  | "internal_error";

export type RecusaDeMidiaDaConversa = {
  ok: false;
  code: CodigoDeRecusaDeMidia;
  message: string;
};

export type ResultadoDeMidiaDaConversa =
  | { ok: true; midia: MidiaDaConversa }
  | RecusaDeMidiaDaConversa;

export interface PedidoDeMidiaDaConversa {
  organizationId: string;
  conversationId: string;
  bytes: Buffer;
  mime: string;
  filename?: string | null;
  /** Marca do gravador do composer: só com ela o AAC do iPhone vira opus. */
  notaDeVoz?: boolean;
  /**
   * Marca do menu "+ › Documento" (#6439): só com ela vale a recusa curta de
   * `validateOutboundMedia`. O MCP e as outras portas não a mandam — seguem a
   * allowlist fechada da `main`.
   */
  comoDocumento?: boolean;
  /** Textos de recusa já no idioma de quem chamou (a rota passa `t`). */
  traduzir?: (texto: string) => string;
}

/**
 * As recusas que o upload produz, para as duas portas traduzirem do MESMO jeito.
 * A rota mapeia `code` → status HTTP; a ferramenta do MCP mapeia `code` →
 * `ApiError`. Nenhuma das duas reescreve a mensagem: a régua é uma.
 */
export function statusHttpDaRecusaDeMidia(codigo: CodigoDeRecusaDeMidia): number {
  if (codigo === "not_found") return 404;
  if (codigo === "payload_too_large") return 413;
  if (codigo === "unsupported_media_type") return 415;
  return codigo === "internal_error" ? 500 : 422;
}

/**
 * Confere que a conversa é da organização ativa.
 *
 * A consulta é a MESMA da rota: filtro explícito de `organization_id` além da
 * RLS. No ramo do token não há cookie de sessão, então a RLS sozinha devolveria
 * zero linha e a conversa da própria organização viraria 404 — o filtro
 * explícito é quem vale nos dois ingressos, e por isso ele mora aqui, onde os
 * dois passam. Conversa de OUTRA organização é `not_found`, não `forbidden`: a
 * resposta não distingue "não existe" de "não é sua".
 *
 * Exportada separada porque a ROTA precisa dela ANTES de ler o corpo (a
 * multipart de um pedido sem conversa não deve ser lida, e a ordem das recusas
 * — 404 antes de 422 — é contrato do teste da rota), enquanto a ferramenta do
 * MCP a consome pelo `subirMidiaDaConversa`. A regra continua uma só.
 */
export async function conferirConversaDaOrganizacao(
  supabase: SupabaseClient,
  pedido: { organizationId: string; conversationId: string; traduzir?: (texto: string) => string },
): Promise<{ ok: true } | RecusaDeMidiaDaConversa> {
  const t = pedido.traduzir ?? ((texto: string) => texto);

  const { data: conv, error: convErr } = await supabase
    .from("conversations")
    .select("id")
    .eq("id", pedido.conversationId)
    .eq("organization_id", pedido.organizationId)
    .maybeSingle();
  if (convErr) {
    return { ok: false, code: "internal_error", message: t("Erro ao validar conversa.") };
  }
  if (!conv) {
    return { ok: false, code: "not_found", message: t("Conversa não encontrada.") };
  }
  return { ok: true };
}

/**
 * Grava o arquivo JÁ AUTORIZADO: allowlist de mime, transcodificação da nota de
 * voz e o objeto em `{org}/{conversa}/out-<uuid>.<ext>`.
 *
 * Não consulta o banco de propósito — quem chama já conferiu a posse
 * (`conferirConversaDaOrganizacao`), e é o que permite a rota manter a ordem
 * "recusa a conversa antes de ler o corpo".
 */
export async function gravarMidiaDaConversa(
  pedido: PedidoDeMidiaDaConversa,
): Promise<ResultadoDeMidiaDaConversa> {
  const t = pedido.traduzir ?? ((texto: string) => texto);
  const mime = mimeParaUpload(pedido.mime, pedido.filename ?? "");

  const verdict = validateOutboundMedia(mime, pedido.bytes.length, pedido.filename, {
    comoDocumento: pedido.comoDocumento === true,
  });
  if (!verdict.ok) {
    return { ok: false, code: verdict.code, message: verdict.message };
  }

  const audio = await transcodificarNotaDeVoz({
    buffer: pedido.bytes,
    mime,
    notaDeVoz: pedido.notaDeVoz ?? false,
  });

  const storagePath = `${pedido.organizationId}/${pedido.conversationId}/out-${randomUUID()}.${extFromMime(audio.mime)}`;
  const admin = createAdminClient();
  const { error: upErr } = await admin.storage
    .from(BUCKET_DA_MIDIA_OUTBOUND)
    .upload(storagePath, audio.buffer, { contentType: audio.mime, upsert: false });
  if (upErr) {
    console.error("[conversations.media] upload failed", upErr.message);
    return { ok: false, code: "internal_error", message: t("Erro ao subir o arquivo.") };
  }

  return {
    ok: true,
    midia: {
      storagePath,
      filename: nomeDeArquivoLimpo(pedido.filename),
      mime: audio.mime,
      sizeBytes: audio.buffer.length,
      kind: verdict.kind,
    },
  };
}

/**
 * A porta única da ferramenta do MCP: posse da conversa E gravação, na ordem em
 * que o storage só é tocado depois da autorização.
 */
export async function subirMidiaDaConversa(
  supabase: SupabaseClient,
  pedido: PedidoDeMidiaDaConversa,
): Promise<ResultadoDeMidiaDaConversa> {
  const posse = await conferirConversaDaOrganizacao(supabase, pedido);
  if (!posse.ok) return posse;
  return gravarMidiaDaConversa(pedido);
}

export type RecusaDeBase64 = { ok: false; code: "payload_too_large" | "validation_failed"; message: string };

/** O maior número de caracteres base64 que ainda cabe em `teto` bytes. */
function caracteresDeBase64Para(teto: number): number {
  return 4 * Math.ceil(teto / 3);
}

/**
 * Decodifica o conteúdo em base64 SEM nunca materializar mais que o teto.
 *
 * A ordem é o ponto: um base64 de 300 MB já chegou alocado como string, mas o
 * `Buffer` decodificado seria outro tanto de memória. Por isso o TAMANHO é
 * conferido pela contagem de caracteres ANTES de qualquer `Buffer.from`, e a
 * recusa por tamanho não decodifica nada. Depois dela vem a forma (só alfabeto
 * base64 + até dois `=`, comprimento múltiplo de 4), e só então a decodificação.
 *
 * `=` no meio, caractere fora do alfabeto e comprimento quebrado são recusados
 * como `validation_failed`: `Buffer.from(x, "base64")` é tolerante e descartaria
 * o lixo em silêncio, gravando um arquivo truncado que só apareceria no
 * aparelho do cliente.
 */
export function decodificarMidiaEmBase64(
  conteudo: unknown,
  teto: number = MAX_MEDIA_BASE64_BYTES,
): { ok: true; bytes: Buffer } | RecusaDeBase64 {
  if (typeof conteudo !== "string" || conteudo.length === 0) {
    return { ok: false, code: "validation_failed", message: "Conteúdo em base64 ausente." };
  }
  // Espaço e quebra de linha são ruído de transporte (clientes que embrulham a
  // linha em 76 colunas); saem antes da conferência, e a contagem passa a ser a
  // do conteúdo de verdade.
  const limpo = conteudo.replace(/\s+/g, "");
  if (limpo.length === 0) {
    return { ok: false, code: "validation_failed", message: "Conteúdo em base64 ausente." };
  }
  if (limpo.length > caracteresDeBase64Para(teto)) {
    return {
      ok: false,
      code: "payload_too_large",
      message: `Arquivo acima de ${Math.round(teto / (1024 * 1024))}MB (limite do upload por MCP; use a rota multipart para arquivos maiores).`,
    };
  }
  if (limpo.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(limpo)) {
    return { ok: false, code: "validation_failed", message: "Conteúdo não é base64 válido." };
  }

  const bytes = Buffer.from(limpo, "base64");
  if (bytes.length > teto) {
    return {
      ok: false,
      code: "payload_too_large",
      message: `Arquivo acima de ${Math.round(teto / (1024 * 1024))}MB (limite do upload por MCP).`,
    };
  }
  return { ok: true, bytes };
}

/** O teto de caracteres que o schema da ferramenta aceita, derivado do teto de bytes. */
export const MAX_MEDIA_BASE64_CHARS = caracteresDeBase64Para(MAX_MEDIA_BASE64_BYTES);

/** Reexportado para quem valida o nome antes de chamar (a ferramenta do MCP). */
export { NOME_DE_ARQUIVO_MAX };
