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

import { escritaAlcancaAConversa } from "@/lib/ai/runtime/escopo-das-escritas";
import { estadoDaChave } from "@/lib/api/idempotency";
import { ApiError } from "@/lib/api/types";
import { mensagemDoErro } from "@/lib/atendimento/erro-de-canal";
import { env } from "@/lib/env";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  abrirChamada,
  anotarChamada,
  carregarExecucaoViva,
  INSTRUCOES_DO_TRABALHADOR,
  type ExecucaoViva,
} from "@/lib/trabalhadores/execucao-viva";
import { FERRAMENTAS_DO_TRABALHADOR } from "@/lib/trabalhadores/ferramentas";
import { lerDoCrm } from "@/lib/trabalhadores/ferramentas/alcance";
import { redigirSaida } from "@/lib/trabalhadores/ferramentas/saida";
import { recusaDeConfiguracao } from "./alcance-de-configuracao";
import { auditMcpToolCall } from "./audit";
import { McpAuthError, ensureRole, ensureScope, type McpAuthResult } from "./auth";
import { recusaDaChamada, rotuloDaRecusa } from "./desfecho-da-chamada";
import { mensagemDaExcecao } from "./falha-interna";
import { CHAVE_DO_ERRO, lerContexto, problema, type CodigoDoProtocolo } from "./protocolo/contexto";
import { desklabsGetManifest, desklabsGetReceipt, IGNORAM_DESCONHECIDO } from "./protocolo/ferramentas";
import {
  CHAVE_DO_RECIBO,
  CHAVE_EM_OUTRA_ACAO,
  motivoDaRecusa,
  outraRota,
  reciboDaChamada,
  rotaDaChave,
  type Estado,
} from "./protocolo/recibo";
import { esperarTetoMcp, verificarTetoDaFerramenta, verificarTetoMcp } from "./rate-limit";
import { tamanhoDoResultado } from "./resultado-bytes";
import { allTools } from "./tools";
import { catalogEntry, deCapacidadeDesligada, deModuloDesligado } from "./tools/catalog";
import { LEITURAS_DO_CRM_PARA_TRABALHADOR } from "./tools/classe-das-ferramentas";
import { FILTRO_SEM_REGISTRO, higienizarUuidsDeAterro, recusaDeFiltroDeAterro } from "./uuid-de-aterro";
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

/**
 * Um nome com forma de nome. Nome é texto de quem chamou — o da chave que a
 * ferramenta não declara, em qualquer profundidade, e o da ferramenta que não
 * existe: só volta na mensagem, e só entra na auditoria, o que couber aqui.
 */
const NOME_DE_ARGUMENTO = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TETO_DE_NOMES = 20;

/**
 * Chaves que o CLIENTE põe em `arguments` por conta própria, em toda chamada,
 * sem que o modelo as tenha escolhido. Quando a ferramenta não declara a chave,
 * ela é descartada antes da validação, como sempre foi: recusá-la derrubaria
 * toda chamada desse cliente, e quem o opera não tem onde desligar o envio.
 * Ferramenta que DECLARA uma delas recebe o valor e o confere pelo esquema dela.
 *
 * As quatro são do nó de agente do n8n (MCP Client Tool), e os dois relatos
 * abaixo listam as quatro:
 *   - `sessionId`, `action`, `chatInput`:
 *     https://community.n8n.io/t/question-about-the-behavior-of-mcp-client-tool-http-streaming/228170
 *   - `toolCallId`, a que o n8n passou a mandar por último:
 *     https://community.n8n.io/t/mcp-client-node-now-includes-toolcallid-in-tool-calls-bug/219307
 *
 * Outro cliente com o mesmo hábito entra aqui, com a origem ao lado. Enquanto
 * não entra, quem o opera tem a válvula `MCP_UNKNOWN_ARGUMENTS=ignore`.
 */
const CHAVES_QUE_O_CLIENTE_INJETA: ReadonlySet<string> = new Set(["sessionId", "action", "chatInput", "toolCallId"]);

