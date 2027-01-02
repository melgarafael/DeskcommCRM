import type { ProspectingDelivery } from "@/lib/prospecting/guard";
import type { AgentOperationContext } from "@/lib/ai/agents/operation";
import type { ApprovedReplyContext } from "@/lib/ai/replies/delivery";
import type { MeetingDeliveryContext, MeetingBookingContext } from "@/lib/agenda/meet-delivery";
import type { ProactiveContext } from "@/lib/agenda/efeito";
import type { ReservaDaChave } from "@/lib/api/idempotency";
import type { ServiceOrigin } from "@/lib/atendimento/origem";
import type { ServiceBoundary } from "@/lib/atendimento/fronteira";
/**
 * Shared types for `app/api/v1/<resource>/_handler.ts` core functions.
 *
 * Handlers são chamados tanto pelos Route Handlers REST quanto pelo MCP server
 * (S-13.03). O `Actor` discriminado permite que o mesmo handler atenda usuário
 * humano (cookie session) ou agente de IA (Bearer token com actor_type='ai_agent').
 */
import type { Idioma } from "@/lib/i18n/idiomas";

export type Actor =
  | { type: "user"; id: string; role?: string }
  /**
   * ⚠️ `id` E `agent_id` NÃO SÃO A MESMA COISA, e confundi-los custa a atividade.
   *
   * `id` é QUEM AGIU para efeito de correlação no audit — e cada runtime põe ali
   * o que tem à mão: o runtime nativo põe o id do RUN (`ai_agent_runs`), o token
   * MCP externo põe o id do run vindo do escopo `agent_run:` (ou o do próprio
   * token), e o envio do motor chega a pôr a string literal `agent-engine`.
   *
   * `agent_id` é a linha em `ai_agents` — a ÚNICA coisa que pode ir para uma
   * coluna com FK, como `crm_lead_activities.actor_agent_id`. Sem esta separação,
   * um id de run viajava para lá e o INSERT morria na FK: a mutação acontecia, a
   * timeline não registrava, e a perda só aparecia em `event_log`. Opcional
   * porque nem todo caminho conhece o agente (token externo, por exemplo) — e
   * "não sei qual agente" tem de virar atividade de sistema, nunca linha perdida.
   */
  | {
      type: "ai_agent";
      id: string;
      role: string;
      api_token_id?: string;
      agent_id?: string;
      /**
       * `assisted` quando quem age é um agente em modo ASSISTIDO (doc 301 = B).
       * Viaja para o `metadata` do evento como `actor_operation_mode`, e é por
       * ele que o motor de automação segura as ações que falam com o cliente
       * (`lib/automation/parada-no-assistido.ts`). Ausente = automático.
       */
      operation_mode?: "assisted";
    }
  /**
   * TOKEN DE SERVIDOR sem escopo de agente — uma integração, não uma pessoa.
   *
   * ⚠️ ESTA VARIANTE EXISTE PORQUE ELE ERA `"user"`, e isso custava duas coisas
   * ao mesmo tempo:
   *
   * 1. **FK quebrada.** Os handlers gravam `…_by_user_id: actor.type === "user"
   *    ? actor.id : null`, e `actor.id` de um token é o id do TOKEN. Todo
   *    INSERT por token morria em `violates foreign key constraint` — medido em
   *    `POST /api/v1/messages`, e o mesmo padrão existe em nove lugares
   *    (agenda, contatos, leads, conversas, mensagens). É o defeito que o
   *    comentário de `ai_agent` acima já descreve, repetido noutra coluna.
   *
   * 2. **Gate de canal furado.** `messages/_handler.ts` pula a verificação de
   *    `pre_go_live` quando o ator é `"user"`, porque **envio humano** não deve
   *    responder pelo modo de teste da IA. Com o token disfarçado de pessoa, uma
   *    integração atravessava o modo de teste do canal — a proteção que o
   *    operador liga para segurar a IA não segurava um token.
   *
   * Com um tipo próprio, os dois se consertam sem tocar nos nove lugares: o
   * `=== "user"` passa a ser falso, então a coluna recebe `null` e o gate passa
   * a valer.
   */
  | { type: "api_token"; id: string; role?: string }
  /**
   * REGRA DE AUTOMAÇÃO disparando um envio — o ator é a regra, não uma pessoa.
   *
   * `textoEscritoPelaIA` existe porque a AUTORIA e o DISPARO são coisas
   * diferentes, e a decisão da #652 classifica `messages.sent_via` por autoria.
   * Quase toda ação de regra manda texto fixo (template, follow-up, lembrete):
   * ninguém escreveu, e a linha é `'automation'`. A ação "Mensagem escrita pela
   * IA" é a exceção: quem escreve é um agente publicado, e a linha é `'ai'` —
   * mesmo tendo sido disparada por regra.
   *
   * Sem este campo, o carimbo se decide só pelo tipo do ator, e a mensagem que a
   * IA escreveu aparece no balão como "Automação" e some de `envios_por_ia`.
   *
   * `agent_id` (#3373) é a linha em `ai_agents` do agente que ESCREVEU o texto
   * — o mesmo campo do ator `ai_agent` e pela mesma razão: o `id` deste ator é
   * a REGRA que disparou, e a assinatura `por_agente` (#3310) precisa do nome
   * de quem escreveu, não do nome de quem mandou disparar.
   *
   * `operation_mode` (doc 301 = B) é a marca HERDADA: a regra rodou por causa de
   * algo que a IA fez no modo assistido, e o que ela escreve leva a mesma marca
   * (`marcaHerdadaDoEvento` em `lib/automation/parada-no-assistido.ts`).
   */
  | { type: "webhook_source"; id: string; textoEscritoPelaIA?: true; agent_id?: string; operation_mode?: "assisted" }
  /**
   * MÓDULO CONECTADO (spec 33, F2) — o token curto que um módulo `connected` busca com o segredo da
   * instalação. Não é pessoa, nem agente, nem integração do cliente: é o módulo.
   *
   * `id` é o id do TOKEN (`api_tokens.id`) e `slug` é `<publisher>/<name>` da instalação. O `id` NUNCA
   * pode ir para coluna de pessoa (`…_by_user_id`, `owner_user_id`): o audit grava o token em
   * `actor_api_token_id` e o módulo em `metadata.module`. Quem decide pessoa compara com `"user"`.
   */
  | {
      type: "module";
      id: string;
      slug: string;
      /**
       * A pessoa (`auth.users.id`) de quem a tela do módulo agiu, vinda do JWT de contexto (F3). Só
       * vai para `metadata.person_id` do audit; NUNCA para coluna de pessoa com FK nem para decidir dono.
       */
      pessoaId?: string;
    };

