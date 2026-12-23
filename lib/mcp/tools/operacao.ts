/**
 * Capacidades de ORGANIZAR A OPERAÇÃO — funil, marcadores, respostas prontas,
 * entradas automáticas de contatos, regras automáticas e time (épico IA 360, W4).
 *
 * O agente atendia dentro de uma estrutura que não podia ajustar nem explicar:
 * zero capacidades sobre `webhook_sources` e `automation_rules`, e nem sequer
 * criar uma etapa de funil.
 *
 * ⚠️ TODA REGRA VIVE EM `lib/operacao/` E `lib/leads/stage-operations.ts`. Aqui
 * há tradução de argumento e nada mais — as mesmas funções servem as rotas REST
 * (BRIEFING §3, Decisão 4). Se você está prestes a escrever um `.from(...)` neste
 * arquivo, a regra está no lugar errado.
 *
 * ⚠️ A ORGANIZAÇÃO SAI SEMPRE DE `ctx.organizationId`, NUNCA DO INPUT. O client
 * do contexto é service-role e bypassa RLS; o filtro explícito por organização
 * está dentro de cada função de `lib/operacao/` e é a única coisa que separa os
 * tenants aqui.
 *
 * ⚠️ O QUE ESTE ARQUIVO DELIBERADAMENTE **NÃO** DÁ AO AGENTE: criar/editar/apagar
 * regra automática (ele liga e desliga o que um humano escreveu, nunca escolhe
 * para onde a empresa manda dados), mudar papel de ninguém, apagar entrada
 * automática, e criar resposta pronta. Ver o cabeçalho de cada módulo de
 * `lib/operacao/` para o porquê de cada uma.
 */
import { z } from "zod";

import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { mensagensDoAparelhoIgnoradasUpdateSchema } from "@/lib/channels/mensagens-do-aparelho-ignoradas";
import { gravarListaDoCanal, lerListaDoCanal } from "@/lib/channels/mensagens-do-aparelho-ignoradas-do-canal";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import {
  arquivarEtapa,
  atualizarEtapa,
  criarEtapa,
  lerFunil,
  corpo as corpoDoFunil,
} from "@/lib/leads/stage-operations";
import { anexaFluxos, carregaFluxosPorEtapa } from "@/lib/followup/fluxos-da-etapa";
import {
  criarEntradaAutomatica,
  definirEntradaAtiva,
  listarEntradasAutomaticas,
  recebimentosDaEntrada,
  type DepsDaOperacao,
} from "@/lib/operacao/entradas-automaticas";
import { listarMarcadores, listarTime } from "@/lib/operacao/marcadores-e-time";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";
import {
  CHAVE_DE_VALOR_MAX,
  VALOR_DE_VARIAVEL_MAX,
  contatoDoNegocio,
  listarModelosDeMensagem,
  preencherModeloDeMensagem,
} from "@/lib/operacao/modelos-de-mensagem";
import {
  definirRegraAtiva,
  execucoesDasRegras,
  listarRegrasAutomaticas,
} from "@/lib/operacao/regras-automaticas";
import { falhaInterna } from "../falha-interna";
import type { McpContext, McpToolDefinition } from "../types";

/** O contexto MCP traduzido para o que as operações pedem. */
function deps(ctx: McpContext): DepsDaOperacao {
  return {
    supabase: ctx.supabase,
    organizationId: ctx.organizationId,
    actor: ctx.actor,
    requestId: ctx.requestId,
  };
}

// ---------------------------------------------------------------------------
// funil e etapas
// ---------------------------------------------------------------------------

const listStagesShape = {
  pipeline_id: z.string().uuid(),
  // Desligado por padrão: a ferramenta também é do agente que conversa com o
  // cliente, que não precisa das leituras a mais nem dos nomes dos fluxos.
  incluir_fluxos: z.boolean().default(false),
};

