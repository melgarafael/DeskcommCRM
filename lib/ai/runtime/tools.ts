/**
 * In-process MCP-tool bridge for the agent runtime (S-13.08).
 *
 * The agent runtime does NOT round-trip through `/api/mcp`; instead it pulls
 * tool definitions from the same catalog (`lib/mcp/tools/index.ts`) and wraps
 * each as an AI SDK `Tool`. Audit, role/scope checks, and PII redaction stay
 * identical because we reuse `auditMcpToolCall` and `ensureRole/ensureScope`.
 *
 * The handoff tool (`crm_request_human_handoff`) is special: when the agent
 * calls it, the runtime needs to know mid-flight so it can short-circuit the
 * loop. We wrap that tool's execute to publish a one-shot signal via
 * `runtimeHandoffSignal`, which `runAgent` checks after each step.
 */
import { tool, type Tool } from "ai";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

import { auditMcpToolCall } from "@/lib/mcp/audit";
import { McpAuthError, ensureRole, ensureScope } from "@/lib/mcp/auth";
import type { McpAuthResult } from "@/lib/mcp/auth";
import { recusaDaChamada, rotuloDaRecusa } from "@/lib/mcp/desfecho-da-chamada";
import { logger } from "@/lib/logger";
import { allTools, getToolByName } from "@/lib/mcp/tools";
import {
  definirFerramentasDoServidorDoAgente,
  definirFerramentasRemotas,
  ferramentaDeSolicitarAcesso,
} from "@/lib/mcp/tools/externo";
import { definirFerramentasHttp } from "@/lib/external-http-tools/ferramentas";
import { escolhasHttpExternas } from "@/lib/external-http-tools/ids";
import type { DefinicaoFerramentaHttp } from "@/lib/external-http-tools/tipos";
import type { ServidorMcpExternoMontado } from "@/lib/mcp/servidor-externo/carregar";
import type { ServidorDoAgenteNoTurno } from "@/lib/mcp/servidor-externo/do-agente/carregar";
import { escolhasDoServidor, escolhasRemotas } from "@/lib/mcp/servidor-externo/ids";
import { marcarLeituraRemota } from "@/lib/mcp/servidor-externo/leitura-remota";
import { resumirArgumentosDaEscrita } from "@/lib/mcp/servidor-externo/auditoria-da-escrita";
import { recusaDaEscritaNaoLiberada } from "@/lib/mcp/servidor-externo/escrita-liberada";
import { catalogEntry, deCapacidadeDesligada, deModuloDesligado } from "@/lib/mcp/tools/catalog";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import { higienizarUuidsDeAterro } from "@/lib/mcp/uuid-de-aterro";
import { higienizarEmailsDeAterro } from "@/lib/mcp/email-de-aterro";
import { recusaDeCapacidadeParaOModelo } from "@/lib/mcp/recusa-para-o-modelo";
import { tamanhoDoResultado } from "@/lib/mcp/resultado-bytes";
import { abreAvisoDeBuscaVazia, buscaVaziaAVisar } from "@/lib/ai/agents/aviso-de-busca-vazia";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";
import { resolveActiveLeadForContact, type LeadCandidate } from "@/lib/leads/active-lead";
import { completarDestinoDoNegocio } from "@/lib/external-db/receitas/destino-pela-referencia";
import { podeChamarFerramenta, recusaParaOModelo } from "@/lib/leads/escopo-de-funil";
import { escritaCabeNoTurno } from "./escopo-das-escritas";
import type { DesfechoDaEscrita, EfeitoDasEscrituras } from "./efeito-das-escritas";
import { ESCRITAS_DE_AGENDAMENTO } from "./recibos-de-agendamento";
import {
  chaveDaEscritaDoNegocio,
  criarFilaDeEscritasDoNegocio,
  EscritaDoNegocioSemDesfechoError,
  PRAZO_ESCRITA_NEGOCIO_MS,
} from "./escritas-do-negocio";
import { guardServiceEffect } from "@/lib/atendimento/fronteira-server";
import {
  FERRAMENTA_DA_FICHA,
  conjuntoComAFichaDaIA,
  descricaoDaFicha,
} from "@/lib/agent-engine/agent/ficha-que-a-ia-preenche";
import type { CustomFieldDef } from "@/lib/schemas/settings";

export interface RuntimeHandoffSignal {
  triggered: boolean;
  reason?: string;
  urgency?: string;
}