function semChavesDoCliente(shape: z.ZodRawShape, recebidos: unknown): unknown {
  if (typeof recebidos !== "object" || recebidos === null || Array.isArray(recebidos)) return recebidos;
  return Object.fromEntries(
    Object.entries(recebidos).filter(([k]) => !CHAVES_QUE_O_CLIENTE_INJETA.has(k) || Object.hasOwn(shape, k)),
  );
}

/** `MCP_UNKNOWN_ARGUMENTS=ignore` (lib/env.ts). Qualquer outro valor é `reject`. */
const IGNORAR_DESCONHECIDO = /^\s*ignore\s*$/i;

/** Dos nomes que o chamador mandou, os que voltam — e quantos ficaram de fora. */
function nomesQueVoltam(chaves: readonly string[], aspas = ""): { nomes: string[]; ocultos: number; texto: string } {
  const nomes = chaves.filter((k) => NOME_DE_ARGUMENTO.test(k)).slice(0, TETO_DE_NOMES);
  const ocultos = chaves.length - nomes.length;
  const texto = [nomes.map((n) => aspas + n + aspas).join(", "), ocultos > 0 ? `(+${ocultos} not shown)` : ""]
    .filter(Boolean)
    .join(" ");
  return { nomes, ocultos, texto };
}

/**
 * Quantos passos do caminho de um problema, a partir da raiz, são chave que o
 * ESQUEMA declara (ou posição numa lista). O que vem depois é texto de quem
 * chamou — a chave de um `z.record`, por exemplo. Tipo que esta função não abre
 * encerra a conta: o caminho sai mais curto, nunca mais longo.
 */
function passosDoEsquema(raiz: z.core.$ZodType, caminho: readonly PropertyKey[]): number {
  let nos: z.core.$ZodType[] = [raiz];
  let passos = 0;
  for (const passo of caminho) {
    const proximos: z.core.$ZodType[] = [];
    for (let no = nos.pop(); no !== undefined; no = nos.pop()) {
      const def = (no as z.core.$ZodTypes)._zod.def;
      if ("innerType" in def) nos.push(def.innerType);
      else if (def.type === "pipe") nos.push(def.in);
      else if (def.type === "union") nos.push(...def.options);
      else if (def.type === "array") {
        if (typeof passo === "number") proximos.push(def.element);
      } else if (def.type === "object" && typeof passo === "string" && Object.hasOwn(def.shape, passo)) {
        const filho = def.shape[passo];
        if (filho) proximos.push(filho);
      }
    }
    if (proximos.length === 0) break;
    nos = proximos;
    passos++;
  }
  return passos;
}

/**
 * A recusa de uma chamada cujos argumentos não passam no esquema da ferramenta.
 *
 * `mensagem` é o que volta a quem chamou. Para valor inválido em campo
 * declarado é o MESMO texto que o SDK montava (o formatador é o dele). Para
 * argumento que a ferramenta não declara diz quais são e quais ela aceita, e
 * com isso o modelo que errou o nome se corrige na chamada seguinte. Só NOMES:
 * o valor recebido não volta, e o nome passa por `nomesQueVoltam` na raiz e
 * dentro de um objeto aninhado.
 *
 * `recusados` é o que a auditoria guarda: o campo e o tipo do problema.
 */
function recusaDeArgumento(
  toolName: string,
  esquema: z.ZodObject,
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
      const { nomes, ocultos, texto } = nomesQueVoltam(issue.keys);
      const aceitos = Object.keys(esquema.shape);
      linhas.push(
        `unknown argument(s): ${texto}. ` +
          (aceitos.length > 0 ? `This tool accepts: ${aceitos.join(", ")}.` : "This tool accepts no arguments."),
      );
      for (const campo of nomes) recusados.set(campo, { campo, problema: issue.code });
      if (ocultos > 0) recusados.set("", { campo: "(não mostrado)", problema: issue.code, quantos: ocultos });
    } else {
      // O caminho sai só até onde é chave do esquema, e a chave que um objeto
      // aninhado não declara passa pelo filtro da raiz. Com tudo dentro do
      // filtro, o texto é o mesmo que o formatador do SDK montava.
      const path = issue.path.slice(0, passosDoEsquema(esquema, issue.path));
      demais.push(
        issue.code === "unrecognized_keys"
          ? {
              ...issue,
              path,
              message: `Unrecognized key${issue.keys.length > 1 ? "s" : ""}: ${nomesQueVoltam(issue.keys, '"').texto}`,
            }
          : { ...issue, path },
      );
      // Na auditoria, só o campo DECLARADO na raiz.
      const raiz = path[0];
      const campo = typeof raiz === "string" ? raiz : "(raiz)";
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
    // Sem corte aqui: os nomes já vêm no teto, e o resto é limitado pelo
    // esquema (campos declarados × tipos de problema).
    recusados: [...recusados.values()],
  };
}