export interface HandlerCtx {
  /**
   * POR ONDE a identidade entrou (`resolveAuthDual`): sessão de navegador ou
   * Bearer. Opcional porque o MCP e os chamadores internos não têm `resolveAuthDual`.
   *
   * Existe porque `actor.type` NÃO responde isso sozinho: quando a integração
   * chama com um ator que o runtime resolve como pessoa, a única diferença que
   * resta é a PORTA — e é dela que dependem as escolhas de segurança do handler
   * (o embed de `crm_leads` que a service role transforma em vazamento, por
   * exemplo). Sem o campo, o handler cai na heurística de sempre.
   */
  via?: "session" | "token";
  /** A `idempotencyKey` já reservada por `marcarComChave`: o handler não a reserva de novo e grava o recibo com o efeito. */
  reserva?: ReservaDaChave;
  /**
   * Protocolo DeskLabs: a chave é da OPERAÇÃO. A recusa sem efeito fica gravada e a encerra
   * (`recusaDaAgenda`), e a escrita não vale se outra ação já usou a chave.
   */
  recusaEncerraAChave?: boolean;
  /** Módulo `amigo`: a escrita vem do turno do agente (contexto do servidor, nunca do corpo). */
  amigoAgentExecution?: boolean;
  amigoAgentToolIds?: readonly string[];
  /** O papel autenticado do MCP, para o domínio do Amigo quando o ator não traz papel. */
  amigoRole?: string;
  prospectingDelivery?: ProspectingDelivery;
  agentOperation?: AgentOperationContext;
  meetingDelivery?: MeetingDeliveryContext;
  approvedReply?: ApprovedReplyContext;
  meetingBooking?: MeetingBookingContext;
  internalMessageId?: string;
  /** A cobrança que esta mensagem entrega (ADR-0009). Só `lib/pagamentos/entregar.ts` preenche. */
  cobrancaId?: string;
  /**
   * O envio é de UMA ocorrência de mensagem agendada e o id interno é a chave
   * dela (#6450): no replay do 23505, a linha já existente é a resposta, seja
   * qual for o status. Sem isto, uma linha ainda `queued` no provedor faz a
   * rodada seguinte chamar o provedor de novo — o cliente recebe duas vezes.
   * Ligam o cron de mensagens agendadas, o aviso de quem vai atender (#7065) e a
   * mensagem de encerramento (#7087). O reenvio manual NÃO pode ligar:
   * ele grava `queued` e depende de o replay mandar.
   */
  envioAgendadoIdempotente?: boolean;
  /**
   * Quem chama JÁ travou a linha `queued` antes de chamar o handler com o id
   * dela (#6722): o reenvio manual (`messages/[id]/retry`) e o desacelerado
   * (`reenvio-desacelerado.handler.ts`) tiram o motivo pela própria trava. Sem
   * isto, o replay trava a linha de novo (`travarLinhaQueEspera`) e, sem motivo
   * para tirar, não manda.
   */
  linhaJaTravada?: boolean;
  proactiveContext?: ProactiveContext;
  /** Trusted origin captured by the runtime, never request-body metadata. */
  serviceBoundary?: ServiceBoundary | null;
  /** Origem de evento derivado; não é campo de input público. */
  serviceOrigin?: ServiceOrigin;
  /**
   * Texto ORIGINAL de uma mensagem que saiu como nota de voz (Fase 6a do
   * plano de voz) — vira `messages.media_derived_text`, para a thread não
   * ficar cega depois que o `body` virou áudio (busca, LGPD, classificador de
   * follow-up leem esta coluna, não `body`, para mídia).
   *
   * Nunca vem do corpo de uma requisição pública, de propósito: um campo
   * assim aberto deixaria qualquer chamador da API gravar texto que não bate
   * com o áudio de verdade. Só `sendTurnMessage` o preenche.
   */
  aiVoiceDerivedText?: string | null;
  /** Chave HTTP validada na borda para replay de uma criação. */
  idempotencyKey?: string;
  /**
   * Escopos do TOKEN que chamou, quando a identidade entrou por Bearer (#4515).
   *
   * Mora no CTX pelo mesmo motivo de `onBehalfOf`: o mesmo input atravessa a
   * rota e a ferramenta MCP, e um campo de escopo no input público seria um
   * pedido de permissão escrito por quem pede. Sessão de navegador não tem
   * escopo nenhum — o campo fica ausente, e é isso que mantém o caminho da tela
   * funcionando exatamente como antes.
   */
  escoposDoToken?: readonly string[];
  /** Identidade estável do job interno; não usar claim, que muda em cada reclaim. */
  sourceJobId?: string;
  organization_id: string;
  actor: Actor;
  /**
   * Id da linha do token (`api_tokens.id`) quando a chamada veio por Bearer, nas
   * rotas REST de integração. Vira `actorApiTokenId` do audit. Sessão não tem.
   */
  apiTokenId?: string;
  /**
   * Autoria "em nome de" (#1613): a PESSOA por cuja decisão o token envia.
   *
   * Vive no CTX, e não no input, de propósito: o mesmo input atravessa as tools
   * MCP, que não têm escopo nenhum, e um campo gravável ali seria um envio
   * forjado sem passar pelo gate `messages:on_behalf`. Quem preenche é
   * `app/api/v1/messages/route.ts`, depois de validar o escopo do token e o
   * membership do usuário; o handler recusa alto quando o input traz o campo e
   * o ctx não — falha fechada, nunca grava por omissão.
   */
  onBehalfOf?: { userId: string; userName?: string | null; tokenName?: string | null };
  /**
   * Presente SOMENTE quando o ingresso (REST ou MCP) validou o escopo
   * `messages:institutional` para envio sem efeitos colaterais no atendimento.
   */
  dispatchMode?: "institutional";
  requestId: string;
  /**
   * Idioma de quem chamou, só quando é um usuário humano de verdade — as
   * rotas REST passam `authz.user.idioma`. MCP e webhook não têm preferência
   * de idioma humana, então ficam `undefined` de propósito: mensagem de erro
   * que atravessa o handler degrada para português (o fallback de
   * `traduzir()`), que é o comportamento de sempre para esses dois canais.
   */
  idioma?: Idioma;
}
