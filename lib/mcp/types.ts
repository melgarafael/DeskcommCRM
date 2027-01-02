import type { MeetingBookingContext } from "@/lib/agenda/meet-delivery";
/**
 * Tipos compartilhados do MCP server interno (Spec 11).
 *
 * Cada tool MCP é uma `McpToolDefinition` que declara name + description +
 * inputSchema (Zod) + handler. Handlers recebem `McpContext` resolvido pelo
 * server core (org, role, actor, supabase admin client).
 */
import type { z } from "zod";

import type { Actor } from "@/lib/api/handlers/types";
import type { Role } from "@/lib/auth/types";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { CtxDoTrabalhador } from "@/lib/trabalhadores/ferramentas/servicos";

import type { ContextoDoProtocolo } from "./protocolo/contexto";

export interface McpContext {
  /** Somente o runtime in-process fornece o job original, nunca o cliente MCP. */
  meetingBooking?: MeetingBookingContext;
  /** Chave `Idempotency-Key` da requisição MCP externa, quando enviada. */
  idempotencyKey?: string;
  /** Contexto do Protocolo DeskLabs já validado (`_meta` da chamada externa). Ausente = cliente comum. */
  protocolo?: ContextoDoProtocolo;
  /** Job estável do runtime in-process; nunca vem dos argumentos da tool. */
  sourceJobId?: string;
  /**
   * O CONTATO que este turno atende — contexto de CONFIANÇA do handler.
   *
   * Mesmo status de `sourceJobId`: nasce do lado de quem monta o turno e NUNCA
   * vem dos argumentos da tool — o modelo não escreve este campo nem tem como
   * alcançá-lo. `lib/ai/runtime/tools.ts` o injeta na chamada do handler, que é
   * o único ponto que tem `input.contatoDoTurno`, para valer para todo chamador
   * de `pickToolsFromMcp`.
   *
   * Ausente nos ingressos de fora do turno (rota HTTP, MCP externo) — e a
   * ausência é o que mantém o comportamento deles intacto. O Operador NÃO está
   * entre eles: `operator-turn.ts` monta o turno com `contactId: job.contact_id`,
   * então ele também recebe o contato da conversa e também fica escopado. Uso hoje: o
   * escopo de LEITURA de contato de `lib/mcp/tools/contacts.ts` (#2158) e das
   * demais leituras do atendimento — `conversations.ts` (lista, conversa,
   * histórico) e `comercio.ts` (pedidos) (#2178). A conversa é com alguém, e a
   * ficha, a busca, a conversa, o histórico e os pedidos de outro cliente não
   * saem do turno.
   */
  contatoDoTurno?: string;
  /** Conversa resolvida pelo runtime, para encaminhamentos acionados pelas ferramentas. */
  conversaDoTurno?: string;
  /** A execução de trabalhador conferida no banco nesta chamada. Só `lib/mcp/server.ts` preenche. */
  trabalho?: CtxDoTrabalhador;
  /**
   * Quem leva ao cliente as mensagens de uma cobrança, pela cadeia de travas do
   * turno (ADR-0009). Só o turno que responde ao cliente o põe aqui: sem ele, as
   * capacidades `apenasNoTurno` não são montadas. `false` = a primeira não saiu.
   */
  entregarCobranca?: (cobrancaId: string, mensagens: readonly string[]) => Promise<boolean>;
  /** Ferramentas da versão publicada do agente, postas pelo runtime (módulo `amigo`). */
  amigoAgentToolIds?: readonly string[];
  organizationId: string;
  role: Role;
  actor: Actor;
  apiTokenId: string;
  /** Escopos da linha autenticada; nunca argumentos da ferramenta. */
  tokenScopes?: readonly string[];
  requestId: string;
  /**
   * Service-role admin client. Tools devem filtrar `organization_id` em toda query.
   *
   * A anotação é `ReturnType<typeof createAdminClient>`, e não o genérico
   * `SupabaseClient`, de propósito: é ela que prova a ORIGEM do cliente para a
   * cerca de tenant (`tests/unit/admin-client-exige-filtro-de-tenant.test.ts`).
   * Com o genérico, `ctx.supabase` era indistinguível do cliente de sessão e o
   * caminho de `lib/mcp/server.ts` ficava fora da varredura.
   */
  supabase: ReturnType<typeof createAdminClient>;
}