export const crmListStages: McpToolDefinition<typeof listStagesShape> = {
  name: "crm_list_stages",
  description:
    "Lista as etapas ativas de um pipeline, na ordem do quadro: id, name, slug, position, " +
    "is_won/is_lost, win_probability (0-100 ou null se nao calibrada), " +
    "expected_duration_hours (esfriando em HORAS, ou null para 24 h), " +
    "description (o criterio da etapa: quando um card entra nela, ou null), " +
    "agent_stage_hint (passo do funil do agente: new|contacted|qualifying|qualified|negotiating|won|lost, ou null), " +
    "fluxos (só com incluir_fluxos=true; fluxos de follow-up que entrar na etapa arma: " +
    "[{id, name, sem_agente}]; ausente se a leitura falhou) e last_change_actor_kind (user|ai|system). " +
    "Use antes de mover um lead ou criar etapa nova, para não duplicar coluna existente.",
  inputSchema: listStagesShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const etapas = await lerFunil(ctx.supabase, ctx.organizationId, input.pipeline_id);
    if (!etapas) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Funil não encontrado.");
    }
    const corpo = corpoDoFunil(etapas);
    if (input.incluir_fluxos !== true) return corpo;
    // #6436 — a mesma leitura do REST (`route.ts`): se falhar, o campo fica
    // AUSENTE em vez de lista vazia, para distinguir "nenhum fluxo" de "não
    // carregou", sem derrubar a listagem que já foi lida.
    let fluxos: Awaited<ReturnType<typeof carregaFluxosPorEtapa>> | null = null;
    try {
      fluxos = await carregaFluxosPorEtapa(ctx.supabase, ctx.organizationId);
    } catch {
      fluxos = null;
    }
    return { ...corpo, etapas: anexaFluxos(corpo.etapas, fluxos) };
  },
};

const createStageShape = {
  pipeline_id: z.string().uuid(),
  name: z.string().min(1).max(80),
};

export const crmCreateStage: McpToolDefinition<typeof createStageShape> = {
  name: "crm_create_stage",
  description:
    "Cria uma etapa no FIM do pipeline informado. O slug e a position são calculados no servidor. " +
    "Recusa nome que o usuário leria como duplicado (ignora acento e caixa). Não cria etapa de ganho/perda — " +
    "para isso use crm_update_stage depois.",
  inputSchema: createStageShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { stageId, funil } = await criarEtapa(deps(ctx), {
      pipelineId: input.pipeline_id,
      nome: input.name,
    });
    return { stage_id: stageId, ...funil };
  },
};

const updateStageShape = {
  pipeline_id: z.string().uuid(),
  stage_id: z.string().uuid(),
  name: z.string().min(1).max(80).optional(),
  is_won: z.boolean().optional(),
  is_lost: z.boolean().optional(),
  /** Id da etapa VIZINHA DA ESQUERDA; `null` = primeira coluna. Não é posição numérica. */
  after_stage_id: z.string().uuid().nullable().optional(),
  /**
   * Probabilidade de GANHO da etapa, 0–100 (migration 0426). `null` limpa a
   * calibração: a previsão volta a reportar a etapa no balde "sem
   * probabilidade" em vez de somar zero em silêncio.
   */
  win_probability: z.number().int().min(0).max(100).nullable().optional(),
  /**
   * Janela de "esfriando" da etapa, em HORAS (1 a 8760; `null` limpa e o radar
   * volta ao padrão de 24 h/72 h). É o que o CORE 5 lê de
   * `crm_stages.expected_duration_hours` para classificar lead parado.
   */
  expected_duration_hours: z.number().int().min(1).max(8760).nullable().optional(),
  /**
   * O CRITÉRIO da etapa (`crm_stages.description`) — quando um negócio entra
   * nela, em texto livre (até 500 caracteres; `null` ou vazio limpa). É este
   * texto que `crm_list_stages` devolve como "o critério da etapa", então
   * escrevê-lo é como o agente passa a saber quando mover o card para cá.
   */
  description: z.string().nullable().optional(),
};

