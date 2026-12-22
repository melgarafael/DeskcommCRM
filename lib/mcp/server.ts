/**
 * Core do MCP server (Spec 11 §5.3).
 *
 * `createMcpServer(authResult, requestId)` retorna instancia `McpServer` com
 * todas as tools desta wave registradas. Cada tool e exposta com:
 *   - Zod raw shape como inputSchema (registerTool aceita ZodRawShape) — é
 *     dela que sai o `tools/list`. A VALIDACAO da chamada e nossa, estrita, e
 *     mora dentro do handler abaixo: ver o tratador de `tools/call` no fim.
 *   - Handler async que (a) checa role + scope, (b) chama o handler da
 *     wave 2, (c) audita em api_audit_log, (d) retorna content[] padrao
 *     MCP. Erros viram `{ isError: true, content: [...] }` (e o codigo
 *     MCP fica no metadata, nao no JSON-RPC error envelope). A RECUSA que
 *     o handler devolve (a regua de `desfecho-da-chamada.ts`) tambem sai
 *     com `isError: true`, com o corpo intacto — menos o desfecho INCERTO,
 *     que nao e recusa: pode ter sido feito.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getParseErrorMessage } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { mensagemDoErro } from "@/lib/atendimento/erro-de-canal";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";
import { auditMcpToolCall } from "./audit";
import { McpAuthError, ensureRole, ensureScope, type McpAuthResult } from "./auth";
import { recusaDaChamada, rotuloDaRecusa } from "./desfecho-da-chamada";
import { verificarTetoMcp } from "./rate-limit";
import { tamanhoDoResultado } from "./resultado-bytes";
import { allTools } from "./tools";
import { catalogEntry, deCapacidadeDesligada, deModuloDesligado } from "./tools/catalog";
import { higienizarUuidsDeAterro } from "./uuid-de-aterro";
import { higienizarEmailsDeAterro } from "./email-de-aterro";
import type { McpContext } from "./types";

const SERVER_NAME = "deskcomm-crm";
const SERVER_VERSION = "0.1.0";

/**
 * Um NOME de erro (`service_channel_not_found`), e não uma frase. É filtro de
 * SAÍDA, e por isso não é a régua de recusa: afrouxar a classificação de lá não
 * pode afrouxar o que atravessa para quem chamou.
 */
const NOME_DE_ERRO = /^[a-z][a-z0-9_]{0,60}$/;

/**
 * Um nome de ARGUMENTO com forma de nome. A chave que o chamador mandou é texto
 * dele: só volta na mensagem, e só entra na auditoria, a que couber aqui.
 */
const NOME_DE_ARGUMENTO = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TETO_DE_NOMES = 20;

/**
 * A recusa de uma chamada cujos argumentos não passam no esquema da ferramenta.
 *
 * `mensagem` é o que volta a quem chamou. Para valor inválido em campo
 * declarado é o MESMO texto que o SDK montava (o formatador é o dele). Para
 * argumento que a ferramenta não declara diz quais são e quais ela aceita, e
 * com isso o modelo que errou o nome se corrige na chamada seguinte. Só NOMES:
 * o valor recebido não volta.
 *
 * `recusados` é o que a auditoria guarda: o campo e o tipo do problema.
 */