export type McpToolCategory = "read" | "write" | "handoff";

export interface McpToolDefinition<TInput extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  inputSchema: TInput;
  category: McpToolCategory;
  /** Role mínima para invocar. Read default agent; Write default manager. */
  requiresRole: Role;
  /**
   * Scope obrigatório no `api_tokens.scopes` (ex: `mcp:read`, `mcp:write`).
   * Ausência → -32002 forbidden.
   */
  requiresScope: "mcp:read" | "mcp:write" | "trabalhador:agir";
  /**
   * Os campos de id OPCIONAIS que são filtro: sem eles a ferramenta responde
   * por todos os registros. Uuid de aterro neles é recusado com mensagem, em vez
   * de descartado (`recusaDeFiltroDeAterro`). Campo com valor padrão não entra.
   */
  camposDeFiltro?: readonly (keyof TInput & string)[];
  /**
   * A permissão de configuração que o token de quem chama pelo servidor MCP
   * precisa ter além de `requiresScope`: a mesma que a rota da API cobra para a
   * mesma ação. Quem declara este campo pede também o papel de administrador.
   * Cobrado só em `lib/mcp/server.ts`; o turno do assistente não lê este campo.
   */
  escopoDeConfiguracao?: "config:read" | "config:write";
  /**
   * Marca, entre as ferramentas de `config:write`, as ações que podem mudar o
   * que o assistente diz aos clientes. A conexão por autorização não as
   * executa: são feitas por uma pessoa na tela ou com token de configuração.
   * Lido só em `lib/mcp/alcance-de-configuracao.ts`.
   */
  foraDaConexao?: true;
  /**
   * Teto PRÓPRIO de chamadas por minuto, por organização, cobrado além dos
   * tetos gerais e depois do papel (`verificarTetoDaFerramenta`). Para a ferramenta que custa caro ao
   * banco a cada chamada: no teto geral de 60 por minuto, uma chave em laço
   * pesaria numa VPS pequena. Ausente = só os tetos gerais.
   */
  tetoPorMinuto?: number;
  /**
   * Atende token de empresa SUSPENSA (`McpAuthResult.orgSuspensa`). Só a
   * privacidade (LGPD nunca é bloqueada — decisão do dono, 30/09); a cerca
   * `tests/unit/org-suspensa-so-nas-rotas-permitidas.test.ts` vigia onde aparece.
   */
  permiteOrgSuspensa?: true;
  /**
   * Limpa os args ANTES da auditoria (os dois ingressos: runtime e `/api/mcp`).
   *
   * Existe porque `auditMcpToolCall` grava os args em `api_audit_log.metadata` e
   * só redige um punhado de chaves conhecidas (token, senha…). Uma tool cujos
   * args carregam PII por DESENHO — os valores de filtro de uma consulta a banco
   * externo, por exemplo — precisa tirá-los por conta própria: o valor filtrado
   * é o dado do cliente, e log é lugar de metadado, não de conteúdo.
   */
  redigirParaAuditoria?: (args: Record<string, unknown>) => Record<string, unknown>;
  /**
   * ESCRITA DELEGADA AO CONTATO (servidores MCP por agente, migration 9095).
   *
   * Só uma remota de servidor `oauth_por_contato`, com `escrita_delegada`
   * ligada no cadastro, marcada `escrita` pelo admin em `tool_ids` E montada com
   * o token do CONTATO DO TURNO recebe isto (`definirFerramentasDoServidorDoAgente`).
   * A ponte (`lib/ai/runtime/tools.ts`) então não aplica a recusa
   * `escrita_sem_escopo_do_turno`: a escrita acontece na conta do terceiro com a
   * credencial que o próprio contato autorizou, e não alcança registro nenhum do
   * CRM. Auditoria, papel e escopo continuam valendo. Nenhuma tool compilada
   * declara isto.
   */
  escritaDelegadaAoContato?: true;
  /**
   * A ferramenta é de um SERVIDOR MCP EXTERNO (#4445) — e de qual conexão.
   *
   * A marca existe para a ponte (`lib/ai/runtime/tools.ts`) saber duas coisas
   * que nenhuma outra ferramenta precisa saber:
   *
   * 1. a escrita dela acontece NO SISTEMA DO TERCEIRO, não em registro do CRM:
   *    por isso ela não passa pela conferência `escritaCabeNoTurno` (que existe
   *    para impedir escrita em registro de OUTRO cliente do CRM) e não entra no
   *    escopo de funil;
   * 2. rodar durante o atendimento exige LIBERAÇÃO EXPLÍCITA — `escritaLiberada`
   *    abaixo, lida de `organizations.settings.mcp_externo_escrita` para ESTA
   *    conexão (`lib/mcp/servidor-externo/escrita-liberada.ts`). Sem liberação, a
   *    chamada volta ao modelo como recusa nomeada `escrita_nao_liberada`, e não
   *    como erro genérico de escopo.
   *
   * A `conexao` é o que vai para a auditoria (`metadata.conexao`) e para a
   * mensagem da recusa: `compartilhado` para o servidor da organização, o id do
   * servidor para os servidores do agente. Nenhuma tool compilada declara isto.
   */
  remotoExterno?: {
    conexao: string;
    /** `true` só quando a configuração da organização liberou ESTE nome nesta conexão. */
    escritaLiberada: boolean;
    /** Leitura que o administrador marcou como "Resposta pronta" (`servidor-externo/ids.ts`). */
    respostaPronta?: true;
  };
  /**
   * O que a tool DECLARA quando a resposta é um vazio que NÃO é sucesso.
   *
   * Uma busca que não acha nada TERMINOU bem: não houve erro, houve ausência —
   * e as duas coisas ficavam idênticas para a auditoria, que só via a chamada
   * completar e gravava `success: true`. O painel de capacidades lia `falhas: 0`
   * ("nenhuma falha") enquanto o agente nunca achava um produto: a mentira não
   * estava no número, estava no número não existir (issue #484).
   *
   * Devolver o motivo aqui é o que separa "não achei" de "falhei": quem lê este
   * campo é a auditoria em `lib/ai/runtime/tools.ts`, e o motivo desce para
   * `api_audit_log.metadata.motivo`, de onde a próxima contagem de "não achei"
   * por loja e por termo vai poder ler.
   *
   * AUSENTE = todo vazio continua sucesso, exatamente como antes. É por tool de
   * propósito: agenda sem compromissos numa janela é uma RESPOSTA ("não tem nada
   * nesse período"), não uma falha — marcar todo vazio de toda tool
   * transformaria comportamento normal em alarme.
   */
  motivoDoVazio?: (resultado: unknown) => string | null;
  /**
   * O que a tool DECLARA como o "termo" desta chamada — o que a pessoa escreveu
   * na busca, para o painel poder contar "não achei" POR TERMO e não só
   * "falhou".
   *
   * Sem isto o termo só existe dentro de `metadata.args`, cujo nome do campo é
   * de cada tool (`args.termo` numa, `args.query` ou um filtro redigido noutra):
   * a contagem no banco teria de gravar o nome do argumento de UMA tool dentro
   * do SQL. Declarar aqui deixa a auditoria subir o termo para um campo próprio
   * — `metadata.termo` — que a leitura por termo lê sem conhecer tool nenhuma.
   *
   * Devolver `null` (ou não declarar) = a chamada não tem termo a contar. O
   * termo é do cliente e o audit já grava os args; isto não abre dado novo, só
   * dá ao leitor uma chave estável.
   */
  termoBuscado?: (input: z.infer<z.ZodObject<TInput>>) => string | null;
  handler: (input: z.infer<z.ZodObject<TInput>>, ctx: McpContext) => Promise<unknown>;
}