/** O compromisso que a ferramenta de agenda marcou ou moveu, para a trilha. */
function recursoDaAgenda(ferramenta: string, result: unknown): { recurso?: { type: string; id: string } } {
  if (rotaDaChave(ferramenta) === null) return {};
  const id = (result as { compromisso?: { id?: unknown } } | null)?.compromisso?.id;
  return typeof id === "string" ? { recurso: { type: "appointment", id } } : {};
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
  execucao?: ExecucaoViva,
): McpServer {
  // Token de execução sem a execução conferida nunca vira um token comum.
  if (auth.execucaoId !== execucao?.execucaoId) throw new Error("execucao_nao_conferida");
  const server = new McpServer(
    { name: SERVER_NAME, version: versaoEmExecucao() },
    { instructions: execucao ? INSTRUCOES_DO_TRABALHADOR : INSTRUCOES },
  );

  // As leituras do CRM de uma execução de trabalhador nem enxergam o contato pessoal.
  const supabase = createAdminClient(execucao ? { semPessoal: true } : undefined);
  const chamadas = new Map<string, (recebidos: unknown, meta?: Record<string, unknown>) => Promise<CallToolResult>>();

  // O manual vem primeiro na lista e só existe aqui, no servidor externo: fora
  // de `allTools`, o turno do assistente e a tela de capacidades não o veem
  // (ver `./guia/index.ts`). Dentro do laço ele herda teto, escopo e auditoria.
  // As duas do Protocolo DeskLabs ficam fora de `allTools` pela mesma razão.
  // A execução de trabalhador recebe só a lista gravada nela, cruzada com a lista positiva.
  const oferta: McpToolDefinition[] = execucao
    ? [...FERRAMENTAS_DO_TRABALHADOR, ...allTools.filter((t) => LEITURAS_DO_CRM_PARA_TRABALHADOR.has(t.name))].filter((t) =>
        execucao.ferramentas.includes(t.name),
      )
    : [
        crmGetGuide as unknown as McpToolDefinition,
        desklabsGetManifest(SERVER_NAME, auth, () => ferramentas),
        desklabsGetReceipt as unknown as McpToolDefinition,
        ...allTools,
      ];
  const ferramentas: ReadonlyArray<McpToolDefinition> = oferta.filter((t) => !deModuloDesligado(t.name, modulosLigados) && !deCapacidadeDesligada(t.name, capacidadesLigadas) && !catalogEntry(t.name)?.apenasNoTurno);

  for (const tool of ferramentas) {
    // ESTRITO. O `z.object` que o SDK monta da forma crua DESCARTA a chave que
    // o esquema não declara, e a chamada seguia sem ela: medido, `crm_count_leads`
    // com `periodo` e `created_after` devolveu o histórico inteiro, sem erro, e o
    // agente contou ao dono como se fosse o mês. Só a RAIZ muda: o campo que a
    // ferramenta declara aberto (`z.record`) segue aceitando o que aceitava.
    // Duas exceções, as duas de quem OPERA e não do modelo: as chaves que o
    // cliente injeta sozinho (`CHAVES_QUE_O_CLIENTE_INJETA`) e a válvula
    // `MCP_UNKNOWN_ARGUMENTS=ignore`, que devolve o `z.object` de antes.
    const chamar = async (recebidos: unknown, meta?: Record<string, unknown>): Promise<CallToolResult> => {
      const startedAt = Date.now();
      const { contexto, recusa: recusaDoContexto } = lerContexto(meta, idempotencyKey);
      const chave = contexto?.idempotency_key ?? idempotencyKey;
      const ctx: McpContext = {
        ...(chave !== undefined ? { idempotencyKey: chave } : {}),
        ...(contexto !== undefined ? { protocolo: contexto } : {}),
        organizationId: auth.organizationId,
        role: auth.role,
        actor: auth.actor,
        apiTokenId: auth.apiTokenId,
        tokenScopes: auth.scopes,
        requestId,
        supabase,
      };

      // O recibo, só para quem mandou contexto e só na ferramenta que honra a chave.
      const rota = contexto === undefined ? null : rotaDaChave(tool.name);
      const lerChave = async (endpoint: string): Promise<Estado> =>
        chave === undefined
          ? null
          : estadoDaChave({ organizationId: auth.organizationId, endpoint, chave }).catch((err: unknown) => {
              logger.error("[mcp] a leitura da chave de idempotência falhou", {
                tool_name: tool.name,
                organization_id: auth.organizationId,
                request_id: requestId,
                error: mensagemDoErro(err).slice(0, 500),
              });
              return { situacao: "ilegivel" as const };
            });
      // Recusa ANTES de a ferramenta rodar: só o erro do protocolo, sem recibo, e a
      // chave não é gasta. Se ela já tem história, o erro não afirma `not_applied`.
      const comErro = async (resposta: CallToolResult, code: CodigoDoProtocolo, detail?: string): Promise<CallToolResult> => {
        if (contexto === undefined && recusaDoContexto === undefined && !IGNORAM_DESCONHECIDO.has(tool.name)) return resposta;
        // Na consulta do recibo, o conflito é da chave perguntada, e uma das ações pode ter acontecido.
        const semHistoria = code === "idempotency_conflict"
          ? tool.name !== "desklabs_get_receipt"
          : rota === null || (await lerChave(rota)) === null;
        const desfecho = code !== "internal" && semHistoria ? "not_applied" : "unknown";
        return { ...resposta, isError: true, _meta: { ...resposta._meta, [CHAVE_DO_ERRO]: problema(code, desfecho, detail) } };
      };
      const recusarPeloProtocolo = async (code: CodigoDoProtocolo, detail: string): Promise<CallToolResult> => {
        await auditMcpToolCall({
          ctx,
          toolName: tool.name,
          args: argsAudit,
          durationMs: Date.now() - startedAt,
          success: false,
          errorMessage: code,
          desfecho: "recusa",
          motivo: code,
        });
        const resposta = await comErro({ content: [] }, code, detail);
        return { ...resposta, content: [{ type: "text", text: JSON.stringify(resposta._meta?.[CHAVE_DO_ERRO]) }] };
      };
      // Preenchido quando a ferramenta que honra a chave começa: daí em diante quem fala é o recibo.
      let antes: { estado: Estado } | undefined;
      const comRecibo = async (resposta: CallToolResult, resultado?: unknown): Promise<CallToolResult> => {
        if (contexto === undefined || rota === null || antes === undefined) return resposta;
        if (resultado !== undefined && motivoDaRecusa(resultado)?.motivo === "idempotency_conflict") {
          return comErro(resposta, "idempotency_conflict");
        }
        const quem = { organizationId: auth.organizationId, rota, contexto };
        const recibo = await reciboDaChamada(quem, antes.estado, resultado, () => lerChave(rota));
        // `isError` convida o cliente genérico a repetir: o que pode ter sido feito não o leva.
        if (recibo.outcome === "unknown") delete resposta.isError;
        return { ...resposta, _meta: { ...resposta._meta, [CHAVE_DO_RECIBO]: recibo } };
      };
      // Até a validação terminar não há argumento conferido para guardar.
      let argsAudit: Record<string, unknown> = {};

      // A validação mora DENTRO do `try`: o zod não captura o que um `refine`
      // ou `transform` lança, e o `catch` abaixo é quem audita e responde.
      try {
        const esquema = IGNORAR_DESCONHECIDO.test(env.MCP_UNKNOWN_ARGUMENTS) || IGNORAM_DESCONHECIDO.has(tool.name)
          ? z.object(tool.inputSchema)
          : z.strictObject(tool.inputSchema);
        const validado = await esquema.safeParseAsync(semChavesDoCliente(tool.inputSchema, recebidos ?? {}));
        const recusaDosArgumentos = validado.success
          ? null
          : recusaDeArgumento(tool.name, esquema, validado.error.issues);
        // A MESMA higiene do outro ingresso (`lib/ai/runtime/tools.ts`), pela
        // mesma razão: um uuid de aterro em campo opcional vira filtro por um
        // id que não existe, e o resultado vazio é lido como "não há". Aqui é o
        // caminho do MCP externo; lá é o do agente. Os dois entram no mesmo
        // handler, então os dois higienizam. É só a HIGIENE que os dois têm em
        // comum: o argumento que a ferramenta não declara é recusado aqui e
        // segue descartado em silêncio lá. Ver `lib/mcp/uuid-de-aterro.ts`.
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
        argsAudit =
          recusaDosArgumentos !== null
            ? { recusados: recusaDosArgumentos.recusados }
            : tool.redigirParaAuditoria
              ? tool.redigirParaAuditoria(args)
              : args;

        // ANTES de escopo e papel: quem está em laço estourando o teto não
        // deve pagar o custo de mais nada. Dentro do `try` de propósito — o
        // `catch` abaixo é quem AUDITA, e recusa sem rastro em
        // `api_audit_log` faria "o agente parou" virar mistério.
        // A execução de um trabalhador espera a vez, em vez de ser recusada: o
        // programa dela não sabe esperar parado.
        if (execucao) {
          await esperarTetoMcp(auth, tool.category, execucao.execucaoId, () =>
            carregarExecucaoViva(createAdminClient(), auth, execucao.execucaoId, requestId),
          );
        } else await verificarTetoMcp(auth, tool.category);
        if (execucao) ctx.trabalho = await abrirChamada(createAdminClient(), auth, execucao.execucaoId, tool.name, requestId);
        // O manifesto responde a qualquer versão: é nele que o outro lado descobre a nossa.
        if (
          recusaDoContexto !== undefined &&
          !(recusaDoContexto.code === "unsupported_version" && tool.name === "desklabs_get_manifest")
        ) {
          // O recibo vem antes do prazo: quem já teve resposta recebe a mesma, vencido ou não.
          const estado = recusaDoContexto.code === "expired" && rota !== null ? await lerChave(rota) : null;
          if (estado?.situacao === "em_curso") {
            return await recusarPeloProtocolo("idempotency_in_progress", "A primeira tentativa ainda está em curso.");
          }
          if (estado?.situacao !== "concluida" && estado?.situacao !== "recusada") {
            return await recusarPeloProtocolo(recusaDoContexto.code, recusaDoContexto.detail);
          }
        }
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
          return await comErro(
            { isError: true, content: [{ type: "text", text: recusaDosArgumentos.mensagem }] },
            "invalid_request",
            recusaDosArgumentos.motivo,
          );
        }
        // Escrita que recebe a chave TAMBÉM por argumento: com duas chaves, o
        // recibo falaria de uma operação que não é a que rodou.
        if (
          contexto !== undefined &&
          tool.category !== "read" &&
          args.idempotency_key !== undefined &&
          args.idempotency_key !== contexto.idempotency_key
        ) {
          return await recusarPeloProtocolo("invalid_request", "idempotency_key do contexto difere do argumento.");
        }
        const recusaDoFiltro = recusaDeFiltroDeAterro(tool.camposDeFiltro, higiene.descartados);
        if (recusaDoFiltro !== null) {
          await auditMcpToolCall({
            ctx,
            toolName: tool.name,
            args: argsAudit,
            durationMs: Date.now() - startedAt,
            success: false,
            errorMessage: FILTRO_SEM_REGISTRO,
            desfecho: "recusa",
            motivo: FILTRO_SEM_REGISTRO,
          });
          return { isError: true, content: [{ type: "text", text: recusaDoFiltro }] };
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
        // Ferramenta de configuração do assistente: quem decide é a regra de
        // `./alcance-de-configuracao`, a mesma que `crm_get_guide` anuncia em
        // `seu_token.configura`. Vem antes do papel da ferramenta para a
        // primeira recusa do token comum ser a da API (`lib/api/auth-dual.ts`).
        const semAlcance = recusaDeConfiguracao(tool, auth.scopes, auth.role);
        if (semAlcance !== null) throw new McpAuthError(-32002, 403, semAlcance);
        ensureRole(auth.role, tool.requiresRole);
        // O teto próprio vem DEPOIS do papel: a chamada recusada não lê nada,
        // e não pode gastar a cota de quem tem o papel.
        if (tool.tetoPorMinuto !== undefined) {
          await verificarTetoDaFerramenta(auth, tool.name, tool.tetoPorMinuto);
        }

        // A conversa que a escrita recebe por id tem de estar ao alcance de quem
        // chama. Um ponto só, antes de qualquer handler; a recusa sai pela mesma
        // régua das outras (`recusaDaChamada`), auditada e com `isError`.
        const alcance =
          tool.category === "read"
            ? null
            : await escritaAlcancaAConversa(ctx.supabase, ctx.organizationId, ctx.actor, tool.name, args);
        if (rota !== null && alcance?.permitido !== false) {
          const estado = await lerChave(rota);
          // Quem já tem resposta recebe a mesma: a outra ação que perdeu a chave não a tira dela.
          const respondida = estado?.situacao === "concluida" || estado?.situacao === "recusada";
          const naOutra = respondida ? null : await lerChave(outraRota(rota));
          if (naOutra !== null && naOutra.situacao !== "ilegivel") {
            return await recusarPeloProtocolo("idempotency_conflict", CHAVE_EM_OUTRA_ACAO);
          }
          antes = { estado };
        }
        const doCrm = tool.requiresScope !== "trabalhador:agir";
        const bruto = alcance?.permitido === false
          ? alcance
          : ctx.trabalho && doCrm
            ? await lerDoCrm(ctx.trabalho, tool.name, args, (a) => tool.handler(a as never, ctx))
            : await tool.handler(args as never, ctx);
        const result = execucao ? redigirSaida(bruto, doCrm) : bruto;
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
          ...recursoDaAgenda(tool.name, result),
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
        if (ctx.trabalho) await anotarChamada(ctx.trabalho, "ferramenta_chamada", tool.name, recusa === null, requestId);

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
        const resposta: CallToolResult = {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result as Record<string, unknown>,
          ...(recusa !== null && recusa.origem !== "incerto" ? { isError: true } : {}),
        };
        return alcance?.permitido === false
          ? await comErro(resposta, "forbidden", recusa?.codigo ?? undefined)
          : await comRecibo(resposta, result);
      } catch (err) {
        let message: string;
        if (err instanceof Error) {
          // `ApiError` de status 500 ou maior passa por `falhaInterna`, salvo
          // `FalhaExplicada`; todo outro `Error` sai com a própria mensagem.
          message = mensagemDaExcecao(ctx, tool, err);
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
        // Mensagem de banco ou de serviço pode citar linha de cliente: para a execução só sai o nome do erro.
        if (execucao && !(err instanceof McpAuthError) && !NOME_DE_ERRO.test(message)) {
          logger.error("[mcp] a ferramenta da execução falhou", {
            tool_name: tool.name,
            organization_id: auth.organizationId,
            request_id: requestId,
            error: mensagemDoErro(err).slice(0, 500),
          });
          message = "falha_interna";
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
        if (ctx.trabalho) await anotarChamada(ctx.trabalho, "ferramenta_chamada", tool.name, false, requestId);

        const resposta: CallToolResult = { isError: true, content: [{ type: "text", text: message }] };
        if (antes !== undefined) return comRecibo(resposta);
        if (err instanceof McpAuthError) return comErro(resposta, err.httpStatus === 429 ? "rate_limited" : "forbidden");
        if (err instanceof ApiError && err.code === "idempotency_conflict") return comErro(resposta, "idempotency_conflict");
        // Leitura do próprio protocolo que falhou. As outras ferramentas não prometem erro do protocolo aqui.
        return IGNORAM_DESCONHECIDO.has(tool.name) ? comErro(resposta, "internal") : resposta;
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
      (recebidos: unknown) => chamar(recebidos),
    );
  }

  // O PONTO ÚNICO POR ONDE TODA CHAMADA ENTRA. O tratador de `tools/call` do
  // `McpServer` valida os argumentos ANTES de chamar a ferramenta — descartando
  // a chave que o esquema não declara e recusando o valor inválido sem que o
  // nosso código rode, e é o nosso código que audita. Trocá-lo é o caminho que
  // o SDK documenta para isso ("for advanced usage (…) setting custom request
  // handlers, use the underlying Server instance"), e o `Server` segue
  // conferindo o pedido e o resultado contra o protocolo. Só `arguments` chega
  // à ferramenta; de `_meta` só se lê o contexto do Protocolo DeskLabs
  // (`./protocolo/contexto`), e o resto do envelope fica de fora.
  //
  // ponytail: três conferências do tratador do SDK ficaram de fora, todas sem
  // efeito hoje. (1) `outputSchema`: nenhuma ferramenta declara um; a que
  // declarar precisa dessa conferência aqui. (2) `maxToolInputElements`: a
  // opção não é passada ao `new McpServer` lá em cima; quem passar tem de
  // aplicar o teto neste tratador, porque o do SDK não roda mais. (3) o estado
  // `enabled`: `chamadas` é montado uma vez, então `registerTool`, `.disable()`
  // ou `.remove()` feito no `McpServer` DEPOIS de `createMcpServer` aparece no
  // `tools/list` e não no `tools/call`. Ninguém faz isso (o único chamador
  // conecta e atende); quem fizer atualiza `chamadas` junto.
  /** Nome fora da lista de uma execução: conta no teto e deixa rastro, ao contrário do token comum. */
  const recusarForaDaLista = async (name: string, viva: ExecucaoViva): Promise<CallToolResult> => {
    const startedAt = Date.now();
    const toolName = NOME_DE_ARGUMENTO.test(name) ? name : "desconhecida";
    let message = "ferramenta_nao_permitida: Esta ferramenta não faz parte do seu trabalho. Use só as da lista.";
    let codigo = "ferramenta_nao_permitida";
    try {
      await verificarTetoMcp(auth, "read");
    } catch (err) {
      if (!(err instanceof McpAuthError)) throw err;
      message = err.message;
      codigo = "limite_por_minuto";
    }
    await auditMcpToolCall({
      ctx: {
        organizationId: auth.organizationId, role: auth.role, actor: auth.actor, apiTokenId: auth.apiTokenId,
        tokenScopes: auth.scopes, requestId, supabase,
      },
      toolName,
      args: {},
      durationMs: Date.now() - startedAt,
      success: false,
      errorMessage: codigo,
      desfecho: "recusa",
      motivo: codigo,
    });
    await anotarChamada(
      { admin: createAdminClient(), orgId: auth.organizationId, trabalhadorId: null, ...viva },
      "ferramenta_recusada",
      toolName,
      false,
      requestId,
    );
    return { isError: true, content: [{ type: "text", text: message }] };
  };

  if (chamadas.size > 0) {
    server.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name } = request.params;
      const chamar = chamadas.get(name);
      if (!chamar) {
        if (execucao) return await recusarForaDaLista(name, execucao);
        // O mesmo texto que o SDK devolvia — com o nome só quando ele tem forma
        // de nome: é texto de quem chamou.
        const texto = NOME_DE_ARGUMENTO.test(name) ? `Tool ${name} not found` : "Tool not found";
        return { isError: true, content: [{ type: "text", text: new McpError(ErrorCode.InvalidParams, texto).message }] };
      }
      try {
        return await chamar(request.params.arguments, request.params._meta);
      } catch (err) {
        // `chamar` já responde pelo que a validação e a ferramenta lançam. Aqui
        // só chega o que falhou no próprio tratamento — a escrita da auditoria,
        // por exemplo. Sem esta rede sairia como erro do protocolo.
        logger.error("[mcp] a chamada falhou fora do tratamento da ferramenta", {
          tool_name: name,
          organization_id: auth.organizationId,
          request_id: requestId,
          error: mensagemDoErro(err).slice(0, 500),
        });
        return { isError: true, content: [{ type: "text", text: "unknown_error" }] };
      }
    });
  }

  return server;
}
