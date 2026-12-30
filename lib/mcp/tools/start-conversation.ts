/**
 * MCP write tool — crm_start_conversation_and_send (Spec 11 §3.2, lacuna do
 * cold-start externo).
 *
 * A LACUNA QUE ISTO FECHA. `crm_send_whatsapp_message` só manda mensagem para
 * um `conversation_id` que JÁ EXISTE — não abre conversa nova. O único
 * caminho que abria conversa com um contato NOVO era `POST /api/v1/contacts`
 * (`createContactHandler`), que (a) é cookie-session-only — uma automação
 * externa com chave `dsk_...` não passa por ali — e (b) escolhe a sessão do
 * canal sozinha (`sessaoProntaParaEnvio`, "WORKING primeiro; senão qualquer
 * uma"): o chamador não tinha como dizer POR QUAL número sair. Uma automação
 * de prospecção fria (ex.: n8n captando lead novo) que precise abrir a
 * conversa NUM canal específico não tinha ferramenta MCP para isso.
 *
 * DOUTRINA DIRC (Referenciar, não duplicar) — esta tool não reimplementa
 * nada, só compõe duas peças que já existem e já são a origem autorizada:
 *   - `openSharedContactConversation` (lib/messaging/open-shared-contact-conversation.ts),
 *     o MESMO helper que `POST /api/v1/conversations/open-with-contact` usa:
 *     acha o contato pelas grafias do telefone (`encontrarContatoPorTelefone`)
 *     ou cria um novo (`fn_upsert_wa_contact`), e abre/reabre a conversa 1:1 na
 *     sessão indicada via `ensureConversation` → `beginServiceAtOrigin` →
 *     `fn_service_begin` — a RPC cujo próprio comentário de migration diz
 *     "nova iniciativa autorizada (humano/MCP/regra), chamada NA ORIGEM".
 *   - `sendMessageHandler` (app/api/v1/messages/_handler.ts), o MESMO handler
 *     que `crm_send_whatsapp_message` chama — nenhum código de envio novo,
 *     mesmas guardas (bloqueio, mídia, template, boundary de atendimento).
 *
 * Idempotência: a mesma de `crm_send_whatsapp_message`
 * (`lib/mcp/idempotencia-da-ferramenta.ts`, #1613 item B: chave reservada ANTES
 * do efeito, TTL 24h) — a chave cobre o PAR abrir-conversa+enviar, não só o
 * envio, porque um retry não pode abrir uma segunda conversa. O hash sai do
 * pedido que CHEGOU (telefone ou `contact_id`), nunca do `conversation_id` que
 * a abertura resolve.
 */
import { z } from "zod";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { openSharedContactConversation } from "@/lib/messaging/open-shared-contact-conversation";
import { FRASES_DE_FALHA } from "@/lib/channels/frases-de-falha";
import { encontrarContatoPorTelefone } from "@/lib/channels/contato-por-telefone";
import { telefoneWhatsappSchema } from "@/lib/schemas/contacts";
import { mediaMimeSchema, sendMessageSchema } from "@/lib/schemas/messaging";
import { depsDoRitmo, registrarEnvioPorToken, segurarEnvioPorToken } from "@/lib/messaging/ritmo-do-envio-por-token";
import { createAdminClient } from "@/lib/supabase/admin";
import { avisoDeEnvioIncerto, enviarComChave } from "../idempotencia-da-ferramenta";
import type { McpToolDefinition } from "../types";

const ENDPOINT_TAG = "mcp:crm_start_conversation_and_send";

const inputShape = {
  /** O ganho central desta tool: quem chama ESCOLHE o canal, sem auto-seleção. */
  channel_session_id: z
    .string()
    .uuid()
    .describe("Sessão de canal de onde a mensagem sai. Obrigatório — esta tool existe para deixar o chamador escolher, ao contrário da criação de contato pela tela, que pega qualquer canal WORKING."),
  contact_id: z.string().uuid().optional(),
  phone_number: z
    .string()
    .min(8)
    .max(32)
    .optional()
    .describe("Usado para achar um contato existente pelas grafias do número, ou criar um novo se nenhum bater."),
  name: z.string().trim().min(1).max(200).optional().describe("Nome do contato, usado só se um novo cadastro for criado."),
  phone_whatsapp: telefoneWhatsappSchema
    .optional()
    .describe("O número tem WhatsApp? Só para cadastro novo; ausente, nao_sei."),
  body: z.string().min(1).max(4096).optional(),
  media_url: z.string().url().optional(),
  media_mime: mediaMimeSchema.optional(),
  type: z
    .enum(["text", "image", "audio", "document", "sticker", "video", "location", "contact"])
    .optional()
    .default("text"),
  idempotency_key: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Chave para deduplicação (24h TTL). Recomendado run_id+step."),
};