export const crmUpdateStage: McpToolDefinition<typeof updateStageShape> = {
  name: "crm_update_stage",
  description:
    "Renomeia, reordena, calibra o ganho (win_probability 0-100; null limpa e a etapa sai da " +
    "previsão de probabilidade), ajusta o esfriando (expected_duration_hours, HORAS 1-8760; null " +
    "volta a 24 h), escreve o critério da etapa (description: quando o card entra nela, até 500 " +
    "caracteres; null limpa) ou muda o papel de desfecho (is_won/is_lost). " +
    "after_stage_id é a etapa VIZINHA DA ESQUERDA (null = primeira coluna), não a posição. " +
    "Mover ganho/perda de etapa é permitido; REMOVÊ-LA sem substituta não — o pipeline ficaria " +
    "sem onde fechar.",
  inputSchema: updateStageShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const pedido: Parameters<typeof atualizarEtapa>[1]["pedido"] = {};
    if (input.name !== undefined) pedido.name = input.name;
    if (input.is_won !== undefined) pedido.is_won = input.is_won;
    if (input.is_lost !== undefined) pedido.is_lost = input.is_lost;
    if (input.after_stage_id !== undefined) pedido.depois_de = input.after_stage_id;
    if (input.win_probability !== undefined) pedido.win_probability = input.win_probability;
    if (input.expected_duration_hours !== undefined) {
      pedido.expected_duration_hours = input.expected_duration_hours;
    }
    if (input.description !== undefined) pedido.description = input.description;
    if (Object.keys(pedido).length === 0) {
      throw new ApiError(
        422,
        "unprocessable_entity",
        undefined,
        ctx.requestId,
        "Diga o que mudar na etapa: o nome, a ordem, a janela de esfriando, o critério (quando um card entra nela) ou o papel dela no desfecho do negócio.",
      );
    }
    const { funil } = await atualizarEtapa(deps(ctx), {
      pipelineId: input.pipeline_id,
      stageId: input.stage_id,
      pedido,
    });
    return funil;
  },
};

const archiveStageShape = {
  pipeline_id: z.string().uuid(),
  stage_id: z.string().uuid(),
  /** Para onde vão os leads que estão nela. Obrigatório se a etapa não estiver vazia. */
  move_leads_to_stage_id: z.string().uuid().nullable().default(null),
};

export const crmArchiveStage: McpToolDefinition<typeof archiveStageShape> = {
  name: "crm_archive_stage",
  description:
    "Arquiva uma etapa (nunca apaga — crm_leads_stage_id_fkey é ON DELETE RESTRICT e o histórico aponta para ela). " +
    "Exige move_leads_to_stage_id quando a etapa tem leads; o destino não pode ser a etapa de ganho nem a de perda " +
    "(daria os negócios por encerrados). Cada lead movido ganha uma atividade na própria timeline explicando o porquê.",
  inputSchema: archiveStageShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { funil, negociosMovidos } = await arquivarEtapa(deps(ctx), {
      pipelineId: input.pipeline_id,
      stageId: input.stage_id,
      destinoId: input.move_leads_to_stage_id,
    });
    return { leads_movidos: negociosMovidos, ...funil };
  },
};

// ---------------------------------------------------------------------------
// marcadores
// ---------------------------------------------------------------------------

const listTagsShape = {
  limit: z.number().int().min(1).max(200).default(60),
};

export const crmListTags: McpToolDefinition<typeof listTagsShape> = {
  name: "crm_list_tags",
  description:
    "Lista os marcadores (tags) que a organização já usa, com a contagem de conversas de cada um e se ele está no " +
    "vocabulário canônico da org. Chame ANTES de crm_manage_tags: aplicar 'cliente-vip' quando já existe 'vip' " +
    "quebra os filtros de quem opera. Ordenado pelos mais usados.",
  inputSchema: listTagsShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    return { marcadores: await listarMarcadores(deps(ctx), { limite: input.limit }) };
  },
};

