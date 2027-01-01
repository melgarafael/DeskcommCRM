/**
 * MCP server endpoint (Spec 11 §2 + §5.4).
 *
 * Streamable HTTP transport via `WebStandardStreamableHTTPServerTransport`
 * (Next.js App Router recebe Web `Request`). Stateless: cada request abre
 * um transport+server fresh. Auth via Bearer (`api_tokens`): colado à mão
 * (`dsk_…` da tela de API Tokens) ou emitido pelo OAuth do MCP
 * (`app/api/mcp/oauth/*`, migration 9390) — que emite o MESMO `dsk_`.
 *
 * NUNCA logamos plaintext do bearer. Em erro retornamos JSON-RPC 2.0
 * envelope com `error.code` MCP (-32001/-32002/etc).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { MENSAGEM_DA_RECUSA_DO_MODULO, MODULO_NAO_ENTRA_AQUI } from "@/lib/auth/modulo-autorizado";
import { createMcpServer } from "@/lib/mcp/server";
import { ACESSO_NAO_VALIDADO_AGORA, extractBearer, McpAuthError, validateBearerToken } from "@/lib/mcp/auth";
import { enderecosOAuth } from "@/lib/mcp/oauth/config";
import { desafioBearer } from "@/lib/mcp/oauth/metadados";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { carregarExecucaoViva, type ExecucaoViva } from "@/lib/trabalhadores/execucao-viva";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { chaveDaRequisicao } from "@/lib/api/idempotency";
import { MAX_MEDIA_BASE64_CHARS } from "@/lib/messaging/media/upload-da-conversa";
import { z } from "zod";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Teto do corpo JSON-RPC que o transporte aceita (#5836).
 *
 * O SDK recusa com 413 qualquer corpo acima de 4 MiB por padrão — antes de
 * qualquer ferramenta rodar. Com `crm_upload_conversation_media`, o corpo
 * carrega o arquivo em base64: 10 MB de arquivo são ~13,3 MB de string, e o
 * padrão recusaria todo arquivo acima de ~3 MB com uma mensagem genérica. O
 * teto é o base64 do maior arquivo aceito mais 1 MiB para o envelope e para
 * base64 quebrado em linhas de 76 colunas (o `\r\n` escapado soma ~5%).
 * Só se chega aqui com bearer válido; a rota REST irmã já aceita 51 MB do
 * mesmo token.
 */
const TETO_DO_CORPO_JSON_RPC = MAX_MEDIA_BASE64_CHARS + 1024 * 1024;

function jsonRpcError(
  code: number,
  message: string,
  status: number,
  requestId: string,
  extra: Record<string, string> = {},
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code, message },
      id: null,
    }),
    {
      status,
      // #4107: o MESMO id que a rota põe na resposta de sucesso e no log.
      headers: { "content-type": "application/json", "X-Request-Id": requestId, ...extra },
    },
  );
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  let auth;
  try {
    // Empresa suspensa entra marcada: o servidor só deixa a privacidade
    // responder (LGPD nunca é bloqueada — decisão do dono, 30/09).
    // `portaDoMcp`: aqui vale também o token da conexão OAuth (`aud:mcp`).
    auth = await validateBearerToken(req.headers.get("authorization"), { permiteOrgSuspensa: true, portaDoMcp: true, requestId });
  } catch (err) {
    if (err instanceof McpAuthError) {
      // O 401 diz ONDE conseguir um token (RFC 9728 §5.1): é por este
      // cabeçalho que o ChatGPT descobre o OAuth do CRM (migration 9390). O
      // `dsk_` colado à mão segue funcionando exatamente como antes.
      const desafio =
        err.httpStatus === 401
          ? { "WWW-Authenticate": desafioBearer(enderecosOAuth(), extractBearer(req.headers.get("authorization")) !== null) }
          : undefined;
      return jsonRpcError(err.mcpCode, err.message, err.httpStatus, requestId, desafio);
    }
    // Não é recusa do token: a conferência não pôde ser feita. O detalhe fica
    // no log com o `request_id`; quem chama lê que vale tentar de novo.
    logger.error("[mcp] a validação do acesso falhou", {
      request_id: requestId,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
    });
    return jsonRpcError(-32603, ACESSO_NAO_VALIDADO_AGORA, 500, requestId);
  }

  // Token de MÓDULO não entra no servidor MCP (spec 33, F3): ele lê pelos escopos do token e não
  // passa pela área consentida. Recusa antes de qualquer ferramenta.
  if (auth.actor.type === "module") {
    return jsonRpcError(-32002, MENSAGEM_DA_RECUSA_DO_MODULO[MODULO_NAO_ENTRA_AQUI], 403, requestId);
  }

  const idempotencyKey = chaveDaRequisicao(req);
  if (idempotencyKey !== null && !z.string().uuid().safeParse(idempotencyKey).success) {
    return jsonRpcError(-32602, "Idempotency-Key deve ser UUID", 400, requestId);
  }

  const transport = new WebStandardStreamableHTTPServerTransport({ maxRequestBodySize: TETO_DO_CORPO_JSON_RPC });
  const admin = createAdminClient();
  // Token de execução de trabalhador: recusa aqui, e não com lista vazia, que o cliente leria como
  // "este servidor não tem ferramentas". A conferência se repete em cada chamada, em `createMcpServer`.
  let execucao: ExecucaoViva | undefined;
  if (auth.execucaoId !== undefined) {
    try {
      execucao = await carregarExecucaoViva(admin, auth, auth.execucaoId, requestId);
    } catch (err) {
      if (err instanceof McpAuthError) return jsonRpcError(err.mcpCode, err.message, err.httpStatus, requestId);
      throw err;
    }
  }
  const server = createMcpServer(
    auth,
    requestId,
    await modulosLigados(admin),
    await capacidadesDaOrganizacao(admin, auth.organizationId),
    idempotencyKey ?? undefined,
    execucao,
  );

  try {
    await server.connect(transport);
    const response = await transport.handleRequest(req as unknown as Request);
    response.headers.set("X-Request-Id", requestId);
    return response;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "transport_error";
    return jsonRpcError(-32603, msg, 500, requestId);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function DELETE(req: NextRequest): Promise<Response> {
  return handle(req);
}