export interface PickToolsInput {
  supabase: SupabaseClient;
  ctx: McpContext;
  auth: McpAuthResult;
  toolIds: string[];
  handoffToolEnabled: boolean;
  proposalAiDraftEnabled?: boolean;
  /**
   * Funis em que ESTE agente pode escrever (`ai_agent_versions.pipeline_ids`).
   *
   * `?? []` no chamador, e vazio significa NENHUM: o clone que ainda não aplicou
   * a migration 0125 nasce fechado, pela mesma razão de `operator_tool_ids` — a
   * direção segura é agir de menos.
   */
  pipelineIds?: readonly string[];
  /**
   * Módulos opcionais LIGADOS na instalação (`modulosLigados()`). Ausente vale
   * como nenhum: capacidade de módulo não entra no turno sem que o chamador
   * tenha perguntado — a direção segura, como a de `pipelineIds`.
   */
  modulosLigados?: readonly ModuloOpcional[];
  /**
   * Capacidades que a ORGANIZAÇÃO ligou (`capacidadesDaOrganizacao()`). Ausente
   * vale como nenhuma, pela mesma razão de `modulosLigados`.
   */
  capacidadesLigadas?: readonly CapacidadeDaOrganizacao[];
  /**
   * Os campos do funil que o dono marcou "A IA preenche este campo" (#5317).
   *
   * Já carregados pelo chamador (`carregarCamposDaFichaDoTurno`) porque este
   * montador é SÍNCRONO e descobrir funil é ida ao banco. Ausente/vazio = opção
   * desligada, e aí nada muda: nem o conjunto, nem a descrição.
   */
  camposQueAIAPreenche?: readonly CustomFieldDef[];
  /** Mutable signal — runtime checks after each step. */
  handoffSignal: RuntimeHandoffSignal;
  /**
   * O CONTATO que este turno atende, quando o turno é de uma conversa.
   *
   * No motor do agente, "lead" é o CONTATO (`job.contact_id`), e é esse id que o
   * modelo vê rotulado como lead. As ferramentas do catálogo chamam de
   * `lead_id` o NEGÓCIO (`crm_leads.id`). Medido em produção: o assistente
   * fechou um pedido e chamou `crm_update_lead` duas vezes com o id do contato
   * — as duas recusadas, e o pedido confirmado ficou sem valor. Com o contato
   * do turno à mão, esse id é traduzido para o negócio aberto dele.
   */
  contatoDoTurno?: string;
  /**
   * Servidor MCP externo REGISTRADO pela instalação, já com as ferramentas que
   * ele anunciou (#2147).
   *
   * Ausente = não existe servidor: o catálogo compilado continua sendo a
   * única fonte de tool do turno, sem nenhuma chamada de rede. Quem monta é
   * `carregarServidorMcpExternoDoTurno`, ANTES daqui — descobrir é rede e este montador
   * é síncrono.
   */
  servidorMcpExterno?: ServidorMcpExternoMontado;
  /**
   * Servidores MCP DO AGENTE já carregados para este turno (migration 9095),
   * por `carregarServidoresDoAgenteNoTurno`. Ausente/vazio = nenhum.
   */
  servidoresDoAgente?: readonly ServidorDoAgenteNoTurno[];
  /**
   * Ferramentas externas HTTP (#2486) já carregadas para a organização por
   * `carregarFerramentasHttpDoTurno`. Ausente/vazio = nenhuma.
   */
  ferramentasHttp?: readonly DefinicaoFerramentaHttp[];
  /**
   * Junta de TESTE para o stub HTTP em `127.0.0.1`: em produção ninguém passa
   * isto e a saída usa a guarda anti-SSRF de `lib/automation/outbound-ip.ts`.
   */
  ferramentasHttpFetch?: typeof fetch;
  /**
   * Coletor: recebe o nome de cada remota MONTADA como LEITURA
   * (`category: "read"`) — do `servidorMcpExterno` da organização
   * (`definirFerramentasRemotas`) e dos servidores MCP DO AGENTE
   * (`definirFerramentasDoServidorDoAgente`, #4881). Quem passa é o turno, que
   * registra o resultado delas como evidência da conferência de promessa. É o
   * MESMO coletor e a MESMA evidência (`servidor_externo`) para os dois: quem
   * lê a agenda do cliente pelo ERP da empresa e quem a lê pelo servidor do
   * agente `oauth_por_contato` relatam um fato consultado, não uma promessa.
   * Ausente = ninguém pergunta.
   */
  leiturasRemotas?: Set<string>;
  /**
   * Só monta remota que montou como LEITURA (as duas metades: marca `leitura`
   * em `tool_ids` E `readOnlyHint` do servidor). É a mão do Operador no modo
   * assistido: a marca no id sozinha é escolha de configuração, e o assistido
   * promete que nada sai sem aprovação. Ausente = como sempre.
   */
  remotasSoLeitura?: boolean;
  /**
   * O PREDICADO ÚNICO do efeito deste turno (#3333) — ver
   * `lib/ai/runtime/efeito-das-escritas.ts`.
   *
   * Esta ponte é o ÚNICO ponto que sabe o desfecho de uma escrita (ela decide o `success`
   * do audit depois do escopo de contato, do negócio do turno, do escopo de funil, da
   * recusa do handler e da escrita sem desfecho). Por isso é ELA que responde à pergunta
   * "esta ação já produziu efeito?", uma vez por saída, em vez de cada call site
   * reimplementar "deu certo?".
   *
   * Ausente = ninguém pergunta: um chamador que não conhece o campo simplesmente não
   * registra desfecho. A direção segura aqui é NÃO registrar — o que desarma um gate,
   * nunca libera uma escrita.
   */
  efeitos?: EfeitoDasEscrituras;
}

/**
 * `lead_id` que é o id do CONTATO do turno → o negócio ABERTO desse contato.
 *
 * Só o contato do turno, e só quando o negócio aberto é um só: com dois
 * abertos a escolha não é do runtime e o id segue como veio, para a recusa de
 * sempre. Quem recusa é o guarda abaixo, não `resolveActiveLeadForContact` —
 * ela só chama de ambíguo o EMPATE de atividade; fora dele, escolhe o mais
 * recente, e uma escrita (valor, ganho/perdido) cairia num cartão por palpite.
 * Falha de leitura também devolve o id intacto.
 */
export async function leadIdDoContatoDoTurno(
  supabase: SupabaseClient,
  organizationId: string,
  contatoDoTurno: string | undefined,
  leadId: unknown,
): Promise<string | null> {
  if (!contatoDoTurno || leadId !== contatoDoTurno) return null;
  const { data, error } = await supabase
    .from("crm_leads")
    .select("id, organization_id, pipeline_id, status, last_activity_at, created_at")
    .eq("organization_id", organizationId)
    .eq("contact_id", contatoDoTurno);
  if (error) return null;
  const candidatos = (data ?? []) as LeadCandidate[];
  if (candidatos.filter((l) => l.status === "open").length !== 1) return null;
  const r = resolveActiveLeadForContact(candidatos);
  return r.routed ? r.leadId : null;
}

/**
 * Uma ESCRITA do agente numa conversa só mira um negócio DO CONTATO desta
 * conversa.
 *
 * `leadIdDoContatoDoTurno`, logo acima, conserta a confusão contato × negócio.
 * Ficavam dois casos de fora, e o segundo é o que faz dano calado:
 *
 *  1. o id INVENTADO. Medido em produção (2026-09-15): o assistente ouviu "sim,
 *     já tenho os textos", chamou `crm_update_lead` com a chave certa e um
 *     `lead_id` que não existe em lugar nenhum. O escopo recusou, e a
 *     resposta do cliente se perdeu.
 *  2. o id REAL de OUTRO cliente, no mesmo funil. O escopo aprova (o funil é
 *     do agente), a escrita acontece, a auditoria grava sucesso — e o dado de
 *     um cliente vai para a ficha de outro, sem erro para ninguém investigar.
 *
 * A regra segue a de `leadIdDoContatoDoTurno`: o runtime não escolhe por
 * palpite. Um negócio deste contato segue como veio; fora dele, só se troca
 * quando o contato tem UM negócio aberto; com nenhum ou vários, recusa com o
 * motivo, em texto, para o modelo seguir a conversa.
 */
export async function negocioDaEscritaDoTurno(
  supabase: SupabaseClient,
  organizationId: string,
  contatoDoTurno: string,
  leadId: string,
): Promise<
  | { ok: true; leadId: string; trocado: boolean }
  | { ok: false; motivo: "indisponivel" | "sem_negocio" | "negocio_ambiguo"; mensagem: string }
> {
  const { data, error } = await supabase
    .from("crm_leads")
    .select("id, status")
    .eq("organization_id", organizationId)
    .eq("contact_id", contatoDoTurno);
  if (error) {
    // Falha de leitura nunca vira "não é seu negócio": o modelo leria como
    // veredito e pararia de tentar. Mesma disciplina do escopo de funil.
    return {
      ok: false,
      motivo: "indisponivel",
      mensagem: "não consegui conferir o negócio desta conversa agora; tente de novo.",
    };
  }
  const negocios = (data ?? []) as Array<{ id: string; status: string }>;
  if (negocios.some((n) => n.id === leadId)) return { ok: true, leadId, trocado: false };
  const abertos = negocios.filter((n) => n.status === "open");
  if (abertos.length === 1) return { ok: true, leadId: abertos[0]!.id, trocado: true };
  if (abertos.length === 0) {
    return {
      ok: false,
      motivo: "sem_negocio",
      mensagem: "esta pessoa ainda não tem um negócio aberto — siga a conversa normalmente.",
    };
  }
  return {
    ok: false,
    motivo: "negocio_ambiguo",
    mensagem:
      "esta pessoa tem mais de um negócio aberto e o id enviado não é de nenhum deles — " +
      "siga a conversa e deixe que alguém da equipe registre.",
  };
}