// ---------------------------------------------------------------------------
// respostas prontas
// ---------------------------------------------------------------------------

const listTemplatesShape = {
  incluir_pessoais: z.boolean().default(false),
};

export const crmListMessageTemplates: McpToolDefinition<typeof listTemplatesShape> = {
  name: "crm_list_message_templates",
  description:
    "Lista as respostas prontas COMPARTILHADAS da organização: título, corpo com as marcações {{...}}, " +
    "`variaveis` (as marcações que o corpo usa), o atalho e se é compartilhada ou pessoal. Use quando a " +
    "empresa já tiver decidido como diz algo, em vez de escrever do zero. Os modelos PESSOAIS de cada " +
    "atendente NÃO entram na lista — `incluir_pessoais` só mostra os do próprio usuário da chamada, e " +
    "um token de integração não tem modelo pessoal nenhum.",
  inputSchema: listTemplatesShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    return {
      modelos: await listarModelosDeMensagem(deps(ctx), {
        incluirPessoais: input.incluir_pessoais,
      }),
    };
  },
};

const renderTemplateShape = {
  template_id: z.string().uuid(),
  contact_id: z.string().uuid().optional(),
  lead_id: z.string().uuid().optional(),
  valores: z
    .record(
      z.string().regex(/^[a-z_]+$/).max(CHAVE_DE_VALOR_MAX),
      z.string().max(VALOR_DE_VARIAVEL_MAX),
    )
    .optional()
    .describe(
      "Valores para as marcações que NÃO saem do contato nem do negócio — link do formulário, valor " +
        "em aberto, número de protocolo: { link_formulario: \"https://…\" }. As chaves são as marcações " +
        "que o modelo usa (veja `variaveis` em crm_list_message_templates).",
    ),
};

/** Tira os VALORES do audit: o texto montado é do cliente, o log guarda quais variáveis vieram. */
function redigirValores(args: Record<string, unknown>): Record<string, unknown> {
  const valores = args.valores;
  if (!valores || typeof valores !== "object") return args;
  return { ...args, valores: Object.keys(valores).sort() };
}

export const crmRenderMessageTemplate: McpToolDefinition<typeof renderTemplateShape> = {
  name: "crm_render_message_template",
  description:
    "Preenche uma resposta pronta com os dados do contato/lead informados e devolve o TEXTO — não envia nada. " +
    "`valores` preenche o que só quem chama sabe (link, valor, protocolo); variável fora do formato, " +
    "do contato/negócio ou que o modelo não usa é RECUSADA com o nome dela. Devolve também `lacunas`: as " +
    "marcações que ficaram sem valor. Se vier lacuna, NÃO mande o texto como está: 'Olá , tudo bem?' chega " +
    "assim no cliente." +
    " Em conversa de atendimento, preenche apenas com os dados do contato desta conversa (sem " +
    "contact_id nem lead_id, usa ele).",
  inputSchema: renderTemplateShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  redigirParaAuditoria: redigirValores,
  handler: async (input, ctx) => {
    // ── O TEXTO MONTADO É DO CONTATO DESTA CONVERSA ─────────────────────────
    //
    // Mesmo escopo das demais leituras do turno: `ctx.contatoDoTurno` é
    // contexto de CONFIANÇA (injetado pelo runtime, nunca escrito pelo
    // modelo). Com ele, `contact_id` de outro contato e `lead_id` cujo dono
    // não é o do turno caem no MESMO `fora_da_conversa` — negócio inexistente
    // e negócio sem contato inclusive. Sem nenhum dos dois, o contato do turno
    // preenche. Sem contato do turno (integrador, pessoa), nada muda.
    // `lead_id` igual ao contato do turno é a confusão contato × negócio (como
    // em `crm_list_appointments`): o contato já cobre o pedido.
    const doTurno = ctx.contatoDoTurno;
    const leadId = doTurno && input.lead_id === doTurno ? undefined : input.lead_id;
    if (doTurno) {
      const foraDoTurno =
        (input.contact_id !== undefined && input.contact_id !== doTurno) ||
        (leadId !== undefined && (await contatoDoNegocio(deps(ctx), leadId)) !== doTurno);
      if (foraDoTurno) {
        return {
          permitido: false,
          motivo: "fora_da_conversa",
          mensagem:
            "esta conversa é com outra pessoa — preencher uma resposta pronta com os dados de quem " +
            "não é este cliente não é seu para fazer; siga a conversa com quem está falando.",
        };
      }
    }
    return preencherModeloDeMensagem(deps(ctx), {
      templateId: input.template_id,
      contactId: input.contact_id ?? doTurno,
      leadId,
      valores: input.valores,
    });
  },
};