export const crmStartConversationAndSend: McpToolDefinition<typeof inputShape> = {
  name: "crm_start_conversation_and_send",
  description:
    "Abre uma conversa NOVA (ou reabre a existente) com um contato — existente via `contact_id`, " +
    "ou novo/achado pelo telefone via `phone_number` — num canal ESPECÍFICO escolhido em " +
    "`channel_session_id`, e envia a primeira mensagem. Use para iniciar contato com um lead que " +
    "ainda não tem conversa (ex.: automação de prospecção). Para responder numa conversa que já " +
    "existe, use `crm_send_whatsapp_message`. Forneça `idempotency_key` para evitar abrir a conversa " +
    "e mandar a mensagem em dobro num retry (TTL 24h).",
  inputSchema: inputShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (!input.contact_id && !input.phone_number?.trim()) {
      throw new Error("Informe contact_id ou phone_number.");
    }

    // A mensagem é validada ANTES de abrir: depois de aberta, um corpo
    // inválido deixaria nascer uma conversa vazia. O id real só existe depois
    // de abrir; o UUID nulo ocupa o lugar dele apenas nesta validação.
    const mensagem = sendMessageSchema.parse({
      conversation_id: "00000000-0000-0000-0000-000000000000",
      type: input.type,
      body: input.body,
      media_url: input.media_url,
      media_mime: input.media_mime,
    });

    // Abrir conversa com pessoal é escrita para fora da operação (spec 21,
    // etapa 12): recusa ANTES de abrir — depois de aberta, o `send` recusaria
    // mas a conversa vazia já teria nascido. Contato novo (telefone sem dono)
    // nunca é pessoal, então só confere quem já existe.
    let candidato: string | null = input.contact_id ?? null;
    if (!candidato && input.phone_number?.trim()) {
      const achado = await encontrarContatoPorTelefone(
        ctx.supabase,
        ctx.organizationId,
        input.phone_number.trim(),
      );
      candidato = achado?.id ?? null;
    }
    if (candidato) {
      const { data: alvo } = await ctx.supabase
        .from("contacts")
        .select("is_personal")
        .eq("organization_id", ctx.organizationId)
        .eq("id", candidato)
        .maybeSingle();
      if ((alvo as { is_personal?: boolean } | null)?.is_personal === true) {
        return {
          permitido: false,
          motivo: "contato_pessoal",
          mensagem:
            "este contato foi marcado como pessoal — ele está fora da operação: não abra " +
            "conversa nem envie nada para ele.",
        };
      }
    }

    // A chave cobre o PAR: o freio, a abertura e o envio moram no mesmo efeito.
    // O pedido que identifica a operação é o que CHEGOU (`argumentos: input`):
    // telefone ou `contact_id`, nunca o `conversation_id` resolvido abaixo.
    return enviarComChave({
      ctx,
      endpoint: ENDPOINT_TAG,
      argumentos: input,
      executar: async (identidade) => {
        // Freio anti-ban do número (#1491): aplicar ANTES de criar ou reabrir a
        // conversa. Se o freio segurar o envio por teto diário ou espaçamento,
        // recusa com 429 sem deixar uma conversa vazia pendente no CRM.
        const ritmo = await depsDoRitmo(createAdminClient());
        const segurado = await segurarEnvioPorToken(ritmo, {
          organizationId: ctx.organizationId,
          channelSessionId: input.channel_session_id,
          requestId: ctx.requestId,
        });

        // Referencia a mesma origem autorizada que `open-with-contact` usa —
        // fn_service_begin decide reaproveitar a conversa aberta ou criar uma.
        const opened = await openSharedContactConversation(ctx.supabase, ctx.organizationId, {
          channel_session_id: input.channel_session_id,
          contact_id: input.contact_id,
          phone_number: input.phone_number,
          name: input.name,
          phone_whatsapp: input.phone_whatsapp,
        }).catch((erro: unknown) => {
          if (erro instanceof Error && erro.message === "sem_canal_de_telefone") {
            throw new Error(FRASES_DE_FALHA.sem_canal_de_telefone);
          }
          throw erro;
        });

        const parsed = { ...mensagem, conversation_id: opened.conversation_id };

        const message = await sendMessageHandler(
          ctx.supabase,
          {
            organization_id: ctx.organizationId,
            actor: ctx.actor,
            requestId: ctx.requestId,
            ...identidade,
          },
          parsed,
        );
        await registrarEnvioPorToken(ritmo, ctx.organizationId, segurado, message.status);

        return {
          contact_id: opened.contact_id,
          conversation_id: opened.conversation_id,
          message_id: message.id,
          status: message.status,
          external_id: message.external_id,
          sent_at: message.sent_at,
          ...avisoDeEnvioIncerto(message),
        };
      },
    });
  },
};