function recusaDeArgumento(
  toolName: string,
  shape: z.ZodRawShape,
  issues: readonly z.core.$ZodIssue[],
): {
  motivo: "argumento_desconhecido" | "argumento_invalido";
  mensagem: string;
  recusados: Array<{ campo: string; problema: string; quantos?: number }>;
} {
  const linhas: string[] = [];
  const recusados = new Map<string, { campo: string; problema: string; quantos?: number }>();
  const demais: z.core.$ZodIssue[] = [];
  let desconhecido = false;
  for (const issue of issues) {
    if (issue.code === "unrecognized_keys" && issue.path.length === 0) {
      desconhecido = true;
      const nomes = issue.keys.filter((k) => NOME_DE_ARGUMENTO.test(k)).slice(0, TETO_DE_NOMES);
      const ocultos = issue.keys.length - nomes.length;
      const aceitos = Object.keys(shape);
      const quais = [nomes.join(", "), ocultos > 0 ? `(+${ocultos} not shown)` : ""].filter(Boolean).join(" ");
      linhas.push(
        `unknown argument(s): ${quais}. ` +
          (aceitos.length > 0 ? `This tool accepts: ${aceitos.join(", ")}.` : "This tool accepts no arguments."),
      );
      for (const campo of nomes) recusados.set(campo, { campo, problema: issue.code });
      if (ocultos > 0) recusados.set("", { campo: "(não mostrado)", problema: issue.code, quantos: ocultos });
    } else {
      demais.push(issue);
      // Só o campo DECLARADO: o resto do caminho pode ser chave que o chamador
      // escreveu (dentro de um `z.record`, por exemplo).
      const raiz = issue.path[0];
      const campo = typeof raiz === "string" && Object.hasOwn(shape, raiz) ? raiz : "(raiz)";
      recusados.set(`${campo}:${issue.code}`, { campo, problema: issue.code });
    }
  }
  if (demais.length > 0) linhas.push(getParseErrorMessage({ issues: demais }));
  return {
    motivo: desconhecido ? "argumento_desconhecido" : "argumento_invalido",
    // Montada pela classe do SDK para o prefixo (`MCP error -32602: `) seguir o dele.
    mensagem: new McpError(
      ErrorCode.InvalidParams,
      `Input validation error: Invalid arguments for tool ${toolName}: ${linhas.join("\n")}`,
    ).message,
    recusados: [...recusados.values()].slice(0, TETO_DE_NOMES),
  };
}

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
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  const supabase = createAdminClient();
  const chamadas = new Map<string, (recebidos: unknown) => Promise<CallToolResult>>();

  for (const tool of allTools) {
    if (deModuloDesligado(tool.name, modulosLigados)) continue;
    if (deCapacidadeDesligada(tool.name, capacidadesLigadas)) continue;
    // ESTRITO. O `z.object` que o SDK monta da forma crua DESCARTA a chave que
    // o esquema não declara, e a chamada seguia sem ela: medido, `crm_count_leads`
    // com `periodo` e `created_after` devolveu o histórico inteiro, sem erro, e o
    // agente contou ao dono como se fosse o mês. Só a RAIZ muda: o campo que a
    // ferramenta declara aberto (`z.record`) segue aceitando o que aceitava.
    const chamar = async (recebidos: unknown): Promise<CallToolResult> => {
      const startedAt = Date.now();
      const validado = await z.strictObject(tool.inputSchema).safeParseAsync(recebidos ?? {});
      const recusaDosArgumentos = validado.success
        ? null
        : recusaDeArgumento(tool.name, tool.inputSchema, validado.error.issues);
      // A MESMA higiene do outro ingresso (`lib/ai/runtime/tools.ts`), pela
      // mesma razão: um uuid de aterro em campo opcional vira filtro por um
      // id que não existe, e o resultado vazio é lido como "não há". Aqui é o
      // caminho do MCP externo; lá é o do agente. Os dois entram no mesmo
      // handler, então os dois higienizam — deixar um de fora seria fechar a
      // porta e esquecer a janela. Ver `lib/mcp/uuid-de-aterro.ts`.
      const higiene = higienizarUuidsDeAterro(
        tool.inputSchema as Record<string, z.ZodTypeAny>,
        (validado.success ? validado.data : {}) as Record<string, unknown>,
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
      // Chamada que não passou na validação não tem argumento conferido para
      // guardar: a linha leva o nome do campo e o tipo do problema.
      const argsAudit =
        recusaDosArgumentos !== null
          ? { recusados: recusaDosArgumentos.recusados }
          : tool.redigirParaAuditoria
            ? tool.redigirParaAuditoria(args)
            : args;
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
        // A recusa por argumento vem DEPOIS do teto e por dentro deste `try`:
        // conta no teto e deixa linha, como toda outra.
        if (recusaDosArgumentos !== null) {
          await auditMcpToolCall({
            ctx,
            toolName: tool.name,
            args: argsAudit,
            durationMs: Date.now() - startedAt,
            success: false,
            errorMessage: recusaDosArgumentos.motivo,
            desfecho: "recusa",
            motivo: recusaDosArgumentos.motivo,
          });
          return { isError: true, content: [{ type: "text", text: recusaDosArgumentos.mensagem }] };
        }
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
    };
    chamadas.set(tool.name, chamar);
    // O `tools/list` segue saindo do SDK, da forma crua de sempre. Quem ATENDE a
    // chamada é o tratador lá embaixo — o SDK não invoca mais este callback.
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: dicasDaFerramenta(tool.name, tool.category),
      },
      chamar,
    );
  }

  // O PONTO ÚNICO POR ONDE TODA CHAMADA ENTRA. O tratador de `tools/call` do
  // `McpServer` valida os argumentos ANTES de chamar a ferramenta — descartando
  // a chave que o esquema não declara e recusando o valor inválido sem que o
  // nosso código rode, e é o nosso código que audita. Trocá-lo é o caminho que
  // o SDK documenta para isso ("for advanced usage (…) setting custom request
  // handlers, use the underlying Server instance"), e o `Server` segue
  // conferindo o pedido e o resultado contra o protocolo. Só `arguments` chega
  // à ferramenta: `_meta` e o resto do envelope ficam de fora.
  //
  // ponytail: o SDK também validaria `outputSchema` aqui. Nenhuma ferramenta
  // declara um; a que declarar precisa dessa conferência neste tratador.
  if (chamadas.size > 0) {
    server.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const chamar = chamadas.get(request.params.name);
      if (chamar) return chamar(request.params.arguments);
      // O mesmo texto que o SDK devolvia.
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: new McpError(ErrorCode.InvalidParams, `Tool ${request.params.name} not found`).message,
          },
        ],
      };
    });
  }

  return server;
}
