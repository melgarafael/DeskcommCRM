/**
 * Core do MCP server (Spec 11 §5.3).
 *
 * `createMcpServer(authResult, requestId)` retorna instancia `McpServer` com
 * todas as tools desta wave registradas. Cada tool e exposta com:
 *   - Zod raw shape como inputSchema (registerTool aceita ZodRawShape).
 *   - Handler async que (a) checa role + scope, (b) chama o handler da
 *     wave 2, (c) audita em api_audit_log, (d) retorna content[] padrao
 *     MCP. Erros viram `{ isError: true, content: [...] }` (e o codigo
 *     MCP fica no metadata, nao no JSON-RPC error envelope). A RECUSA que
 *     o handler devolve (a regua de `desfecho-da-chamada.ts`) tambem sai
 *     com `isError: true`, com o corpo intacto — menos o desfecho INCERTO,
 *     que nao e recusa: pode ter sido feito.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";

import { mensagemDoErro } from "@/lib/atendimento/erro-de-canal";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";
import { auditMcpToolCall } from "./audit";
import { McpAuthError, ensureRole, ensureScope, type McpAuthResult } from "./auth";
import { recusaDaChamada, rotuloDaRecusa } from "./desfecho-da-chamada";
import { verificarTetoDaFerramenta, verificarTetoMcp } from "./rate-limit";
import { tamanhoDoResultado } from "./resultado-bytes";
import { allTools } from "./tools";
import { catalogEntry, deCapacidadeDesligada, deModuloDesligado } from "./tools/catalog";
import { higienizarUuidsDeAterro } from "./uuid-de-aterro";
import { higienizarEmailsDeAterro } from "./email-de-aterro";
import { INSTRUCOES, crmGetGuide, versaoEmExecucao } from "./guia";
import type { McpContext, McpToolDefinition } from "./types";

const SERVER_NAME = "deskcomm-crm";

/**
 * Um NOME de erro (`service_channel_not_found`), e não uma frase. É filtro de
 * SAÍDA, e por isso não é a régua de recusa: afrouxar a classificação de lá não
 * pode afrouxar o que atravessa para quem chamou.
 */
const NOME_DE_ERRO = /^[a-z][a-z0-9_]{0,60}$/;

function summarizeResult(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const r = result as Record<string, unknown>;
  if (Array.isArray(r.contacts)) return `${r.contacts.length} contacts`;
  if (Array.isArray(r.conversations)) return `${r.conversations.length} conversations`;
  if (Array.isArray(r.messages)) return `${r.messages.length} messages`;
  if (typeof r.id === "string") return `id=${r.id}`;
  return undefined;
}

/**
 * `modulosLigados`: os módulos opcionais ligados na instalação. Capacidade de
 * módulo desligado nem é registrada — o cliente externo não a vê na lista.
 * Ausente vale como nenhum, pela mesma razão de `pickToolsFromMcp`.
 */
/**
 * As DICAS de risco que o protocolo MCP leva ao cliente (`annotations`). É por
 * elas que um cliente como o ChatGPT decide pedir confirmação antes de chamar:
 * `readOnlyHint` para o que só consulta, `destructiveHint` para o que o
 * catálogo marca `critico` (publicar ou reverter um assistente, desligar uma
 * entrada de contatos…). A fonte é o MESMO risco que a tela mostra a quem
 * configura (`lib/mcp/tools/catalogo`), não uma segunda lista.
 */
export function dicasDaFerramenta(
  nome: string,
  categoria: string,
): { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean } {
  const entrada = catalogEntry(nome);
  const somenteLeitura = categoria === "read";
  return {
    readOnlyHint: somenteLeitura,
    destructiveHint: !somenteLeitura && entrada?.risco === "critico",
    openWorldHint: false,
  };
}