const HANDOFF_TOOL_NAME = "crm_request_human_handoff";
const DRAFT_PROPOSAL_TOOL_NAME = "crm_draft_proposal";
const PREPARAR_PROPOSTA_TOOL_NAME = "crm_preparar_proposta";

export function shapeToZodObject(shape: Record<string, z.ZodTypeAny>): z.ZodTypeAny {
  // The MCP tool inputSchema is a Zod *raw shape* (object of zod types).
  //
  // Shape VAZIO vira registro livre, e não `z.object({})`: um servidor MCP
  // externo pode anunciar ferramenta sem `properties` (#2147), e `z.object({})`
  // faria o Zod DESCARTAR todo argumento antes do handler ver — a chamada
  // sairia vazia para o ERP, sem erro em lugar nenhum. Nenhuma tool compilada
  // tem shape vazio, então isto só muda o que é novo.
  if (Object.keys(shape).length === 0) return z.record(z.string(), z.unknown());
  return z.object(shape);
}

function wrapMcpTool(
  def: McpToolDefinition,
  input: PickToolsInput,
  executarEscrita: ReturnType<typeof criarFilaDeEscritasDoNegocio>,
): Tool {
  const inputSchema = shapeToZodObject(def.inputSchema as Record<string, z.ZodTypeAny>);

  // ── A RESPOSTA ÚNICA PARA "ESTA AÇÃO JÁ PRODUZIU EFEITO?" (#3333) ────────
  //
  // Toda saída desta ponte que ENCERRA uma escrita passa por aqui, com o MESMO
  // desfecho que já vai para o `api_audit_log`: o efeito não é uma segunda
  // opinião sobre "deu certo?", é a que já existe, publicada para quem produz a
  // fala (`guardrails/before-send.ts`, gate `registro_sem_efeito`).
  //
  // Leitura (`read`) não registra: ela não cria registro nenhum, e o predicado é
  // sobre o que passou a existir.
  const anotarEfeito = (desfecho: DesfechoDaEscrita): void => {
    if (def.category === "read") return;
    input.efeitos?.registrar(def.name, desfecho);
  };

  /**
   * A ESCRITA de servidor MCP externo (#4445) — a única que não grava registro
   * do CRM e a única que depende de liberação explícita para rodar no
   * atendimento. A leitura remota não entra: ela já é escopada pela identidade
   * do contato (`carregar.ts`).
   */
  const escritaRemota = def.remotoExterno !== undefined && def.category !== "read";

  return tool({
    // #5317: com campo marcado, a descrição da ferramenta da ficha DECLARA o
    // campo alvo (chave, tipo, opções, orientação). Sem campo marcado, a
    // descrição é a de hoje, byte a byte.
    description:
      def.name === FERRAMENTA_DA_FICHA
        ? def.description + descricaoDaFicha(input.camposQueAIAPreenche ?? [])
        : def.description,
    inputSchema,
    execute: async (args: unknown) => {
      const startedAt = Date.now();
      const geracaoDaAgenda = ESCRITAS_DE_AGENDAMENTO.has(def.name)
        ? input.efeitos?.iniciarAgendamento() : undefined;
      // ── O UUID QUE O MODELO INVENTA PARA "NÃO SEI" ────────────────────────
      //
      // Aqui, na fronteira, e não em cada handler. Medido em produção: um
      // agente mandou `owner_user_id: "00000000-…"` num campo OPCIONAL, o
      // `?? tipo.default_owner_user_id` do outro lado não caiu no default
      // porque o valor não era `undefined`, e a agenda de um usuário que não
      // existe voltou vazia. A paciente ficou sem consulta e a chamada está no
      // audit com `success: true` — não havia erro para investigar.
      //
      // O catálogo tem 28 campos de uuid que aceitam ausência, e todos vazavam
      // a mesma sentinela. Consertar por handler seria consertar por instância:
      // o 29º nasceria fora. Ver `lib/mcp/uuid-de-aterro.ts`.
      const higiene = higienizarUuidsDeAterro(
        def.inputSchema as Record<string, z.ZodTypeAny>,
        (args ?? {}) as Record<string, unknown>,
      );
      // O irmão do uuid (#6253): um `@example.com` num campo opcional é o "não
      // sei" do modelo, e a recusa `convidado_fora_da_equipe` que ele compra
      // antes de reservar fecha o turno sem marcar nada. Ver
      // `lib/mcp/email-de-aterro.ts`.
      const higieneEmail = higienizarEmailsDeAterro(
        def.inputSchema as Record<string, z.ZodTypeAny>,
        higiene.limpos,
      );
      const argsRecord = higieneEmail.limpos;
      if ("lead_id" in argsRecord) {
        const traduzido = await leadIdDoContatoDoTurno(
          input.supabase,
          input.ctx.organizationId,
          input.contatoDoTurno,
          argsRecord.lead_id,
        );
        if (traduzido) {
          logger.info("lead_id era o contato do turno — traduzido para o negócio aberto", {
            tool: def.name,
          });
          argsRecord.lead_id = traduzido;
        }
      }
      // O que vai ao audit não é necessariamente o que vai ao handler: a tool
      // pode declarar como tirar PII dos args (ex.: valores de filtro).
      //
      // Na ESCRITA de servidor MCP externo (#4445) quem manda é o resumo: o
      // argumento é o que o cliente ditou na conversa (nome, documento,
      // endereço) e a chave pode ter qualquer nome — o `redactArgs` do audit só
      // protege um punhado de nomes conhecidos. Vai FORMA (campo, tipo, tamanho,
      // identificador curto), nunca o payload inteiro.
      const argsAudit = def.redigirParaAuditoria
        ? def.redigirParaAuditoria(argsRecord)
        : def.remotoExterno && def.category !== "read"
          ? resumirArgumentosDaEscrita(argsRecord)
          : argsRecord;
      // A conexão do servidor externo (#4445) — em toda saída do audit desta
      // chamada, inclusive nas recusas: `metadata.conexao` é o que diz de qual
      // sistema de fora veio a escrita (nome igual em duas conexões não é a
      // mesma coisa).
      const desfechoExterno = (desfecho: "ok" | "negado" | "erro_externo") =>
        def.remotoExterno === undefined ? {} : { desfecho, conexao: def.remotoExterno.conexao };
      if (higiene.descartados.length > 0) {
        // Não é cosmético: sem esta linha o defeito passa a se curar em
        // silêncio e ninguém descobre que um modelo faz isso o tempo todo.
        logger.info("uuid de aterro descartado do payload da tool", {
          tool: def.name,
          campos: higiene.descartados.join(","),
        });
      }
      if (higieneEmail.descartados.length > 0) {
        logger.info("e-mail de aterro descartado do payload da tool", {
          tool: def.name,
          campos: higieneEmail.descartados.join(","),
        });
      }
      // O registro de uma criação de negócio que seguiu sem item conferido
      // (#4763, item 2): vira o `motivo` da auditoria desta chamada.
      let motivoDoNegocioAMao: string | null = null;
      try {
        ensureScope(input.auth.scopes, def.requiresScope);
        ensureRole(input.auth.role, def.requiresRole);

        // ── A LIBERAÇÃO EXPLÍCITA DA ESCRITA REMOTA (#4445) ──────────────────
        //
        // Durante o atendimento, ferramenta de ESCRITA de servidor MCP externo
        // só roda quando a organização a liberou POR NOME e POR CONEXÃO
        // (`organizations.settings.mcp_externo_escrita`, lida por
        // `escrita-liberada.ts`). A lista é explícita: curinga não é expandido —
        // ele cai fora na leitura, e o nome que ele pretendia liberar continua
        // recusado aqui.
        //
        // A recusa é NOMEADA (`escrita_nao_liberada`, com ferramenta e conexão
        // na mensagem) e sobe para o modelo como texto, não como exceção: ele
        // aprende que a ação depende de configuração e segue a conversa, em vez
        // de repetir a chamada ou inventar que reservou.
        //
        // A escrita DELEGADA ao contato fica de fora: ela não usa a chave da
        // empresa, e sim o token do próprio contato, concedido por ele no
        // step-up (`do-agente/`). Quem consente ali é o dono da conta no
        // terceiro, não a lista da organização.
        if (
          input.contatoDoTurno &&
          escritaRemota &&
          def.escritaDelegadaAoContato !== true &&
          def.remotoExterno?.escritaLiberada !== true
        ) {
          void auditMcpToolCall({
            ctx: input.ctx,
            toolName: def.name,
            args: argsAudit,
            durationMs: Date.now() - startedAt,
            success: false,
            errorMessage: `contato_da_conversa:escrita_nao_liberada`,
            motivo: "escrita_nao_liberada",
            ...desfechoExterno("negado"),
          });
          anotarEfeito("falhou");
          return recusaDaEscritaNaoLiberada(def.name, def.remotoExterno?.conexao ?? "desconhecida");
        }

        // Spec 25 (R5c): o agente pode abrir o negócio de um item do banco externo
        // passando só a referência — o funil e a etapa saem da receita (sem referência
        // nada muda: o handler recusa a ausência). Completado
        // AQUI, antes do escopo de funil logo abaixo: a guarda julga o funil que vai
        // ser escrito, e com o argumento ausente ela recusaria sempre.
        //
        // #4763, item 2: a guarda roda em TODA criação que tenha algo a
        // conferir — com a referência, ou com o par funil+etapa à mão. Com o
        // funil à mão e sem referência era aqui que o item deixava de ser
        // olhado — a chamada passava direto para o escopo de funil, e o negócio
        // "Casa com piscina — AU-9999" nasceu de um item que não existe. Quem
        // decide se o funil exige a referência é a guarda (destino de receita
        // ativa, num turno de conversa).
        //
        // Funil SEM etapa não entra: a guarda só devolveria a recusa de ensino
        // (`funil_e_etapa_juntos`), que é do handler — antecipá-la aqui pula a
        // ordem do wrap (escopo de escrita antes do handler) e o erro sai de um
        // lugar que não valida o pedido.
        const temReferencia = typeof argsRecord.referencia_externa === "string";
        const temParDeFunil =
          typeof argsRecord.pipeline_id === "string" && argsRecord.pipeline_id !== "" &&
          typeof argsRecord.stage_id === "string" && argsRecord.stage_id !== "";
        if (def.name === "crm_create_lead" && (temReferencia || temParDeFunil)) {
          const completo = await completarDestinoDoNegocio(
            input.supabase,
            input.ctx.organizationId,
            argsRecord,
            { turnoComContato: !!input.contatoDoTurno },
          );
          if (!completo.ok) {
            void auditMcpToolCall({
              ctx: input.ctx,
              toolName: def.name,
              args: argsAudit,
              durationMs: Date.now() - startedAt,
              success: false,
              errorMessage: `destino_do_interesse:${String(completo.resposta.erro)}`,
            });
            anotarEfeito("falhou");
            return completo.resposta;
          }
          if (completo.declaracao !== undefined) motivoDoNegocioAMao = completo.declaracao;
        }

        // ── DE QUEM É O REGISTRO QUE ESTA ESCRITA ALCANÇA — do contato do turno
        //
        // `write` E `handoff`: a passagem também age sobre uma conversa. A regra
        // e o mapa campo → dono moram em `escopo-das-escritas.ts`; o `lead_id`
        // segue com a guarda logo abaixo. Sem contato do turno, nada muda.
        //
        // A escrita de servidor MCP EXTERNO fica FORA desta conferência (#4445):
        // ela não grava registro do CRM — acontece no sistema do terceiro, com a
        // identidade e a chave daquele sistema. Quem a governa é a liberação
        // explícita logo acima (e, no caso delegado, o token do próprio contato).
        if (
          input.contatoDoTurno &&
          def.category !== "read" &&
          def.escritaDelegadaAoContato !== true &&
          def.remotoExterno === undefined
        ) {
          const escopo = await escritaCabeNoTurno(
            input.supabase,
            input.ctx.organizationId,
            input.contatoDoTurno,
            def.name,
            argsRecord,
          );
          if (!escopo.permitido) {
            void auditMcpToolCall({
              ctx: input.ctx,
              toolName: def.name,
              args: argsAudit,
              durationMs: Date.now() - startedAt,
              success: false,
              errorMessage: `contato_da_conversa:${escopo.motivo}`,
            });
            anotarEfeito("falhou");
            return escopo;
          }
        }

        // ── DE QUE NEGÓCIO É ESTA ESCRITA — do contato da conversa ──────────
        //
        // Só ESCRITA (`write` e `handoff`): `crm_list_followups`, `crm_list_appointments` e irmãs têm
        // `lead_id` e são leituras; trocar ali faria o modelo perguntar por um
        // negócio e receber outro. Só com contato do turno — que o turno de
        // atendimento E o do Operador recebem (`operator-turn.ts` passa
        // `contactId: job.contact_id`): a rota HTTP e as automações seguem com o
        // `lead_id` de quem chamou. Antes do escopo, para o escopo julgar o
        // negócio que de fato vai ser escrito.
        //
        // A LEITURA não traduz — ela ESCOPA, e o faz no handler, com o
        // `ctx.contatoDoTurno` que passamos na chamada abaixo (#2158): trocar o
        // id mudaria a pergunta do modelo, escopar muda só quem a resposta
        // alcança. Quem recebe identificador de contato e é do turno segue
        // abrindo; quem é de outro cliente é recusado com o motivo em texto.
        if (
          input.contatoDoTurno &&
          def.category !== "read" &&
          // `lead_id` de ferramenta remota é id DO SISTEMA DE FORA (#4445), não
          // uuid de `crm_leads`: traduzir ali trocaria o argumento do terceiro
          // por um negócio do CRM — ou recusaria a escrita por um id que nunca
          // foi do CRM.
          def.remotoExterno === undefined &&
          typeof argsRecord.lead_id === "string"
        ) {
          const alvo = await negocioDaEscritaDoTurno(
            input.supabase,
            input.ctx.organizationId,
            input.contatoDoTurno,
            argsRecord.lead_id,
          );
          if (!alvo.ok) {
            void auditMcpToolCall({
              ctx: input.ctx,
              toolName: def.name,
              args: argsAudit,
              durationMs: Date.now() - startedAt,
              success: false,
              errorMessage: `negocio_da_conversa:${alvo.motivo}`,
            });
            anotarEfeito("falhou");
            return { permitido: false, motivo: alvo.motivo, mensagem: alvo.mensagem };
          }
          if (alvo.trocado) {
            // Não é cosmético: é a única forma de saber que o modelo chuta, e
            // com que frequência.
            logger.info("lead_id fora do contato do turno — trocado pelo negócio aberto dele", {
              tool: def.name,
            });
            argsRecord.lead_id = alvo.leadId;
          }
        }

        // ── ESCOPO DE FUNIL (spec 17 passo 3) ────────────────────────────────
        //
        // Aqui, e não dentro de cada handler: `moveLeadHandler` e irmãos servem
        // o agente, a rota HTTP sob sessão E as automações. Um gate lá dentro
        // cobraria de uma regra de automação cujo funil foi escolhido por um
        // humano de propósito, e de um atendente fazendo o trabalho dele.
        //
        // Este ponto sabe que quem age é o AGENTE — é o que torna a restrição
        // aplicável sem atingir quem não deve ser atingido.
        const veredito = await podeChamarFerramenta({
          ferramenta: def.name,
          argumentos: argsRecord,
          escopo: input.pipelineIds,
          // A escrita delegada ao contato age na conta DELE no terceiro, não em
          // negócio do CRM: não há funil a escopar (e ela nunca é classificada
          // em `ALVO_DE_FUNIL`, que a recusaria por vacuidade).
          ehEscrita:
            def.category === "write" &&
            def.escritaDelegadaAoContato !== true &&
            def.remotoExterno === undefined,
          resolvePipelineDoLead: async (leadId) => {
            const { data, error } = await input.supabase
              .from("crm_leads")
              .select("pipeline_id")
              .eq("organization_id", input.ctx.organizationId)
              .eq("id", leadId)
              .maybeSingle();
            // `throw` e não `null`: erro de consulta precisa virar
            // `indisponivel` lá dentro, nunca "fora do escopo". Traduzir falha
            // de banco em recusa de permissão ensinaria ao modelo que o card
            // não é dele, e ele pararia de tentar para sempre.
            if (error) throw new Error(error.message);
            return (data as { pipeline_id: string } | null)?.pipeline_id ?? null;
          },
          /**
           * O negócio ABERTO de um contato — para `funil_vem_do_contato`.
           *
           * A agenda opera por CONTATO (quem é atendido), não por lead. Sem este
           * resolvedor, `crm_book_appointment` só poderia ser `sem_funil` e o escopo
           * não valeria para ela em caso nenhum.
           *
           * ⚠️ A DECISÃO de qual negócio é do contato NÃO nasce aqui: é de
           * `resolveActiveLeadForContact`, a MESMA que o roteamento de atividade usa.
           * Reimplementar "qual negócio da pessoa está em jogo" faria o escopo e a
           * timeline discordarem sobre o mesmo cliente.
           */
          resolveLeadDoContato: async (contactId) => {
            const { data, error } = await input.supabase
              .from("crm_leads")
              .select("id, organization_id, pipeline_id, status, last_activity_at, created_at")
              .eq("organization_id", input.ctx.organizationId)
              .eq("contact_id", contactId);
            // `throw` e não desfecho: erro de consulta vira `indisponivel` lá dentro,
            // nunca "fora do escopo" — a mesma razão do irmão acima.
            if (error) throw new Error(error.message);

            const r = resolveActiveLeadForContact((data ?? []) as LeadCandidate[]);
            if (r.routed) return { tipo: "lead" as const, leadId: r.leadId };
            return r.reason === "ambiguous_open_leads"
              ? { tipo: "ambiguo" as const, quantos: r.candidateIds.length }
              : { tipo: "sem_lead" as const };
          },
          /** O negócio GRAVADO na tarefa — para `funil_vem_da_tarefa`. */
          resolveLeadDaTarefa: async (taskId) => {
            const { data, error } = await input.supabase
              .from("crm_tasks")
              .select("lead_id")
              .eq("organization_id", input.ctx.organizationId)
              .eq("id", taskId)
              .maybeSingle();
            if (error) throw new Error(error.message);
            if (!data) return null;
            return { leadId: (data as { lead_id: string | null }).lead_id ?? null };
          },
        });

        if (!veredito.permitido) {
          const explicacao = recusaParaOModelo(veredito) ?? "ação não permitida.";
          void auditMcpToolCall({
            ctx: input.ctx,
            toolName: def.name,
            args: argsAudit,
            durationMs: Date.now() - startedAt,
            success: false,
            errorMessage: `escopo_de_funil:${veredito.motivo}`,
          });
          // Devolve TEXTO em vez de lançar: o modelo lê, entende por que foi
          // recusado e segue a conversa. Uma exceção viraria erro de execução e
          // o turno morreria — para o cliente, o assistente teria emudecido.
          anotarEfeito("falhou");
          return { permitido: false, motivo: veredito.motivo, mensagem: explicacao };
        }

        // O contato do turno como CONTEXTO ao lado de `ctx.organizationId`, e
        // não como argumento que o modelo escreve: é o handler que precisa
        // saber com quem a conversa está, e quem sabe é o runtime. Injetado
        // aqui, no único ponto que tem `input`, para valer para todo chamador
        // de `pickToolsFromMcp` — quem não tem contato de turno (rota HTTP,
        // MCP externo, agente sem conversa) continua com o ctx de antes (#2158).
        // Depois da tradução contato → negócio: ids diferentes podem mirar o mesmo card.
        // Aguarda TODAS as escritas do handler, inclusive atividade que troca updated_at.
        // A trava otimista nativa continua recusando interferência humana real.
        const result = await executarEscrita(
          chaveDaEscritaDoNegocio(input.ctx.organizationId, def, argsRecord),
          async () => {
            // O comando pode ter sido perdido enquanto esta escrita esperava na fila.
            // A guarda anterior à chamada não autoriza começar um handler depois disso.
            if (def.category === "write") await guardServiceEffect();
            return def.handler(
              argsRecord as never,
              {
                ...input.ctx,
                amigoAgentToolIds: input.toolIds,
                ...(input.contatoDoTurno ? { contatoDoTurno: input.contatoDoTurno } : {}),
              },
            );
          },
        );

        // Capture handoff signal so the runtime can short-circuit the loop.
        if (def.name === HANDOFF_TOOL_NAME) {
          input.handoffSignal.triggered = true;
          input.handoffSignal.reason = String(argsRecord.reason ?? "requested_human");
          input.handoffSignal.urgency = String(argsRecord.urgency ?? "normal");
        }

        // "Não achei" NÃO é sucesso (#484).
        //
        // A tool declara (`motivoDoVazio`) quando a resposta é um vazio: a busca
        // de produtos que não achou nada terminava bem e era auditada com
        // `success: true`, então o painel de capacidades contava `falhas: 0` —
        // "nenhuma falha" — enquanto o agente nunca achava um produto. O número
        // não mentia; ele não existia. Aqui o vazio declarado vira
        // `success: false` e o motivo sobe em `metadata.desfecho`/`metadata.motivo`,
        // que é o que separa "não achei" de "quebrou" no dado gravado.
        //
        // Só quem declara é afetado: sem `motivoDoVazio` nada muda.
        const motivoDoVazio = def.motivoDoVazio?.(result) ?? null;

        // O TERMO desta chamada, quando a tool declara um (#484, caminho 2).
        //
        // É o que deixa a leitura no painel contar "não achei POR TERMO" — a
        // lista de compras do dono da loja — em vez de só "falhou por tool". O
        // termo sobe mesmo quando a busca ACHOU: total × falhas por termo é o
        // sinal que separa "termo difícil" de "termo que não existe", e só as
        // falhas mostrariam o termo sem a régua dele. Sem `termoBuscado` nada
        // muda — a chave nem aparece no `metadata` (mesma disciplina do motivo).
        const termoBuscado = def.termoBuscado?.(argsRecord as never) ?? null;

        // Recusa devolvida PELO HANDLER também não é sucesso (#2158, #4342): a
        // ficha de outro cliente recusada em `crm_get_contact`, a escrita de
        // funil e QUALQUER tool que recuse no formato do catálogo
        // (`{ erro, mensagem }`) voltam no mesmo formato e entram no audit como
        // recusa — `success: false`, o CÓDIGO em `error`/`motivo` —, senão a
        // recusa some contada como acerto e o gate `registro_sem_efeito` lê
        // `produziu_efeito` numa chamada que não criou nada.
        //
        // A régua é UMA (`lib/mcp/desfecho-da-chamada.ts`), a mesma do traço e
        // da rota MCP externa: antes daqui, só `{ permitido: false }` era
        // reconhecido, e o formato real das tools passava por sucesso.
        const recusa = recusaDaChamada(result);
        if (recusa !== null) {
          void auditMcpToolCall({
            ctx: input.ctx,
            toolName: def.name,
            args: argsAudit,
            durationMs: Date.now() - startedAt,
            success: false,
            errorMessage: rotuloDaRecusa(recusa),
            desfecho: "recusa",
            ...(recusa.codigo === null ? {} : { motivo: recusa.codigo }),
          });
          anotarEfeito("falhou");
          return result;
        }

        void auditMcpToolCall({
          ctx: input.ctx,
          toolName: def.name,
          args: argsAudit,
          durationMs: Date.now() - startedAt,
          success: motivoDoVazio === null,
          resultBytes: tamanhoDoResultado(result),
          ...(motivoDoVazio === null
            ? desfechoExterno("ok")
            : { desfecho: "sem_resultado" as const, motivo: motivoDoVazio }),
          ...(termoBuscado === null ? {} : { termo: termoBuscado }),
          // #4763, item 2: o negócio que nasceu sem item conferido deixa o
          // registro na trilha. `success` continua verdadeiro — o negócio
          // existe; o que o motivo diz é que ele não veio de um item olhado.
          ...(motivoDoNegocioAMao === null || motivoDoVazio !== null
            ? {}
            : { motivo: motivoDoNegocioAMao }),
        });
        // O TERCEIRO caminho do #484: o vazio declarado também AVISA na Central.
        //
        // O audit (caminhos 1 e 2) guarda a falha e o termo, e nem quem opera o
        // agente nem o dono da loja leem audit log — o painel só é aberto por
        // quem já desconfia. Sem este aviso, "procurou e não achou" continuava
        // indistinguível de "não houve uso" fora do painel. Quem decide é
        // `buscaVaziaAVisar`: só o vazio DECLARADO (motivo) e COM termo, para
        // não transformar resposta vazia legítima em alarme. A gravação é
        // acessória e NUNCA lança — o turno do cliente segue.
        const vazioAVisar = buscaVaziaAVisar({ motivoDoVazio, termo: termoBuscado });
        if (vazioAVisar !== null) {
          void abreAvisoDeBuscaVazia(input.supabase, {
            organizationId: input.ctx.organizationId,
            requestId: input.ctx.requestId,
            toolName: def.name,
            capacidade: catalogEntry(def.name)?.rotulo ?? null,
            termo: vazioAVisar.termo,
          });
        }

        // O MESMO critério do audit: vazio declarado não é efeito (#484).
        anotarEfeito(motivoDoVazio === null ? "produziu_efeito" : "falhou");
        if (geracaoDaAgenda !== undefined && motivoDoVazio === null) {
          input.efeitos?.registrarRecibosDeAgendamento(geracaoDaAgenda, result);
        }
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : "unknown_error";
        void auditMcpToolCall({
          ctx: input.ctx,
          toolName: def.name,
          args: argsAudit,
          durationMs: Date.now() - startedAt,
          success: false,
          errorMessage: message,
          // O terceiro não respondeu, recusou ou estourou o tempo: `erro_externo`
          // é o desfecho que separa "o ERP falhou" de "a configuração recusou"
          // (`negado`) na trilha (#4445).
          ...desfechoExterno("erro_externo"),
        });
        // Escrita sem desfecho NÃO é falha: ninguém sabe se ela aconteceu. O predicado
        // guarda a diferença (`incerto`) porque o ensino do veto muda — em `falhou` a fala
        // pode dizer "não registrei"; em `incerto` ela não pode afirmar nem negar.
        anotarEfeito(err instanceof EscritaDoNegocioSemDesfechoError ? "incerto" : "falhou");
        if (err instanceof EscritaDoNegocioSemDesfechoError) {
          logger.error("escrita do negócio sem desfecho; novas escritas recusadas", {
            tool_name: def.name,
            organization_id: input.ctx.organizationId,
            request_id: input.ctx.requestId,
            prazo_ms: PRAZO_ESCRITA_NEGOCIO_MS,
          });
          return {
            error: message,
            resultado_incerto: true,
            mensagem: "Há uma escrita deste negócio ainda sem desfecho confirmado. Não confirme sucesso, não repita nem tente outra escrita: peça à equipe para conferir. A operação em andamento não foi cancelada.",
          };
        }
        // Recusa por papel/scope NAO e erro de execucao — e defeito de
        // configuracao: o humano ligou a capacidade na tela e ela nao existe na
        // pratica. Devolver so ao modelo faz a promessa quebrada sumir sem
        // alarme (o modelo le o erro, segue conversando, e ninguem fica
        // sabendo). Emite sinal proprio para que apareca na observabilidade.
        if (err instanceof McpAuthError) {
          logger.error("capacidade ligada na tela e inalcancavel em execucao", {
            tool_name: def.name,
            requires_role: def.requiresRole,
            requires_scope: def.requiresScope,
            actor_role: input.auth.role,
            organization_id: input.ctx.organizationId,
            request_id: input.ctx.requestId,
          });
        }
        // ⚠️ O QUE VOLTA AO MODELO NÃO É A MENSAGEM TÉCNICA quando a recusa é de
        // papel. Medido com LLM real: `Role 'agent' insufficient (required:
        // 'manager')` virou "SEU perfil atual é agent" na cara de quem perguntou
        // — o modelo não tinha como saber que o papel era DELE, não do leitor. A
        // mensagem original continua no log e na observabilidade acima, onde
        // serve; para o modelo vai uma instrução que já sabe o que é.
        if (err instanceof McpAuthError) {
          return { error: recusaDeCapacidadeParaOModelo(def.name) };
        }
        // A FALHA DO SISTEMA EXTERNO NÃO DERRUBA O ATENDIMENTO (#4445). O
        // texto que volta ao modelo diz o que aconteceu e proíbe a confirmação
        // inventada; o motivo técnico do terceiro (`Timeout of 15000ms
        // exceeded`, XML-RPC, 502) fica no audit e no log, onde serve para
        // investigar. Sem esta tradução o modelo leria um erro de infraestrutura
        // como resposta e poderia dizer ao cliente que a reserva está feita.
        if (escritaRemota) {
          return {
            error: "erro_externo",
            motivo: "erro_externo",
            mensagem:
              `o sistema externo não confirmou a ação de "${def.name}" (conexão "` +
              `${def.remotoExterno?.conexao ?? "desconhecida"}"). NÃO diga ao cliente que ela foi ` +
              "concluída. Avise que a equipe vai terminar esta etapa e siga a conversa com o que " +
              "não depende dela.",
          };
        }
        // Return error to the model rather than throwing — keeps the loop alive.
        return { error: message };
      }
    },
  });
}