// ---------------------------------------------------------------------------
// entradas automáticas de contatos (webhook_sources)
// ---------------------------------------------------------------------------

const listSourcesShape = {
  only_active: z.boolean().default(false),
};

export const crmListWebhookSources: McpToolDefinition<typeof listSourcesShape> = {
  name: "crm_list_webhook_sources",
  description:
    "Lista as entradas automáticas de contatos da org: nome, se está ativa, para qual pipeline/stage " +
    "manda, quando recebeu pela última vez e a autoria da última mudança. O segredo nunca sai — só `has_secret`.",
  inputSchema: listSourcesShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    return { entradas: await listarEntradasAutomaticas(deps(ctx), { apenasAtivas: input.only_active }) };
  },
};

const sourceEventsShape = {
  source_id: z.string().uuid(),
  limit: z.number().int().min(1).max(50).default(20),
};

export const crmListWebhookSourceEvents: McpToolDefinition<typeof sourceEventsShape> = {
  name: "crm_list_webhook_source_events",
  description:
    "Últimos recebimentos de uma entrada automática: quando chegou, se a assinatura era válida, o status e os NOMES " +
    "dos campos que vieram. Os VALORES não são devolvidos (são dados pessoais de quem preencheu o formulário) — " +
    "para diagnosticar 'o site manda full_name e a entrada espera name', os nomes bastam.",
  inputSchema: sourceEventsShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    return {
      recebimentos: await recebimentosDaEntrada(deps(ctx), {
        id: input.source_id,
        limite: input.limit,
      }),
    };
  },
};

const createSourceShape = {
  name: z.string().min(1).max(120),
  default_pipeline_id: z.string().uuid(),
  default_stage_id: z.string().uuid(),
  /** Segredo opcional de assinatura. Cifrado no servidor; nunca volta em leitura. */
  secret: z.string().min(16).max(200).optional(),
};

export const crmCreateWebhookSource: McpToolDefinition<typeof createSourceShape> = {
  name: "crm_create_webhook_source",
  description:
    "Cria uma entrada automática de contatos e devolve o path_token da URL de captação. " +
    "O pipeline e o stage têm que ser da MESMA organização e o stage têm que pertencer ao pipeline; " +
    "stage arquivado é recusado (os contatos cairiam numa coluna fora do quadro). " +
    "A entrada nasce ATIVA: a partir daí, qualquer POST na URL vira contato.",
  inputSchema: createSourceShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    // Segredo nunca fica em claro no banco (migration 0041). Sem chave de cifra
    // configurada, RECUSA em vez de degradar para plaintext — mesma decisão da rota.
    let secretEncrypted: string | null = null;
    if (input.secret) {
      secretEncrypted = await encryptWebhookSecret(createAdminClient(), input.secret);
      if (secretEncrypted === null) {
        throw new ApiError(
          422,
          "encryption_unavailable",
          undefined,
          ctx.requestId,
          "Não foi possível guardar o segredo com segurança. Crie a entrada sem segredo ou peça para configurarem a chave de cifra do banco.",
        );
      }
    }

    return criarEntradaAutomatica(deps(ctx), {
      name: input.name,
      default_pipeline_id: input.default_pipeline_id,
      default_stage_id: input.default_stage_id,
      secret_encrypted: secretEncrypted,
    });
  },
};

