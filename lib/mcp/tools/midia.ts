/**
 * MCP write tool — GUARDAR UM ARQUIVO NA CONVERSA (#5836).
 *
 * A lacuna que ela fecha: `crm_send_whatsapp_message` já envia mídia por
 * `media_storage_path`, mas o `storage_path` só nascia do upload multipart em
 * `POST /api/v1/conversations/{id}/media` — que não tinha ferramenta
 * equivalente. Quem opera o CRM pelo MCP conseguia ENVIAR o arquivo e não
 * conseguia SUBIR o arquivo que ele mesmo gerou, e o contorno era link público
 * (`media_url`) — que vaza o documento para a internet e para o Google Drive.
 *
 * ⚠️ NÃO é um segundo caminho de storage: a validação e a gravação são as MESMAS
 * da rota (`lib/messaging/media/upload-da-conversa.ts`, extraída para isso). O
 * que muda é só o transporte do conteúdo — base64 no corpo JSON-RPC em vez de
 * multipart —, e por isso o teto é o do TRANSPORTE (10 MB), não o do bucket.
 *
 * A ordem das conferências é deliberada: tipo e TAMANHO antes de decodificar
 * (um base64 de 300 MB não pode virar um `Buffer` de 225 MB), e a posse da
 * conversa dentro da regra compartilhada, ANTES de qualquer byte ir para o
 * storage — organização A não grava nada na conversa de B.
 */
import { z } from "zod";

import { ApiError } from "@/lib/api/types";
import {
  decodificarMidiaEmBase64,
  statusHttpDaRecusaDeMidia,
  subirMidiaDaConversa,
} from "@/lib/messaging/media/upload-da-conversa";
import type { McpToolDefinition } from "../types";

const inputShape = {
  conversation_id: z.string().uuid().describe("conversa que vai receber o arquivo"),
  filename: z
    .string()
    .min(1)
    .max(255)
    .describe("nome com extensão, como o cliente deve ver (ex.: diagnostico.pdf)"),
  mime_type: z
    .string()
    .min(1)
    .max(120)
    .describe("application/pdf, image/png ou image/jpeg — a mesma allowlist do upload do CRM"),
  // O teto NÃO mora no schema de propósito: `z.max` recusaria antes do handler,
  // com o texto genérico de parâmetro inválido, e quem chamou não saberia que o
  // problema é o limite de 10 MB. Quem recusa é `decodificarMidiaEmBase64`,
  // pela contagem de caracteres e ANTES de decodificar (ver `midia.ts`).
  content_base64: z.string().min(1).describe("conteúdo do arquivo em base64 (limite de 10 MB)"),
};

export const crmUploadConversationMedia: McpToolDefinition<typeof inputShape> = {
  name: "crm_upload_conversation_media",
  description:
    "Guarda um arquivo (PDF, PNG ou JPG, até 10 MB) na conversa e devolve o `storage_path` para usar em `crm_send_whatsapp_message` — sem link público.",
  inputSchema: inputShape,
  category: "write",
  requiresRole: "agent",
  requiresScope: "mcp:write",
  // O conteúdo em base64 é o DOCUMENTO inteiro (laudo, proposta, exame) e o
  // nome do arquivo costuma carregar o nome da pessoa. A auditoria é só de
  // acréscimo: fica o fato de que houve upload — tamanho e tipo saem no
  // resultado —, nunca o conteúdo nem o nome.
  redigirParaAuditoria: (args) => ({
    ...args,
    ...(args.filename === undefined ? {} : { filename: "[redigido]" }),
    ...(args.content_base64 === undefined ? {} : { content_base64: "[redigido]" }),
  }),
  handler: async (input, ctx) => {
    // Tipo e tamanho ANTES de decodificar: recusa sem materializar o buffer.
    const decodificado = decodificarMidiaEmBase64(input.content_base64);
    if (!decodificado.ok) {
      throw new ApiError(
        statusHttpDaRecusaDeMidia(decodificado.code),
        decodificado.code,
        undefined,
        ctx.requestId,
        decodificado.message,
      );
    }

    // O MESMO caminho da rota: posse da conversa (organização ativa), allowlist
    // de mime, transcodificação e gravação em `whatsapp-media`.
    const resultado = await subirMidiaDaConversa(ctx.supabase, {
      organizationId: ctx.organizationId,
      conversationId: input.conversation_id,
      bytes: decodificado.bytes,
      mime: input.mime_type,
      filename: input.filename,
    });
    if (!resultado.ok) {
      throw new ApiError(
        statusHttpDaRecusaDeMidia(resultado.code),
        resultado.code,
        undefined,
        ctx.requestId,
        resultado.message,
      );
    }

    const { midia } = resultado;
    return {
      storage_path: midia.storagePath,
      media_filename: midia.filename,
      media_mime: midia.mime,
      media_size_bytes: midia.sizeBytes,
      kind: midia.kind,
    };
  },
};