export function createMcpServer(
  auth: McpAuthResult,
  requestId: string,
  modulosLigados: readonly ModuloOpcional[] = [],
  capacidadesLigadas: readonly CapacidadeDaOrganizacao[] = [],
  idempotencyKey?: string,
): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: versaoEmExecucao() },
    { instructions: INSTRUCOES },
  );

  const supabase = createAdminClient();

  // O manual vem primeiro na lista e só existe aqui, no servidor externo: fora
  // de `allTools`, o turno do assistente e a tela de capacidades não o veem
  // (ver `./guia/index.ts`). Dentro do laço ele herda teto, escopo e auditoria.
  const ferramentas: ReadonlyArray<McpToolDefinition> = [
    crmGetGuide as unknown as McpToolDefinition,
    ...allTools,
  ];

  for (const tool of ferramentas) {
    if (deModuloDesligado(tool.name, modulosLigados)) continue;
    if (deCapacidadeDesligada(tool.name, capacidadesLigadas)) continue;
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: dicasDaFerramenta(tool.name, tool.category),
      },
      async (rawArgs) => {
        const startedAt = Date.now();
        // A MESMA higiene do outro ingresso (`lib/ai/runtime/tools.ts`), pela
        // mesma razão: um uuid de aterro em campo opcional vira filtro por um
        // id que não existe, e o resultado vazio é lido como "não há". Aqui é o
        // caminho do MCP externo; lá é o do agente. Os dois entram no mesmo
        // handler, então os dois higienizam — deixar um de fora seria fechar a
        // porta e esquecer a janela. Ver `lib/mcp/uuid-de-aterro.ts`.
        const higiene = higienizarUuidsDeAterro(
          tool.inputSchema as Record<string, z.ZodTypeAny>,
          (rawArgs ?? {}) as Record<string, unknown>,
        );
        // O irmão do uuid (#6253), pelo mesmo motivo: um `@example.com` em
        // campo opcional é o "não sei" do modelo e compra a recusa
        // `convidado_fora_da_equipe` antes de reservar. Ver
        // `lib/mcp/email-de-aterro.ts`.
        const higieneEmail = higienizarEmailsDeAterro(
          tool.inputSchema as Record<string, z.ZodTypeAny>,
          higiene.limpos,
        );
        const args = higieneEmail.limpos;
        const argsAudit = tool.redigirParaAuditoria ? tool.redigirParaAuditoria(args) : args;
        const ctx: McpContext = {
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
          organizationId: auth.organizationId,
          role: auth.role,
          actor: auth.actor,
          apiTokenId: auth.apiTokenId,
          tokenScopes: auth.scopes,
          requestId,
          supabase,
        };

        try {
          // ANTES de escopo e papel: quem está em laço estourando o teto não
          // deve pagar o custo de mais nada. Dentro do `try` de propósito — o
          // `catch` abaixo é quem AUDITA, e recusa sem rastro em
          // `api_audit_log` faria "o agente parou" virar mistério.
          await verificarTetoMcp(auth, tool.category);
          // Empresa suspensa: só a privacidade responde (LGPD nunca é
          // bloqueada). Depois do teto — a integração em laço não escreve
          // auditoria sem freio — e antes de tudo que custa.
          if (auth.orgSuspensa && !tool.permiteOrgSuspensa) {
            throw new McpAuthError(
              -32002,
              403,
              "Organization suspended: only privacy (LGPD) tools answer until the account is reactivated.",
              "org_suspended",
            );
          }
          ensureScope(auth.scopes, tool.requiresScope);
          ensureRole(auth.role, tool.requiresRole);
          // O teto próprio vem DEPOIS do papel: a chamada recusada não lê nada,
          // e não pode gastar a cota de quem tem o papel.
          if (tool.tetoPorMinuto !== undefined) {
            await verificarTetoDaFerramenta(auth, tool.name, tool.tetoPorMinuto);
          }

          const result = await tool.handler(args as never, ctx);
          const durationMs = Date.now() - startedAt;
          // Mesma regra do ingresso do agente (`lib/ai/runtime/tools.ts`, #484):
          // o vazio que a tool declara não é sucesso. Sem isto, a mesma busca
          // sem achado era `success: true` por aqui e `false` por lá.
          const motivoDoVazio = tool.motivoDoVazio?.(result) ?? null;

          // RECUSA TAMBÉM NÃO É SUCESSO (#4343). Medido na prova do #3328:
          // `crm_create_lead` recusou com `{ erro: "sem_destino" }`, nenhum
          // negócio nasceu, e esta linha gravava `success: true` — a trilha
          // afirmava uma mutação que não aconteceu. A régua é a mesma dos
          // outros dois ingressos (`lib/mcp/desfecho-da-chamada.ts`), não uma
          // lista de ferramentas: qualquer recusa no formato do catálogo conta.
          const recusa = recusaDaChamada(result);

          await auditMcpToolCall({
            ctx,
            toolName: tool.name,
            args: argsAudit,
            durationMs,
            success: motivoDoVazio === null && recusa === null,
            resultSummary: summarizeResult(result),
            // Mede o texto de `content` (o que a ferramenta devolve ao modelo). O `structuredContent`,
            // mais abaixo, leva o mesmo objeto para o cliente que prefere dado estruturado e NÃO entra
            // nesta medida: um cliente que lê os dois campos recebe cerca do dobro do que a coluna diz.
            resultBytes: tamanhoDoResultado(result),
            ...(recusa !== null
              ? {
                  errorMessage: rotuloDaRecusa(recusa),
                  desfecho: "recusa" as const,
                  ...(recusa.codigo === null ? {} : { motivo: recusa.codigo }),
                }
              : motivoDoVazio === null
                ? {}
                : { desfecho: "sem_resultado" as const, motivo: motivoDoVazio }),
          });

          // A RECUSA VOLTA MARCADA. A régua acima só alimentava a auditoria: a
          // linha saía `success: false` e a resposta, sem `isError` — e o agente
          // de fora lia a recusa como "deu certo". O CORPO não muda (quem lê
          // `motivo`/`mensagem` segue lendo o mesmo objeto), e o vazio declarado
          // não ganha a marca: "não achei" é resposta, não recusa.
          //
          // ⚠️ O DESFECHO INCERTO FICA DE FORA, e é pela ORIGEM que a régua
          // devolve (ela confere `resultado_incerto` antes de `erro`/`error`, e
          // a resposta do Amigo traz os dois). "Talvez tenha sido feito" não
          // cabe numa marca binária: `isError` convida o cliente a REPETIR, e a
          // escrita que o sistema de fora já confirmou sairia em dobro. Ele
          // segue auditado como não-sucesso, e o corpo diz `resultado_incerto`.
          return {
            content: [{ type: "text", text: JSON.stringify(result) }],
            structuredContent: result as Record<string, unknown>,
            ...(recusa !== null && recusa.origem !== "incerto" ? { isError: true } : {}),
          };
        } catch (err) {
          let message: string;
          if (err instanceof Error) {
            message = err.message;
          } else {
            // O ERRO DO BANCO NÃO É `Error`: `if (error) throw error` com o
            // retorno do supabase-js lança `{ code, message, details, hint }`.
            // Ele virava `unknown_error` aqui, com o nome intacto em `.message`
            // (medido: `service_channel_not_found`) e sem linha no log. Só o
            // NOME atravessa — `details` traz valores da linha, e a `message`
            // que é frase traz tabela e constraint. Essa fica no log, achável
            // pelo `request_id` que a auditoria também grava.
            //
            // E só de OBJETO com `message` de texto: `throw null`, `undefined`,
            // booleano e string solta não são nome de erro nenhum, e
            // `String(null)` é `"null"` — que tem forma de nome.
            const { message: bruta, code } = (typeof err === "object" && err !== null ? err : {}) as {
              message?: unknown;
              code?: unknown;
            };
            message = typeof bruta === "string" && NOME_DE_ERRO.test(bruta) ? bruta : "unknown_error";
            logger.error("[mcp] a ferramenta lançou um erro que não é Error", {
              tool_name: tool.name,
              organization_id: auth.organizationId,
              request_id: requestId,
              error: mensagemDoErro(err).slice(0, 500),
              ...(typeof code === "string" ? { code } : {}),
            });
          }
          const durationMs = Date.now() - startedAt;

          await auditMcpToolCall({
            ctx,
            toolName: tool.name,
            args: argsAudit,
            durationMs,
            success: false,
            errorMessage: message,
          });

          return {
            isError: true,
            content: [{ type: "text", text: message }],
          };
        }
      },
    );
  }

  return server;
}