const setSourceActiveShape = {
  source_id: z.string().uuid(),
  is_active: z.boolean(),
};

export const crmSetWebhookSourceActive: McpToolDefinition<typeof setSourceActiveShape> = {
  name: "crm_set_webhook_source_active",
  description:
    "Liga ou desliga uma entrada automática de contatos. Desligar faz o formulário que já está publicado no site do " +
    "cliente PARAR de virar contato imediatamente — ninguém é avisado do outro lado. Confirme com um humano antes de desligar.",
  inputSchema: setSourceActiveShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    return definirEntradaAtiva(deps(ctx), { id: input.source_id, ativa: input.is_active });
  },
};

// ---------------------------------------------------------------------------
// regras automáticas (automation_rules)
// ---------------------------------------------------------------------------

const listRulesShape = {
  only_active: z.boolean().default(false),
};

export const crmListAutomationRules: McpToolDefinition<typeof listRulesShape> = {
  name: "crm_list_automation_rules",
  description:
    "Lista as regras automáticas da org: nome, se está ligada, qual evento a dispara, os TIPOS de ação que ela executa, " +
    "quantas condições tem, quando rodou pela última vez e quantas vezes. A configuração das ações (URL de destino, " +
    "segredo, texto) não é devolvida.",
  inputSchema: listRulesShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    return { regras: await listarRegrasAutomaticas(deps(ctx), { apenasAtivas: input.only_active }) };
  },
};

const listRunsShape = {
  rule_id: z.string().uuid().optional(),
  only_failures: z.boolean().default(false),
  limit: z.number().int().min(1).max(100).default(20),
};

export const crmListAutomationRuns: McpToolDefinition<typeof listRunsShape> = {
  name: "crm_list_automation_runs",
  description:
    "Histórico do que as regras automáticas dispararam (mais recentes primeiro): qual regra, status " +
    "(success|partial|failed), quando, e o detalhe SÓ das ações que falharam. Use only_failures=true para responder " +
    "'o que parou de funcionar?'. Sem rule_id, traz a org inteira.",
  inputSchema: listRunsShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  camposDeFiltro: ["rule_id"],
  handler: async (input, ctx) => {
    return {
      execucoes: await execucoesDasRegras(deps(ctx), {
        ruleId: input.rule_id,
        limite: input.limit,
        apenasFalhas: input.only_failures,
      }),
    };
  },
};

const setRuleActiveShape = {
  rule_id: z.string().uuid(),
  is_active: z.boolean(),
};

export const crmSetAutomationRuleActive: McpToolDefinition<typeof setRuleActiveShape> = {
  name: "crm_set_automation_rule_active",
  description:
    "Liga ou desliga uma regra automática. LIGAR faz a regra rodar sozinha em TODO evento que casar, indefinidamente, " +
    "sem ninguém assistindo — e as ações podem enviar mensagem ao cliente ou mandar dados para fora da empresa. " +
    "Confira as ações com crm_list_automation_rules antes, e confirme com um humano. " +
    "Criar, editar e apagar regra não é possível por aqui, de propósito.",
  inputSchema: setRuleActiveShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    return definirRegraAtiva(deps(ctx), { id: input.rule_id, ativa: input.is_active });
  },
};

// ---------------------------------------------------------------------------
// time
// ---------------------------------------------------------------------------

const listTeamShape = {};