export function pickToolsFromMcp(input: PickToolsInput): Record<string, Tool> {
  const result: Record<string, Tool> = {};
  const executarEscrita = criarFilaDeEscritasDoNegocio();

  // #5317: a opção não acrescenta ferramenta (#5456, item 3); o conjunto é o
  // mesmo, com ou sem campo marcado (ver `conjuntoComAFichaDaIA`).
  for (const id of conjuntoComAFichaDaIA(input.toolIds, input.camposQueAIAPreenche ?? [])) {
    const def = getToolByName(id);
    if (!def) continue;
    if (def.name === HANDOFF_TOOL_NAME && !input.handoffToolEnabled) continue;

    // Capacidade `apenasHumano` NÃO é montada no turno do agente.
    //
    // Medido com IA real: `crm_create_stage` aparecia no painel como "1
    // tentativa, 1 falha". O que acontecia: o dono liga na tela, a ponte monta
    // a tool, o modelo GASTA uma chamada, e só então o servidor recusa por
    // papel. A trava existia (requiresRole acima do papel do agente) mas só
    // agia DEPOIS da tentativa — o modelo aprendia o limite errando, e o painel
    // registrava falha onde não havia defeito.
    //
    // A marca era declaração sem efeito no runtime: eu a criei no catálogo e
    // não a apliquei aqui. Não montar é o que faz a declaração valer.
    if (catalogEntry(def.name)?.apenasHumano) continue;

    // Módulo opcional desligado nesta instalação (doc 37): a capacidade não
    // existe aqui, então nem chega ao modelo — mesmo que a versão publicada do
    // agente a tenha marcada de quando o módulo estava ligado.
    if (deModuloDesligado(def.name, input.modulosLigados ?? [])) continue;

    // Capacidade que a ORGANIZAÇÃO desligou: a ferramenta não é oferecida ao
    // modelo, mesmo marcada na versão do agente.
    if (deCapacidadeDesligada(def.name, input.capacidadesLigadas ?? [])) continue;

    // A chave da VERSÃO DO AGENTE manda nos dois sentidos: antes ela só
    // impedia o acréscimo automático, e a ferramenta vinda do pacote `vender`
    // passava com a chave desligada. Vale para o rascunho e para o preparo —
    // os dois andam juntos, nas mesmas condições.
    if (
      (def.name === DRAFT_PROPOSAL_TOOL_NAME || def.name === PREPARAR_PROPOSTA_TOOL_NAME) &&
      !input.proposalAiDraftEnabled
    )
      continue;

    result[def.name] = wrapMcpTool(def, input, executarEscrita);
  }

  // Auto-inject handoff tool when enabled even if not in tool_ids — Spec 10
  // §6 step 8 has it conditional on `handoff_tool_enabled` only.
  if (input.handoffToolEnabled && !result[HANDOFF_TOOL_NAME]) {
    const handoff = allTools.find((t) => t.name === HANDOFF_TOOL_NAME);
    if (handoff) {
      result[HANDOFF_TOOL_NAME] = wrapMcpTool(handoff, input, executarEscrita);
    }
  }

  // A ferramenta de rascunho entra sozinha quando a chave da versão está
  // ligada — o preparo vai junto, nas mesmas condições: sem ele o modelo não
  // tem como saber o que perguntar antes de rascunhar.
  if (input.proposalAiDraftEnabled) {
    for (const nome of [DRAFT_PROPOSAL_TOOL_NAME, PREPARAR_PROPOSTA_TOOL_NAME]) {
      if (deCapacidadeDesligada(nome, input.capacidadesLigadas ?? []) || result[nome]) continue;
      const tool = allTools.find((t) => t.name === nome);
      if (tool) {
        result[nome] = wrapMcpTool(tool, input, executarEscrita);
      }
    }
  }

  // ── Ferramentas externas HTTP da ORGANIZAÇÃO (#2486) ─────────────────────
  //
  // Mesma porta das remotas acima: passam por `wrapMcpTool`, então auditoria,
  // papel, escopo e erro em texto valem. A escolha é SEMPRE explícita no
  // `tool_ids` (`http_externo:<slug>`) — cadastrar não monta nada sozinho.
  if (input.ferramentasHttp && input.ferramentasHttp.length > 0) {
    const escolhas = escolhasHttpExternas(input.toolIds);
    if (escolhas.length > 0) {
      const ocupados = new Set([...allTools.map((t) => t.name), ...Object.keys(result)]);
      const definicoes = definirFerramentasHttp(
        input.ferramentasHttp,
        ocupados,
        escolhas,
        input.ferramentasHttpFetch ? { fetch: input.ferramentasHttpFetch } : undefined,
      );
      const entradaDaRemota = input.contatoDoTurno
        ? { ...input, ctx: { ...input.ctx, contatoDoTurno: input.contatoDoTurno } }
        : input;
      for (const def of definicoes) {
        if (input.remotasSoLeitura && def.category !== "read") continue;
        result[def.name] = wrapMcpTool(def, entradaDaRemota, executarEscrita);
        if (def.category === "read") input.leiturasRemotas?.add(def.name);
      }
    }
  }

  // ── Ferramentas remotas ESCOLHIDAS pelo agente (#2147, itens 6, 7 e 8) ───
  //
  // Depois de tudo: as remotas somam às compiladas e nunca substituem nenhuma
  // (o nome colidindo é descartado lá em `definirFerramentasRemotas`, com o
  // motivo no log). Passam pelo MESMO `wrapMcpTool`, então auditoria, papel,
  // escopo e a devolução de texto em vez de exceção valem para elas — e é
  // passando por ele que uma remota classificada como ESCRITA cai na
  // conferência de escopo do turno logo acima (`escrita_sem_escopo_do_turno`)
  // em vez de atravessá-la.
  //
  // A ESCOLHA é do `tool_ids` da versão, com prefixo estável `mcp_externo:`
  // (item 6, `servidor-externo/ids.ts`) — não do cadastro: registrar o servidor
  // não dá ferramenta a agente nenhum. DESLIGADO POR PADRÃO (item 7): sem
  // servidor, ou com servidor mas sem id remoto escolhido, este bloco não
  // monta nada, e o turno é o catálogo de sempre sem rede nenhuma.
  //
  // Fora dos filtros de módulo e capacidade de ORGANIZAÇÃO por desenho: quem
  // registra o servidor é a instalação, o endereço não vem de pacote nenhum e
  // o catálogo compilado não sabe que essas ferramentas existem — filtrá-las
  // por chave que só existe dentro dele as deixaria invisíveis para sempre.
  if (input.servidorMcpExterno) {
    const escolhas = escolhasRemotas(input.toolIds);
    if (escolhas.length > 0) {
      const ocupados = new Set(allTools.map((t) => t.name));
      const remotas = definirFerramentasRemotas(
        input.servidorMcpExterno.servidor,
        input.servidorMcpExterno.ferramentas,
        ocupados,
        escolhas,
        {
          // Junta de teste (ver `ServidorMcpExternoMontado.fetch`): em produção
          // vem vazia e a saída usa o guard anti-SSRF.
          ...(input.servidorMcpExterno.fetch ? { fetch: input.servidorMcpExterno.fetch } : {}),
          // A identidade do contato, resolvida no banco por `carregar.ts`.
          ...(input.servidorMcpExterno.cabecalhos
            ? { cabecalhos: input.servidorMcpExterno.cabecalhos }
            : {}),
        },
        // #4445 — as escritas liberadas PARA ESTA CONEXÃO, já resolvidas pela
        // carga. Sem a lista (instalação que nunca configurou), `[]`: toda
        // escrita remota sai daqui recusável, que é o estado seguro de fábrica.
        input.servidorMcpExterno.escritasLiberadas ?? [],
      );
      // O servidor carrega a identidade DESTE contato? Só então a leitura
      // remota serve a uma conversa.
      const identificado =
        input.contatoDoTurno !== undefined &&
        input.servidorMcpExterno.contato === input.contatoDoTurno;
      // Com contato, a auditoria da remota leva o `contact_id` da conversa
      // (`metadata.contact_id`, em `auditMcpToolCall`).
      const entradaDaRemota = input.contatoDoTurno
        ? { ...input, ctx: { ...input.ctx, contatoDoTurno: input.contatoDoTurno } }
        : input;
      for (const def of remotas) {
        // ESCOLHA (b), item 8, em dois níveis. O primeiro é
        // `carregarServidorMcpExterno`, que só carrega servidor para turno com
        // contato quando o agente ligou a opção — este é o de defesa: sem a
        // identidade do contato amarrada ao servidor, a LEITURA remota não
        // monta (poderia devolver dado de outro cliente), e a ESCRITA monta
        // para ser RECUSADA logo acima por `escrita_sem_escopo_do_turno`,
        // nunca executada — com ou sem identidade.
        if (input.contatoDoTurno && def.category === "read" && !identificado) continue;
        if (input.remotasSoLeitura && def.category !== "read") continue;
        const montada = wrapMcpTool(def, entradaDaRemota, executarEscrita);
        // A prévia libera só a remota marcada aqui (ver `leitura-remota.ts`).
        result[def.name] = def.category === "read" ? marcarLeituraRemota(montada) : montada;
        if (def.category === "read") input.leiturasRemotas?.add(def.name);
      }
    }
  }

  // ── Servidores MCP DO AGENTE (migration 9095) ────────────────────────────
  //
  // Mesma porta das remotas acima — `wrapMcpTool`, auditoria, papel, escopo —,
  // com nomes namespaced (`<slug>__<nome>`). Servidor `oauth_por_contato` só
  // chega aqui em turno com contato (a carga não o monta sem contato), e
  // sempre ganha a ferramenta `solicitar_acesso_<slug>`: sem token, ela é a
  // ÚNICA desse servidor; com token, serve ao step-up de escopo.
  for (const montado of input.servidoresDoAgente ?? []) {
    const ocupados = new Set([...allTools.map((t) => t.name), ...Object.keys(result)]);
    const entradaDaRemota = input.contatoDoTurno
      ? { ...input, ctx: { ...input.ctx, contatoDoTurno: input.contatoDoTurno } }
      : input;
    if (montado.estado === "pronto") {
      // Defesa em profundidade, a mesma do servidor compartilhado: em turno com
      // contato, só monta o que está amarrado A ESTE contato.
      if (input.contatoDoTurno && montado.contato !== input.contatoDoTurno) continue;
      const defs = definirFerramentasDoServidorDoAgente(
        montado,
        ocupados,
        escolhasDoServidor(input.toolIds, montado.servidor.id),
        input.contatoDoTurno,
      );
      for (const def of defs) {
        if (input.remotasSoLeitura && def.category !== "read") continue;
        const montada = wrapMcpTool(def, entradaDaRemota, executarEscrita);
        // #4317 — a MESMA marca do servidor externo da organização (#3575):
        // `category === "read"` aqui JÁ é as duas metades juntas, decididas em
        // `definirFerramentasDoServidorDoAgente` (marca `leitura` do admin em
        // `tool_ids` E `somenteLeitura` capturado por `declarouSomenteLeitura`
        // — `readOnlyHint === true` exato). Sem as duas, a definição sai
        // `write` e NÃO recebe a marca: a prévia continua recusando.
        result[def.name] = def.category === "read" ? marcarLeituraRemota(montada) : montada;
        // #4881 — a MESMA evidência da remota da organização: sem esta linha o
        // `mcp.leiturasRemotas.has(name)` do turno era falso para o servidor do
        // agente, `registrarLeituraRemota` nunca rodava, e a conferência de
        // promessa vetava TODO fato de agenda que o agente relatava (inclusive o
        // `oauth_por_contato` que devolveu a consulta). A leitura que falha não
        // vira evidência de sucesso — quem recusa o `isError` é
        // `registrarLeituraRemota`, no mesmo caminho da plataforma.
        if (def.category === "read") input.leiturasRemotas?.add(def.name);
      }
    } else if (!input.contatoDoTurno || montado.contato !== input.contatoDoTurno) {
      continue;
    }
    const acesso =
      montado.servidor.modo === "oauth_por_contato" && !input.remotasSoLeitura
        ? ferramentaDeSolicitarAcesso(montado)
        : null;
    if (acesso && !ocupados.has(acesso.name)) {
      result[acesso.name] = wrapMcpTool(acesso, entradaDaRemota, executarEscrita);
    }
  }

  return result;
}