export const crmListTeamMembers: McpToolDefinition<typeof listTeamShape> = {
  name: "crm_list_team_members",
  description:
    "Lista quem trabalha na organização: user_id, nome, papel (viewer|agent|manager|admin) e se o convite ainda está pendente. " +
    "É o user_id que crm_assign_conversation consome; o `nome` existe para a IA escrever uma regra de roteamento citando gente, " +
    "e não UUID (issue #1539). Segue SEM e-mail: o que sai daqui entra no contexto de um modelo, e a identidade pessoal de cada " +
    "um não participa de nenhuma decisão de encaminhamento (mínimo LGPD do team/assignable). Somente leitura: mudar papel não é " +
    "possível por aqui.",
  inputSchema: listTeamShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (_input, ctx) => {
    const time = await listarTime(deps(ctx));
    // Nome sem UUID na ponta (issue #1539): a mesma resolução de `nome` da
    // `crm_list_available_attendants`, pelo helper que expõe SÓ full_name.
    const nomes = await nomesDosAtendentesCom(
      ctx.supabase,
      ctx.organizationId,
      time.map((p) => p.user_id),
    );
    return { time: time.map((p) => ({ ...p, nome: nomes.get(p.user_id) ?? null })) };
  },
};

// ---------------------------------------------------------------------------
// estado da conexão de cada número de WhatsApp (channel_sessions)
// ---------------------------------------------------------------------------

/**
 * Só o que um vigia de fora precisa para avisar "o número caiu": estado, motivo e quando mudou.
 * Fica de fora o que é segredo ou dado de conversa: telefone, nome da sessão no transporte, QR, credenciais,
 * mensagens e contatos. Mesmo recorte de leitura da rota GET /api/v1/channel-sessions: só canais de
 * mensagem (sem a linha de voz) e sem os arquivados. O papel exigido aqui é `agent`, mais restrito que a
 * rota, que aceita qualquer membro da org.
 */
export const CHANNEL_STATUS_COLUMNS = "id, display_name, status, status_reason, last_status_change_at, last_health_check_at";

const channelStatusShape = {};

export const crmGetChannelStatus: McpToolDefinition<typeof channelStatusShape> = {
  name: "crm_get_channel_status",
  description:
    "Estado da conexão de cada número de WhatsApp da org: id, display_name, status (ex.: WORKING, STOPPED, " +
    "FAILED, SCAN_QR_CODE), status_reason, last_status_change_at e last_health_check_at. Somente leitura. Não devolve " +
    "telefone, credencial, QR nem conversa.",
  inputSchema: channelStatusShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (_input, ctx) => {
    const base = () =>
      ctx.supabase
        .from("channel_sessions")
        .select(CHANNEL_STATUS_COLUMNS)
        .eq("organization_id", ctx.organizationId)
        // A linha de chamada de voz (spec 18) mora na mesma tabela e o cron de saúde não a
        // vigia: o `status` dela envelhece parado. Sem este recorte, um monitor de fora veria
        // um "número caído" permanente — o mesmo recorte da rota GET /api/v1/channel-sessions
        // e de `listarConexoesCaidas` (lib/channels/health.ts).
        .in("provider", [...PROVIDERS_DE_MENSAGEM]);
    const { data, error, schemaOutdated } = await queryTolerantToMissingArchived(
      () => base().is(ARCHIVED_AT, null).order("created_at", { ascending: true }),
      () => base().order("created_at", { ascending: true }),
    );
    if (error) {
      // A frase de quem chama é a de baixo; aqui só o registro do detalhe, com o `request_id`.
      falhaInterna(ctx, "crm_get_channel_status", error);
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, "Não foi possível ler o estado dos canais.");
    }

    return {
      canais: (data ?? []).map((c: Record<string, unknown>) => ({
        id: c.id,
        display_name: c.display_name ?? null,
        status: c.status ?? null,
        status_reason: c.status_reason ?? null,
        last_status_change_at: c.last_status_change_at ?? null,
        last_health_check_at: c.last_health_check_at ?? null,
      })),
      ...(schemaOutdated ? { schema_outdated: true } : {}),
    };
  },
};

// ---------------------------------------------------------------------------
// mensagens do aparelho a ignorar (por canal)
// ---------------------------------------------------------------------------

const getIgnoredDeviceMessagesShape = {
  channel_session_id: z.string().uuid(),
};

export const crmGetIgnoredDeviceMessages: McpToolDefinition<typeof getIgnoredDeviceMessagesShape> = {
  name: "crm_get_ignored_device_messages",
  description:
    "Lê a lista de 'mensagens do aparelho a ignorar' de um canal de WhatsApp: textos que, quando o celular conectado " +
    "ao número os envia, NÃO contam como uma pessoa assumindo a conversa (a IA não é pausada). Cada item tem `texto` " +
    "e `modo` (`contem`). Lista vazia = comportamento de sempre. Use o `id` de crm_get_channel_status.",
  inputSchema: getIgnoredDeviceMessagesShape,
  category: "read",
  requiresRole: "admin",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const lista = await lerListaDoCanal(ctx.supabase, ctx.organizationId, input.channel_session_id);
    if (lista === "erro") throw new ApiError(500, "internal_error", undefined, ctx.requestId, "Não foi possível ler a lista do canal.");
    if (lista === null) throw new ApiError(404, "not_found", undefined, ctx.requestId, "Canal não encontrado nesta organização.");
    return { channel_session_id: input.channel_session_id, ignorar: lista };
  },
};

const setIgnoredDeviceMessagesShape = {
  channel_session_id: z.string().uuid(),
  ...mensagensDoAparelhoIgnoradasUpdateSchema.shape,
};

export const crmSetIgnoredDeviceMessages: McpToolDefinition<typeof setIgnoredDeviceMessagesShape> = {
  name: "crm_set_ignored_device_messages",
  description:
    "Define, por canal, os textos de mensagens enviadas PELO CELULAR conectado que a IA deve ignorar — o caso típico é " +
    "outro sistema ligado ao mesmo número mandando um aviso automático ('Acabamos de receber seu contato…') que " +
    "calava a IA antes de ela responder. Substitui a lista inteira (`ignorar: []` desliga). Cada item: `texto` " +
    "(a mensagem casa se o contiver, sem diferença de maiúsculas e com espaços/quebras normalizados). " +
    "A mensagem continua no histórico, gravada como 'Automação', e não pausa a IA. ATENÇÃO: uma pessoa que digitar " +
    "o trecho também é ignorada — use texto específico e confirme com um humano. Máx. 20 itens.",
  inputSchema: setIgnoredDeviceMessagesShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    // O mesmo schema da rota (texto vazio, entrada repetida, modo desconhecido): uma regra só.
    const corpo = mensagensDoAparelhoIgnoradasUpdateSchema.safeParse({ ignorar: input.ignorar });
    if (!corpo.success) {
      throw new ApiError(422, "validation_failed", undefined, ctx.requestId, corpo.error.issues[0]?.message ?? "Lista inválida.");
    }
    const gravada = await gravarListaDoCanal(ctx.supabase, ctx.organizationId, input.channel_session_id, corpo.data.ignorar);
    if (gravada === "erro") throw new ApiError(500, "internal_error", undefined, ctx.requestId, "Não foi possível salvar a lista. Verifique se o banco está atualizado.");
    if (gravada === "inexistente") throw new ApiError(404, "not_found", undefined, ctx.requestId, "Canal não encontrado nesta organização.");
    await audit({
      action: "channel.device_messages_ignored_updated",
      actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
      actorApiTokenId: ctx.apiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "channel_session",
      resourceId: input.channel_session_id,
      requestId: ctx.requestId,
      metadata: { entries_count: corpo.data.ignorar.length, via: "mcp" },
    });
    return { channel_session_id: input.channel_session_id, ignorar: corpo.data.ignorar };
  },
};
