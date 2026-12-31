import type { ServiceBoundary } from "@/lib/atendimento/fronteira";
/**
 * Motor de regras: consome eventos-gatilho do event_log e executa as
 * automation_rules ativas do tenant. Registrado no registry via engine.handler.
 *
 * Anti-loop: eventos com metadata.caused_by_rule OU metadata.request_id
 * prefixado "rule:" não reprocessam (profundidade 1 no v1 — cadeia
 * regra→regra fica pra v2/Task 9, que estampa esse metadata nos eventos que
 * uma ação do motor emite).
 *
 * entity_kind guard: o trigger legado `fn_emit_event_on_lead_change` emite
 * lead.created/lead.stage_changed com entity_kind='lead' (derivado por
 * split_part do event_type), enquanto os handlers desta feature emitem com
 * entity_kind='crm_lead'. Sem este filtro o motor rodaria a regra 2x por
 * mudança de lead (uma vez por linha de event_log duplicada).
 *
 * A exceção de #1528: os quatro gatilhos de encerramento/reabertura/atribuição
 * SÓ existem como linha do trigger, portanto SÓ existem com entity_kind='lead'.
 * Para eles `'lead'` vale como `'crm_lead'` (`entidadeDoEvento`) — sem isso a
 * regra nunca roda, ou roda sem o objeto `lead` no contexto. O `lead.stage_changed`
 * legado continua recusado: é o mesmo fato que o moveLeadHandler já emite com
 * `crm_lead`, e aceitá-lo entregaria o webhook duas vezes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { evaluateConditions, usaFatosDoChecklist, usaFatosDoContato, type Conditions } from "@/lib/automation/conditions";
import { carregarFatosDoChecklist } from "@/lib/automation/fatos-do-checklist";
import { carregarFatosDoContato } from "@/lib/automation/fatos-do-contato";
import { hidratarCamposDoFunil } from "@/lib/automation/campos-do-render";
import { anexarOpcoesDoRender } from "@/lib/automation/opcoes-do-render";
import { getAction } from "@/lib/automation/actions";
import { acaoFicaParada, avisarAcoesParadas, MOTIVO_PARADA_NO_ASSISTIDO } from "@/lib/automation/parada-no-assistido";
import { falhaDeExecucaoParaRecibo, resultadosParaRecibo } from "@/lib/automation/resultado-para-recibo";
import { horasDoIntervaloNaConfig } from "@/lib/automation/limite-por-contato";
import type { ActionResultDetail } from "@/lib/automation/types";
import { audit } from "@/lib/audit";
import { regraDoEvento } from "@/lib/automation/gatilho-de-data-do-funil";
import { reservaDoContexto } from "@/lib/hotelaria/contexto-do-motor";
import { lerCobranca } from "@/lib/pagamentos/cobranca";
import { cobrancaNoContexto } from "@/lib/pagamentos/variaveis";
import { recorteDoGatilhoCasa } from "@/lib/automation/recorte-do-gatilho";
import {
  acoesQueFechamLaco,
  campoFaltandoNoPayload,
  ENTIDADE_ESPERADA_POR_GATILHO,
  GATILHOS_DO_TRIGGER_DE_LEAD,
} from "@/lib/schemas/webhooks";
import { logger } from "@/lib/logger";
import { portaDaAplicacao } from "@/lib/db";
import { lerEscolhaNoEnvio } from "@/lib/agenda/escolha-no-envio";
import { ocultarProvaMetaNaResposta } from "@/lib/leads/prova-meta-lead-submitted";

export const AUTOMATION_CONSUMER_KEY = "automation-rules";

/**
 * A espera de quem não declara motivo próprio (`ActionExecutor.espera`): a
 * janela de envio do número. Era o único adiamento que existia, e por isso o
 * motor escrevia este motivo em qualquer espera (#6168).
 */
const ESPERA_DA_JANELA = {
  reason: "fora_da_janela_de_envio",
  explicacao:
    "A regra casou e está esperando a janela de envio do número reabrir — nada foi tentado ainda.",
} as const;

const EXPECTED_ENTITY_KIND: Record<string, string> = ENTIDADE_ESPERADA_POR_GATILHO;

/** Os gatilhos que o trigger do banco grava com `entity_kind='lead'` (#1528). */
const GATILHOS_DO_TRIGGER = new Set<string>(GATILHOS_DO_TRIGGER_DE_LEAD);

/**
 * A entidade que a REGRA enxerga — nem sempre a que está gravada na linha.
 *
 * Para os quatro gatilhos do trigger do banco, `'lead'` (o que o `fn_log_event`
 * deriva do `split_part` do event_type) é o MESMO fato que `'crm_lead'`
 * (o que os handlers da feature emitem, e o que `buildContext` sabe hidratar).
 * Só para eles: em qualquer outro evento, o `entity_kind` gravado segue
 * mandando, que é a anti-duplicação de sempre.
 */
function entidadeDoEvento(row: Pick<EventRow, "event_type" | "entity_kind">): string {
  if (row.entity_kind === "lead" && GATILHOS_DO_TRIGGER.has(row.event_type)) return "crm_lead";
  return row.entity_kind;
}

interface RuleRow {
  id: string;
  name: string;
  conditions: Conditions;
  actions: Array<{ type: string; config?: Record<string, unknown> }>;
  trigger_config?: Record<string, unknown> | null;
}

/**
 * QUAL DAS DUAS RÉGUAS DE CONTATO BARROU a regra neste evento (#2974).
 *
 * É o código que vai nas ações `skipped` e no `detail` do evento consumido —
 * dois nomes, um por régua, porque a tela precisa dizer à pessoa qual opção
 * dela está agindo (e qual N ajustar). Um código único para as duas seria mais
 * curto e inútil.
 */
type MotivoDoBloqueio = "uma_vez_por_contato" | "intervalo_por_contato";

/** Hidrata o contexto avaliado pelas condições/ações a partir do entity do evento. */
export async function buildContext(admin: SupabaseClient, row: EventRow): Promise<Record<string, unknown>> {
  const context: Record<string, unknown> = { event: row.payload };
  // Admin client bypassa RLS — todo lookup filtra organization_id do evento
  // (doutrina multi-tenant; um FK cross-org corrompido nunca vaza pro contexto).
  const org = row.organization_id;
  // O idioma e o fuso da EMPRESA vão no contexto porque o interpolador é função
  // pura (#4339): `{{campo|data}}` formata a data no idioma de quem lê e resolve
  // a hora no fuso da organização. Uma leitura por evento, pela PK.
  const { data: organizacao } = await admin
    .from("organizations")
    .select("locale, timezone")
    .eq("id", org)
    .maybeSingle();
  anexarOpcoesDoRender(context, {
    idioma: (organizacao as { locale?: string | null } | null)?.locale,
    fuso: (organizacao as { timezone?: string | null } | null)?.timezone,
  });
  // `lead` ≡ `crm_lead` para os gatilhos do trigger do banco (#1528): sem
  // isto, `lead.won`/`lead.lost`/`lead.reopened`/`lead.assigned` chegavam com a
  // entidade que o `fn_log_event` deriva e a regra rodava SEM o objeto `lead`
  // — um webhook de ganho sem o negócio dentro, que é pior que webhook nenhum.
  const entidade = entidadeDoEvento(row);
  if (entidade === "crm_lead") {
    // O id vem da linha (o `fn_log_event` grava `entity_id` = payload.lead_id);
    // o payload é o fallback para fixtures e para o Reenviar.
    const payloadLeadId = typeof row.payload?.lead_id === "string" ? row.payload.lead_id : null;
    const leadId = row.entity_id ?? payloadLeadId;
    const { data: lead } = leadId
      ? await admin
          .from("crm_leads")
          .select("*")
          .eq("id", leadId)
          .eq("organization_id", org)
          .maybeSingle()
      : { data: null };
    if (lead) {
      context.lead = ocultarProvaMetaNaResposta(lead as Record<string, unknown>);
      if (lead.contact_id) {
        const { data: contact } = await admin
          .from("contacts")
          .select("*")
          .eq("id", lead.contact_id)
          .eq("organization_id", org)
          .maybeSingle();
        if (contact) context.contact = contact;
      }
      // O rótulo das opções (#3605): o card guarda `paris-franca`, e é a
      // DEFINIÇÃO do funil que diz o que o cliente deve ler. Vai no contexto
      // porque quem renderiza (`lib/automation/template.ts`) é função pura — e
      // porque o mesmo contexto serve às condições e às ações.
      await hidratarCamposDoFunil(context, admin, org);
    }
  } else if (row.entity_kind === "contact" && row.entity_id) {
    const { data: contact } = await admin
      .from("contacts")
      .select("*")
      .eq("id", row.entity_id)
      .eq("organization_id", org)
      .maybeSingle();
    if (contact) context.contact = contact;
  } else if (row.entity_kind === "agent_case") {
    // ── O CASO (#4900) ─────────────────────────────────────────────────────
    //
    // O gatilho de caso existe para o card do funil de ATENDIMENTO acompanhar o
    // chamado, e quem move o card é a ação `create_or_move_lead` — que precisa
    // de um CONTATO. O caso sempre tem um (`agent_cases.conversation_id` é not
    // null e `conversations.contact_id` também), e o emissor já o manda no
    // payload; a leitura aqui é a versão de AGORA da ficha, como no compromisso.
    //
    // O NEGÓCIO NÃO É HIDRATADO de propósito: `payload.lead_id` é o card que a
    // conversa já tinha — no funil de VENDAS, tipicamente. Hidratá-lo faria a
    // ação tentar mover ESSE card para a etapa do atendimento, e o
    // `moveLeadHandler` recusa mover entre funis. Sem `lead` no contexto, a ação
    // procura o card do contato NO FUNIL DA REGRA e o cria se ainda não existir,
    // que é exatamente o desenho do funil de atendimento.
    const caixa = row.payload as Record<string, unknown>;
    context.case = {
      id: row.entity_id ?? (typeof caixa.case_id === "string" ? caixa.case_id : null),
      status: typeof caixa.status === "string" ? caixa.status : null,
      conversation_id: typeof caixa.conversation_id === "string" ? caixa.conversation_id : null,
      source: typeof caixa.source === "string" ? caixa.source : null,
    };
    const contactId = typeof caixa.contact_id === "string" ? caixa.contact_id : null;
    if (contactId) {
      const { data: contact } = await admin
        .from("contacts")
        .select("*")
        .eq("id", contactId)
        .eq("organization_id", org)
        .maybeSingle();
      if (contact) context.contact = contact;
    }
  } else if (row.entity_kind === "calendar_appointment" && row.entity_id) {
    const { data: appointment } = await admin
      .from("calendar_appointments")
      .select("*")
      .eq("id", row.entity_id)
      .eq("organization_id", org)
      .maybeSingle();
    if (appointment) {
      context.appointment = appointment;
      // O contato sai do COMPROMISSO, não do payload: quem escreve a regra vai
      // querer `contact.name` no texto da mensagem, e a linha do banco é a
      // versão de agora — o payload é a de quando o evento nasceu.
      if (appointment.contact_id) {
        const { data: contact } = await admin
          .from("contacts")
          .select("*")
          .eq("id", appointment.contact_id)
          .eq("organization_id", org)
          .maybeSingle();
        if (contact) context.contact = contact;
      }
    }
  } else if (row.entity_kind === "message" && row.entity_id) {
    const contactId = row.payload.contact_id as string | undefined;
    if (contactId) {
      const { data: contact } = await admin
        .from("contacts")
        .select("*")
        .eq("id", contactId)
        .eq("organization_id", org)
        .maybeSingle();
      if (contact) context.contact = contact;
      // ── O NEGÓCIO DO CONTATO NA MENSAGEM RECEBIDA (#3974) ──────────────────
      //
      // Até aqui o evento de mensagem hidratava só `contact`, e a regra de
      // "mensagem recebida" não tinha card nenhum para mover: chamada no ramo
      // de CONTATO do `create_or_move_lead`, ela procura o negócio aberto no
      // funil de destino e, quando não acha, CRIA um novo — ou seja, "quando o
      // cliente responder, tira o card da etapa" era impossível de montar sem
      // abrir um card fantasma.
      //
      // A escolha com VÁRIOS negócios abertos é a mesma de
      // `negocioAbertoDoContato` (o card é do contato; o mais recente é o que a
      // operação está tocando), mas SEM o recorte por funil: aqui não há etapa
      // de destino que diga qual funil interessa, e inventar um seria escolher
      // pelo usuário. Sem negócio aberto, `context.lead` simplesmente não
      // existe — condição que dependa dele continua falsa, como antes.
      const { data: lead } = await admin
        .from("crm_leads")
        .select("*")
        .eq("organization_id", org)
        .eq("contact_id", contactId)
        .eq("status", "open")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (lead) context.lead = ocultarProvaMetaNaResposta(lead as Record<string, unknown>);
    }
  }
  // ── A RESERVA DO HÓSPEDE (`{{reserva.*}}`, módulo Hotelaria, T5) ────────────
  //
  // Nos gatilhos `hotelaria.*` o payload traz o `reserva_id` da linha gravada; na
  // nota da pesquisa (`satisfaction.rated`) só há o contato, e vale a reserva de
  // referência dele (`lib/hotelaria/contexto-do-motor.ts`). Com a hotelaria
  // desligada a leitura devolve `null` sem tocar nas tabelas do módulo, e a
  // chave `reserva` simplesmente não existe no contexto.
  if (row.event_type.startsWith("hotelaria.") || row.event_type === "satisfaction.rated") {
    const reservaId = typeof row.payload?.reserva_id === "string" ? row.payload.reserva_id : null;
    const contato = context.contact as { id?: unknown } | undefined;
    const contactId =
      typeof contato?.id === "string" ? contato.id : row.entity_kind === "contact" ? row.entity_id : null;
    const reserva = await reservaDoContexto(admin, org, { reservaId, contactId }, new Date());
    if (reserva) context.reserva = reserva;
  }
  // ── A COBRANÇA (`{{pagamento.*}}`, ADR-0009) ────────────────────────────────
  // Lida da linha atual, não do payload. O negócio é o DELA: o contato pode ter
  // outro aberto, e o que foi pago já não está `open`.
  if (row.event_type.startsWith("pagamento.") && typeof row.payload?.recebimento_id === "string") {
    const cobranca = await lerCobranca(admin, org, row.payload.recebimento_id);
    if (cobranca) context.pagamento = cobrancaNoContexto(cobranca);
    if (cobranca?.lead_id) {
      const { data: lead } = await admin.from("crm_leads").select("*").eq("organization_id", org).eq("id", cobranca.lead_id).maybeSingle();
      if (lead) context.lead = ocultarProvaMetaNaResposta(lead as Record<string, unknown>);
    }
  }
  return context;
}

/**
 * Registra uma espera por regra e evento. O `created_at` da primeira linha
 * mostra desde quando a regra espera, e o `retry_at` acompanha a próxima volta.
 *
 * O claim do event_log serializa as passagens do motor pelo mesmo evento.
 * Ao reencontrar esperas gravadas antes da atualização, reaproveita a mais
 * antiga. Um envio já posto na fila do canal também pode ter status `adiado`,
 * por isso o motivo da ação faz parte da busca.
 *
 * O MOTIVO vem de quem adiou (`ActionExecutor.espera`), não do motor: até a
 * #6168 esta função escrevia a janela de envio em toda espera, e uma regra que
 * esperava por outro motivo — o turno em curso, no `archive_conversation` —
 * contava ao operador uma causa que não era a dela.
 *
 * Fire-and-forget quanto a erro: perder o registro não pode impedir o
 * adiamento, que é o que protege o número.
 */
async function registrarAdiamento(
  admin: SupabaseClient,
  row: EventRow,
  rule: RuleRow,
  actionType: string,
  retryAt: string,
  puladasPelaAgenda: Map<string, string | null>,
  motivoDaEspera: { reason: string; explicacao: string },
): Promise<void> {
  const motivo = motivoDaEspera.reason;
  let busca = admin
    .from("automation_rule_runs")
    .select("id, actions_result")
    .eq("organization_id", row.organization_id)
    .eq("rule_id", rule.id)
    .eq("event_id", row.id)
    .eq("status", "adiado")
    .eq("actions_result->0->detail->>reason", motivo);
  if (row.created_at) busca = busca.gte("created_at", row.created_at);
  const { data: espera, error: erroDaBusca } = await busca
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle<{
      id: string;
      actions_result: Array<{ detail?: { pular_por_agenda?: Record<string, string | null> } }>;
    }>();
  // Uma volta pode não ver mais o compromisso que decidiu um pulo. A primeira
  // decisão de cada regra segue valendo, junto com os pulos recém-observados.
  const pulos = {
    ...Object.fromEntries(puladasPelaAgenda),
    ...espera?.actions_result[0]?.detail?.pular_por_agenda,
  };
  const actionsResult = [
    {
      type: actionType,
      status: "postponed",
      detail: {
        reason: motivo,
        retry_at: retryAt,
        explicacao: motivoDaEspera.explicacao,
        ...(Object.keys(pulos).length ? { pular_por_agenda: pulos } : {}),
      },
    },
  ];
  // Um instante só para as duas escritas possíveis (insert e update): `retry_at`
  // é a próxima volta, `last_seen_at` é agora, e o par tem de contar a mesma
  // história na linha.
  const agora = new Date().toISOString();
  const error = erroDaBusca ?? (espera
    // A MESMA escrita do adiamento carrega o BATIMENTO (#5278): `last_seen_at`
    // diz "esta espera foi rechecada agora", e é por ele que a lista ordena.
    // Sem isso, a espera longa e ainda viva afundaria atrás das execuções
    // novas, porque o `created_at` dela é de quando começou a esperar (#5099).
    // A rechecagem é UPDATE na linha que já existe — nunca INSERT: a espera
    // continua sendo UMA linha por regra e evento.
    ? await admin.from("automation_rule_runs")
      .update({ actions_result: actionsResult, last_seen_at: agora })
      .eq("organization_id", row.organization_id)
      .eq("id", espera.id)
    : await admin.from("automation_rule_runs").insert({
      organization_id: row.organization_id,
      rule_id: rule.id,
      event_id: row.id,
      status: "adiado",
      actions_result: actionsResult,
      last_seen_at: agora,
    })).error;
  if (error) {
    logger.error("[automation.engine] não foi possível registrar o adiamento", {
      rule_id: rule.id,
      organization_id: row.organization_id,
      error: error.message,
    });
  }
}

/**
 * O DESFECHO SUBSTITUI A ESPERA NA MESMA LINHA (#6184).
 *
 * `registrarAdiamento` mantém UMA linha `adiado` por regra e evento (#5099), e
 * é essa linha que a aba Atividade mostra como "Aguardando — nova tentativa em
 * ...". Só que o desfecho — a volta que executou de verdade — sempre nascia em
 * OUTRA linha: a espera ficava para sempre na lista, ao lado do run que já
 * tinha respondido pelo evento. O operador via dois cartões para o mesmo fato,
 * um deles prometendo uma nova tentativa que nunca mais vem.
 *
 * Aqui o desfecho procura a espera pendente do MESMO par (regra, evento) e,
 * achando, CONVERTE a linha mais antiga: `status` do desfecho, recibo final,
 * contato quando o evento deixa resolvê-lo e batimento de agora. O `created_at`
 * fica como está — é desde quando a regra espera —, e o `retry_at` da espera
 * (que mora em `actions_result[0].detail`) morre junto com o recibo dela: quem
 * passa a contar a história é o recibo final.
 *
 * A busca NÃO exige o motivo gravado em `actions_result[0].detail.reason`, ao
 * contrário da de `registrarAdiamento`: existem duas origens de espera — a
 * janela de envio (`fora_da_janela_de_envio`) e o turno da IA
 * (`turno_em_curso`, no arquivamento) — e, quando o desfecho chega, as duas são
 * a mesma espera do mesmo evento.
 *
 * ═══ Mais de uma espera do mesmo par ═══
 *
 * Como a busca de `registrarAdiamento` filtra pelo MOTIVO, uma regra com duas
 * ações adiáveis pode acumular duas linhas `adiado` do mesmo par quando a
 * primeira ação deixa de adiar e a segunda adia por outro motivo (a janela
 * abre, o turno continua). São duas linhas da MESMA espera, e nenhuma delas
 * pode sobreviver ao desfecho como cartão fantasma: a mais antiga é convertida
 * (preserva o `created_at`, que é desde quando a regra espera) e as demais são
 * descartadas — não carregam nada que a linha convertida não diga, e deixá-las
 * é a dupla de cartões que esta entrega veio matar.
 *
 * Sem espera pendente, o caminho é exatamente o de antes: INSERT simples. Quem
 * AINDA está esperando (retry no futuro, sem desfecho) não passa por aqui e
 * continua vivo na lista, com o batimento do #5278.
 *
 * Falha de LEITURA não pode calar o desfecho (a linha do run é o registro que
 * sobra para a tela): cai no INSERT de sempre e o log diz o que faltou — a
 * mesma doutrina fail-open de `registrarAdiamento`.
 */
async function gravarDesfechoNoEvento(
  admin: SupabaseClient,
  row: EventRow,
  rule: RuleRow,
  desfecho: {
    status: ReturnType<typeof statusDoRun>;
    actions_result: ActionResultDetail[];
    contact_id: string | null;
  },
): Promise<{ id: string | null; convertida: boolean; error: string | null }> {
  let busca = admin
    .from("automation_rule_runs")
    .select("id")
    .eq("organization_id", row.organization_id)
    .eq("rule_id", rule.id)
    .eq("event_id", row.id)
    .eq("status", "adiado");
  // Mesmo recorte de `registrarAdiamento`: nenhum run é mais velho que o evento.
  if (row.created_at) busca = busca.gte("created_at", row.created_at);
  const { data: esperas, error: erroDaBusca } = await busca.order("created_at", {
    ascending: true,
  });
  if (erroDaBusca) {
    logger.warn(
      "[automation.engine] não foi possível procurar a espera pendente — o desfecho é gravado em linha nova (fail-open)",
      { rule_id: rule.id, organization_id: row.organization_id, error: erroDaBusca.message },
    );
  }

  // Um instante só para a linha inteira: `last_seen_at` é agora, na mesma
  // escrita em que o `status` deixa de ser `adiado`.
  const campos = {
    status: desfecho.status,
    actions_result: desfecho.actions_result,
    last_seen_at: new Date().toISOString(),
  };

  const pendentes = (erroDaBusca ? [] : (esperas ?? [])) as Array<{ id: string }>;
  if (pendentes.length) {
    const [convertida, ...sobras] = pendentes;
    const { error } = await admin
      .from("automation_rule_runs")
      // O contato entra quando o evento deixa resolvê-lo. Nulo não SOBRESCREVE
      // o que a linha já tinha (a espera nasce sem contato —
      // `registrarAdiamento` não o grava), e é por isso que ele não está em
      // `campos`: no INSERT de baixo ele entra explícito, como em `origin/main`.
      .update({ ...campos, ...(desfecho.contact_id ? { contact_id: desfecho.contact_id } : {}) })
      .eq("organization_id", row.organization_id)
      .eq("id", convertida!.id);
    if (error) {
      return {
        id: convertida!.id,
        convertida: false,
        error: `não foi possível converter a espera no desfecho: ${error.message}`,
      };
    }
    if (sobras.length) {
      const { error: erroDasSobras } = await admin
        .from("automation_rule_runs")
        .delete()
        .eq("organization_id", row.organization_id)
        .in("id", sobras.map((s) => s.id));
      if (erroDasSobras) {
        logger.error("[automation.engine] não foi possível descartar a espera duplicada", {
          rule_id: rule.id,
          organization_id: row.organization_id,
          error: erroDasSobras.message,
        });
      }
    }
    return { id: convertida!.id, convertida: true, error: null };
  }

  const { data, error } = await admin
    .from("automation_rule_runs")
    .insert({
      organization_id: row.organization_id,
      rule_id: rule.id,
      event_id: row.id,
      // O contato da execução (#2974): é esta linha que barra a segunda
      // passagem do MESMO contato por esta regra. Nulo quando o evento não
      // deixa resolvê-lo — e nulo não casa com nada, que é o fail-open. Escrito
      // explícito, como em `origin/main`: a linha SEM contato também precisa
      // dizer isso.
      contact_id: desfecho.contact_id,
      ...campos,
    })
    .select("id")
    .maybeSingle();
  if (error) return { id: null, convertida: false, error: error.message };
  return { id: (data as { id?: string } | null)?.id ?? null, convertida: false, error: null };
}

/**
 * AS DECISÕES DE PULAR CONGELADAS NAS ESPERAS DESTE EVENTO.
 *
 * Quando uma regra adia o evento, a vizinha `nao_enviar` só executa na volta —
 * e aí o compromisso pode ter passado (ou sido concluído), a agenda diz "sem
 * compromisso" e ela ENVIARIA. Por isso a decisão de pular é tomada na
 * pré-checagem e gravada na linha de espera (`pular_por_agenda`); na volta ela
 * vale sem reler a agenda. Regra → `appointment_id` do compromisso que decidiu.
 *
 * Se uma gravação falhou, as decisões já registradas ainda valem. Para uma
 * regra que ficou sem marca, a agenda é reavaliada na volta.
 */
async function pulosCongeladosNoEvento(
  admin: SupabaseClient,
  row: EventRow,
): Promise<{ pulos: Map<string, string | null> } | { error: string }> {
  let query = admin
    .from("automation_rule_runs")
    .select("actions_result")
    .eq("organization_id", row.organization_id)
    .eq("event_id", row.id)
    .eq("status", "adiado");
  // Nenhum run é mais velho que o evento; o limite deixa o índice por (org, created_at) trabalhar.
  if (row.created_at) query = query.gte("created_at", row.created_at);
  const { data, error } = await query;
  if (error) return { error: error.message };
  const pulos = new Map<string, string | null>();
  for (const run of (data ?? []) as Array<{ actions_result: Array<{ detail?: { pular_por_agenda?: unknown } }> | null }>) {
    const marca = run.actions_result?.[0]?.detail?.pular_por_agenda;
    if (!marca || typeof marca !== "object") continue;
    for (const [regra, compromisso] of Object.entries(marca)) {
      pulos.set(regra, typeof compromisso === "string" ? compromisso : null);
    }
  }
  return { pulos };
}

/** A regra tem um passo que escolheu "não enviar" quando há compromisso (#3813). */
function regraPulaPelaAgenda(rule: RuleRow): boolean {
  return (rule.actions ?? []).some((action) => lerEscolhaNoEnvio(action.config) === "nao_enviar");
}

/** O contato do evento, quando ele existe — direto ou via conversa. */
async function contatoDoEvento(
  admin: SupabaseClient,
  row: EventRow,
): Promise<string | null> {
  const direto = typeof row.payload.contact_id === "string" ? row.payload.contact_id : null;
  if (direto) return direto;
  const conversa =
    typeof row.payload.conversation_id === "string" ? row.payload.conversation_id : null;
  if (!conversa) return null;
  const { data } = await admin
    .from("conversations")
    .select("contact_id")
    .eq("id", conversa)
    .eq("organization_id", row.organization_id)
    .maybeSingle();
  return (data as { contact_id?: string } | null)?.contact_id ?? null;
}

/**
 * A REGRA PEDIU "NO MÁXIMO UMA VEZ POR CONTATO"? (#2974)
 *
 * Chave do `trigger_config`, booleana (o schema da API recusa o resto). Ausente
 * ou `false` = o comportamento de sempre — a regra roda em todo evento que casa
 * —, e é isso que faz esta entrega não mexer com quem não ligou a opção.
 */
export function regraRodaUmaVezPorContato(rule: Pick<RuleRow, "trigger_config">): boolean {
  return rule.trigger_config?.uma_vez_por_contato === true;
}

/**
 * O INTERVALO MÍNIMO POR CONTATO (#2974, fatia 2).
 *
 * `repetir_apos_horas` — inteiro de 1 a 720 (30 dias). Ausente, `null` ou valor
 * torto = SEM intervalo, e aí vale o que já existia (a regra roda em todo evento
 * que casa, ou uma vez por contato se aquele booleano estiver ligado).
 *
 * A leitura mora em `lib/automation/limite-por-contato.ts` porque a TELA lê a
 * mesma chave: duas leituras divergem no primeiro conserto que só um lado
 * recebe.
 *
 * ⚠️ QUANDO AS DUAS VIÊM, O INTERVALO VENCE (ver `barreiraPorContato`). A tela
 * não deixa configurar as duas — o campo do intervalo desabilita com "uma vez
 * por contato" ligado —, mas a API aceita `trigger_config` cru, e uma regra que
 * diga as duas coisas precisa de UMA resposta. A do intervalo é a mais
 * específica ("não repetir por N horas") e é a que continua fazendo sentido
 * depois da janela; o desfecho registra `intervalo_por_contato`, que é como a
 * aba Atividade mostra qual régua barrou.
 */
export function intervaloPorContatoHoras(
  rule: Pick<RuleRow, "trigger_config">,
): number | null {
  return horasDoIntervaloNaConfig(rule.trigger_config);
}

/**
 * O contato hidratado no CONTEXTO — o do lead do evento, do compromisso, do
 * aniversário.
 *
 * É o segundo caminho, e existe porque `contatoDoEvento` só olha o payload
 * (`contact_id`/`conversation_id`): um `lead.created` traz o contato PELO LEAD,
 * e sem este fallback a opção seria silenciosamente inútil justamente no
 * gatilho de contato novo, que é o caso da issue.
 */
function contatoDoContexto(context: Record<string, unknown>): string | null {
  const id = (context.contact as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : null;
}

/**
 * O ESTADO PERSISTIDO: esta regra já tem execução registrada para este contato?
 *
 * A pergunta vai ao BANCO, nunca a uma memória do processo — é o que faz a
 * decisão sobreviver a reinício do worker (e a decisão de um evento alcançar o
 * próximo, que chega numa execução nova). Qualquer linha da regra com este
 * `contact_id` conta: a opção é "no máximo UMA VEZ", não "até conseguir".
 * Quem quer "de novo depois de um tempo" usa o INTERVALO
 * (`repetir_apos_horas`), que é a segunda fatia da issue e tem régua própria
 * (`regraRodouNasUltimasHoras`).
 *
 * FAIL-OPEN na leitura: se a consulta falhar, a regra roda como sempre rodou.
 * Negar por erro de leitura esconderia automação legítima sem deixar rastro do
 * porquê; o erro sai no log.
 *
 * Ela é o CAMINHO RÁPIDO, não o árbitro da corrida: o caso comum é o contato que
 * JÁ executou, e aí a regra morre aqui, sem tocar no banco de novo. Quem decide a
 * corrida entre dois drenos simultâneos é a RESERVA
 * (`reservarExecucaoPorContato`), tomada depois das condições e antes de
 * executar — consultar e depois executar são dois passos, e entre eles cabia
 * outro dreno.
 */
async function regraJaRodouParaOCntato(
  admin: SupabaseClient,
  organizationId: string,
  ruleId: string,
  contactId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("automation_rule_runs")
    // `limit(1)` + lista, NUNCA `maybeSingle()`: um contato pode ter VÁRIAS
    // linhas desta regra (cada mensagem dele que casou deixa uma, inclusive a
    // da própria decisão de bloqueio), e o `maybeSingle` do PostgREST responde
    // ERRO quando há mais de uma — erro que, no fail-open, voltaria a rodar a
    // regra que deveria estar bloqueada.
    .select("id")
    .eq("organization_id", organizationId)
    .eq("rule_id", ruleId)
    .eq("contact_id", contactId)
    .limit(1);
  if (error) {
    logger.warn(
      "[automation.engine] não foi possível conferir o limite por contato — a regra segue (fail-open)",
      { rule_id: ruleId, organization_id: organizationId, error: error.message },
    );
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

/**
 * O INTERVALO MÍNIMO: esta regra já rodou para este contato nas últimas N horas?
 *
 * Mesma doutrina da pergunta de uma-vez — o BANCO é a memória, nunca o processo
 * —, com uma diferença que decide a fatia inteira: a janela é MÓVEL, e a linha
 * que a move é só a de uma execução que DE FATO aconteceu.
 *
 * ═══ Por que `status in (success, partial)` e não "qualquer linha" ═══
 *
 * O bloqueio por limite também grava linha (`failed`, todas as ações `skipped`).
 * Se ela contasse, cada tentativa barrada ROLARIA a janela para frente: o
 * contato que volta ao anúncio toda hora — exatamente o caso da issue — nunca
 * mais receberia nada, e "não repetir por 24 h" viraria "uma vez para sempre"
 * por um caminho que ninguém vê na tela. É a mesma armadilha que faz um
 * `while` com `continue` não terminar.
 *
 * `adiado` também não conta, e por um motivo diferente: nada chegou ao cliente
 * e o PRÓPRIO evento volta (`retry_at`) — contar a linha do adiamento barraria
 * a retomada dela mesma.
 *
 * `failed` de verdade (todas as ações tentaram e falharam) não conta pelo mesmo
 * espírito: nada saiu, e a próxima entrada do contato pode tentar de novo.
 *
 * FAIL-OPEN na leitura, como a de uma-vez: erro de consulta não cala automação,
 * e o log diz que foi isso.
 */
async function regraRodouNasUltimasHoras(
  admin: SupabaseClient,
  organizationId: string,
  ruleId: string,
  contactId: string,
  horas: number,
): Promise<boolean> {
  const desde = new Date(Date.now() - horas * 60 * 60 * 1000).toISOString();
  const { data, error } = await admin
    .from("automation_rule_runs")
    // `limit(1)` + lista pelo mesmo motivo da consulta de uma-vez: o
    // `maybeSingle` do PostgREST responde ERRO quando há mais de uma linha, e
    // no fail-open isso devolveria "não rodou" para o caso que ele existe para
    // barrar.
    .select("id")
    .eq("organization_id", organizationId)
    .eq("rule_id", ruleId)
    .eq("contact_id", contactId)
    .in("status", ["success", "partial"])
    .gte("created_at", desde)
    .limit(1);
  if (error) {
    logger.warn(
      "[automation.engine] não foi possível conferir o intervalo por contato — a regra segue (fail-open)",
      { rule_id: ruleId, organization_id: organizationId, error: error.message },
    );
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

/**
 * A RESERVA NO BANCO — a chave (regra, contato) tomada ANTES de executar (#2974).
 *
 * A leitura acima é o CAMINHO RÁPIDO, e não o árbitro: ela responde "esta regra
 * já rodou para este contato?" sobre o estado que EXISTE, e o caso comum (o
 * contato que já executou) morre ali, sem chegar aqui. O que ela não faz é
 * RESERVAR: consultar e depois executar são dois passos, e entre eles cabe
 * outro dreno. O laço do worker e o cron drenam o `event_log` em paralelo e,
 * numa instalação sem worker, o dreno roda dentro da própria requisição de
 * captação — dois `lead.created` do MESMO contato (o "reenviou porque demorou"
 * da issue) chegam aos dois drenos ao mesmo tempo, os dois leem "nunca rodou",
 * os dois executam, e a sequência sai duas vezes.
 *
 * Aqui a decisão é ATÔMICA: `insert ... on conflict do nothing` sobre a chave
 * única `(organization_id, rule_id, contact_id)` — que é o que
 * `.upsert(…, { ignoreDuplicates: true })` manda no fio (`on_conflict=` +
 * `resolution=ignore-duplicates`). Quem consegue o insert
 * executa; quem não consegue não executa e só registra o bloqueio. Não há
 * janela entre decidir e executar, porque a decisão É a escrita.
 *
 * FAIL-OPEN no erro que NÃO é a chave tomada (banco fora do ar, por exemplo):
 * negar por erro de escrita esconderia automação legítima sem deixar rastro do
 * porquê — a mesma doutrina da leitura acima, e o log diz que foi isso. A chave
 * já tomada NÃO é erro: com `ignoreDuplicates` o PostgREST responde 201 com
 * lista vazia, e é por aí que "não reservei" chega.
 */
async function reservarExecucaoPorContato(
  admin: SupabaseClient,
  row: EventRow,
  rule: RuleRow,
  contactId: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("automation_rule_contact_claims")
    .upsert(
      {
        organization_id: row.organization_id,
        rule_id: rule.id,
        contact_id: contactId,
        event_id: row.id,
      },
      { onConflict: "organization_id,rule_id,contact_id", ignoreDuplicates: true },
    )
    .select("id")
    .maybeSingle();
  if (error) {
    logger.warn(
      "[automation.engine] não foi possível reservar a execução única do contato — a regra segue (fail-open)",
      { rule_id: rule.id, organization_id: row.organization_id, error: error.message },
    );
    return true;
  }
  // Lista vazia = a chave já era de outro dreno (foi `on conflict do nothing`),
  // e o `maybeSingle` traduz isso em `data` nulo. Ninguém executa duas vezes.
  return data !== null;
}

/**
 * A DECISÃO DE NÃO RODAR, gravada com a razão (#2974).
 *
 * Duas réguas podem decidir isto — "no máximo uma vez por contato" e "não
 * repetir por N horas" —, e `motivo` é qual delas: vai nas ações (`skipped`) e
 * no agregador, que é o que a tela lê para dizer POR QUE a regra não rodou.
 * Inventar um código só para as duas ("limite_por_contato") perderia a única
 * informação de que quem montou a regra precisa para ajustar o N.
 *
 * Mesmo desenho de `registrarAdiamento`: um run que registra o que aconteceu em
 * vez de o evento sumir sem deixar linha. Aqui nada foi tentado e nada vai
 * chegar — por isso as ações saem como `skipped` com `error:
 * uma_vez_por_contato`, e o agregador (`statusDoRun`, o MESMO do run normal)
 * fecha o estado como `failed`: a doutrina do motor é que `skipped` conta junto
 * de `failed`, porque as duas significam "não saiu, e a fila não resolve
 * sozinha". Sem esta linha, "não apareceu nada na Atividade" e "a regra não
 * rodou" voltariam a ser a mesma tela — o defeito que originou o `adiado`
 * (migration 0175).
 *
 * Não mexe em `run_count`/`last_run_at`: a regra NÃO rodou, e o contador
 * informativo não pode dizer que sim.
 */
async function registrarBloqueioPorLimite(
  admin: SupabaseClient,
  row: EventRow,
  rule: RuleRow,
  contactId: string,
  motivo: MotivoDoBloqueio,
): Promise<void> {
  const results: ActionResultDetail[] = (rule.actions ?? []).map((action) => ({
    type: action.type,
    status: "skipped" as const,
    error: motivo,
  }));
  // #6184: o bloqueio também FECHA a espera pendente do par (regra, evento).
  // As duas linhas podem coexistir: a leitura de "uma vez por contato" conta
  // QUALQUER linha da regra com aquele `contact_id`, inclusive a de um evento
  // anterior, e a espera nasce sem contato (`registrarAdiamento`) — então uma
  // regra que esperava ESTE evento e perdeu a chave para um evento vizinho
  // ficaria com a espera órfã ao lado do bloqueio, os dois cartões de novo.
  const gravado = await gravarDesfechoNoEvento(admin, row, rule, {
    status: statusDoRun(results),
    actions_result: resultadosParaRecibo(results),
    contact_id: contactId,
  });
  if (gravado.error) {
    logger.error("[automation.engine] não foi possível registrar o bloqueio por contato", {
      rule_id: rule.id,
      organization_id: row.organization_id,
      error: gravado.error,
    });
  }
}

/**
 * O estado do run a partir do desfecho de cada ação.
 *
 * Esta função é a única fonte da regra: o run normal e o registro da decisão de
 * bloqueio por contato passam os dois por ela. A doutrina inteira está no
 * comentário do call site, em `runAutomationForEvent`.
 */
export function statusDoRun(
  results: readonly ActionResultDetail[],
): "success" | "partial" | "failed" | "adiado" {
  const naoEnviadas = results.filter((r) => r.status === "failed" || r.status === "skipped").length;
  const adiados = results.filter((r) => r.status === "postponed").length;
  return naoEnviadas > 0
    ? naoEnviadas === results.length
      ? "failed"
      : "partial"
    : adiados > 0
      ? "adiado"
      : "success";
}

/**
 * Verdadeiro quando o evento é de um contato pessoal (spec 21, caminho 8).
 *
 * Fail-open de propósito: sem conseguir resolver o contato, a regra segue o
 * caminho de sempre — calar por falta de leitura esconderia automação legítima
 * sem deixar rastro do porquê.
 */
async function eventoEhDeContatoPessoal(
  admin: SupabaseClient,
  row: EventRow,
): Promise<boolean> {
  try {
    const contatoId = await contatoDoEvento(admin, row);
    if (!contatoId) return false;
    const { data } = await admin
      .from("contacts")
      .select("is_personal")
      .eq("id", contatoId)
      .eq("organization_id", row.organization_id)
      .maybeSingle();
    return (data as { is_personal?: boolean } | null)?.is_personal === true;
  } catch {
    return false;
  }
}

/**
 * O desfecho gravado no evento consumido quando a LEITURA barrou por contato.
 *
 * Um evento pode casar várias regras, e cada uma pode ser barrada por uma régua
 * diferente. O `detail` é um só: quando o intervalo está entre os motivos, ele
 * é o que sai — é a régua mais estreita, e é a que diz quando a regra volta a
 * valer. As linhas de bloqueio (a aba Atividade) continuam dizendo, regra por
 * regra, qual foi a de cada uma.
 */
function detailDoBloqueio(motivos: readonly MotivoDoBloqueio[]): string {
  if (!motivos.length) return "no_match";
  return motivos.includes("intervalo_por_contato") ? "intervalo_por_contato" : "uma_vez_por_contato";
}

interface RegrasDoEvento {
  /** As que rodam, na ordem em que rodam. */
  applicable: RuleRow[];
  barradasPeloLimite: Array<{ rule: RuleRow; motivo: MotivoDoBloqueio }>;
  context: Record<string, unknown>;
  contatoIdDoEvento: string | null;
}

/**
 * Quais regras este evento faz rodar. Só lê: o motor grava e executa depois, e a
 * prévia de uma mudança pergunta o mesmo antes de ela acontecer. `negocioDepois`
 * é o negócio como ficaria — na prévia o banco ainda tem a etapa antiga.
 */
export async function selecionarRegrasDoEvento(
  admin: SupabaseClient,
  row: EventRow,
  negocioDepois?: Record<string, unknown>,
): Promise<{ fim: HandlerResult } | RegrasDoEvento> {
  const requestId = row.metadata?.request_id;
  const causedByRule =
    Boolean(row.metadata?.caused_by_rule) || (typeof requestId === "string" && requestId.startsWith("rule:"));
  if (causedByRule) {
    return { fim: { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "caused_by_rule" } };
  }

  // ── O GATILHO que este evento representa (#4900) ─────────────────────────
  //
  // `event_type` E o nome do gatilho: a regra grava `ai.case_opened`, que é o
  // nome que o barramento publica desde a 0148. Não há tradução — o banco
  // recusa o nome sem ponto no CHECK de `automation_rules.trigger_event`, então
  // a regra e o evento têm de falar a mesma língua.
  const gatilho = row.event_type;

  const expectedKind = EXPECTED_ENTITY_KIND[gatilho];
  if (expectedKind && entidadeDoEvento(row) !== expectedKind) {

    return { fim: { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "entity_kind_mismatch" } };
  }

  // ── O PAYLOAD QUE A AÇÃO PRECISA (#4900) ─────────────────────────────────
  //
  // Gatilho de caso carrega `contact_id` (o dono do card) e `status` (o
  // desfecho). Sem o contato não há card a mover, e criar um card SEM contato
  // seria pior que não agir: o motor pula e DIZ o campo que faltou, como faz
  // com a entidade errada. Gatilho que não declara payload exigido não passa
  // por aqui (devolve `null`).
  const faltandoNoPayload = campoFaltandoNoPayload(gatilho, row.payload);
  if (faltandoNoPayload) {
    return {
      fim: {
        consumer_key: AUTOMATION_CONSUMER_KEY,
        status: "skipped",
        detail: `payload_incompleto:${faltandoNoPayload}`,
      },
    };
  }

  // Contato pessoal (spec 21, caminho 8): evento de pessoal não casa com regra
  // nenhuma — nem webhook externo sai por ele.
  if (await eventoEhDeContatoPessoal(admin, row)) {
    return { fim: { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "contato_pessoal" } };
  }

  const { data: rules, error } = await admin
    .from("automation_rules")
    .select("id, name, conditions, actions, trigger_config")
    .eq("organization_id", row.organization_id)
    // Pelo gatilho, que é o `event_type` — a regra grava exatamente o nome do
    // evento (`ai.case_opened`).
    .eq("trigger_event", gatilho)
    .eq("is_active", true)
    .order("created_at", { ascending: true });
  if (error) {
    return { fim: { consumer_key: AUTOMATION_CONSUMER_KEY, status: "error", detail: error.message } };
  }
  const todas = (rules ?? []) as unknown as RuleRow[];
  if (!todas.length) {
    return { fim: { consumer_key: AUTOMATION_CONSUMER_KEY, status: "ok", detail: "no_rules" } };
  }

  // ═══ EVENTO DIRIGIDO: A REGRA QUE O RELÓGIO APONTOU ═══
  //
  // O gatilho de data do funil (`lead.date_field_due`) não nasce de uma ação de
  // ninguém: quem o emite é a varredura `cron/lead-date-field-due`, e ela sabe
  // PARA QUAL REGRA — o payload traz `rule_id`. Sem este recorte, duas regras do
  // mesmo gatilho com `dias` diferentes (240 dias antes do casamento e 60
  // depois dele) rodariam as duas no mesmo evento, porque aqui só se casa
  // `event_type`: a confirmação de entrega sairia junto com o aviso de 240 dias.
  //
  // Todo outro gatilho emite payload sem `rule_id`, então `regraDoEvento`
  // devolve `null` e a seleção segue exatamente como sempre foi: todas as
  // regras ativas daquele tipo.
  const regraApontada = regraDoEvento(row.payload);
  const matched = regraApontada ? todas.filter((r) => r.id === regraApontada) : todas;
  if (!matched.length) {
    return { fim: { consumer_key: AUTOMATION_CONSUMER_KEY, status: "ok", detail: "no_rules" } };
  }

  const context = await buildContext(admin, row);
  if (negocioDepois && context.lead) Object.assign(context.lead, negocioDepois);
  // O pré-check acima só acha o contato pelo payload (`contact_id`/`conversation_id`).
  // O aniversário (`contact.birthday`) traz o contato em `entity_id`, e o evento de
  // negócio ou de compromisso traz o contato pelo lead/compromisso: o contexto
  // hidratado é quem os alcança.
  if ((context.contact as { is_personal?: boolean } | undefined)?.is_personal === true) {
    return { fim: { consumer_key: AUTOMATION_CONSUMER_KEY, status: "skipped", detail: "contato_pessoal" } };
  }
  const lead = context.lead as
    | { source_metadata?: Record<string, unknown> | null }
    | undefined;
  const webhookSourceId = lead?.source_metadata?.webhook_source_id;

  // ═══ "NO MÁXIMO UMA VEZ POR CONTATO" (#2974) ═══
  //
  // O contato do evento vem do PAYLOAD (`contatoDoEvento`) e, se o payload não
  // o traz, do contexto hidratado — o lead, o compromisso, o aniversário. Sem
  // contato resolvível não há o que contar, e aí a regra segue como sempre foi
  // (fail-open, declarado no gate abaixo): calar por falta de leitura
  // esconderia automação legítima, e é o mesmo desfecho do evento de contato
  // pessoal indisponível.
  const contatoIdDoEvento = (await contatoDoEvento(admin, row)) ?? contatoDoContexto(context);

  // ═══ OS FATOS DO CONTATO, UMA LEITURA POR AVALIAÇÃO (#3814) ═══
  //
  // As condições "contato tem follow-up vivo" e "contato tem horário marcado"
  // não moram no evento: são estado de `followup_enrollments` e de
  // `calendar_appointments`. A leitura é feita AQUI, uma vez, e entregue pronta
  // ao avaliador — que continua síncrono. Dentro do laço de regras seria uma
  // consulta por regra (o N+1 que a condição existe para evitar), e no laço de
  // condições uma por condição.
  //
  // Só se pergunta quando alguma regra casada USA estas condições: uma
  // instalação sem nenhuma regra assim não ganha duas idas ao banco por evento.
  // Sem contato resolvível não há o que perguntar — e o avaliador trata a
  // ausência como "não sei" (falso), nunca como "não tem".
  const fatosDoContato =
    contatoIdDoEvento && matched.some((rule) => usaFatosDoContato(rule.conditions ?? []))
      ? await carregarFatosDoContato(admin, row.organization_id, contatoIdDoEvento)
      : null;

  // ═══ OS FATOS DO CHECKLIST, UMA LEITURA POR AVALIAÇÃO (#4717 item 5) ═══
  //
  // "O checklist deste card está concluído?" é estado de `crm_lead_activities`
  // (a aplicação e as marcações) e de `crm_tasks` — nada disso mora no evento.
  // A leitura é UMA por avaliação, e só quando alguma regra casada usa a
  // condição: instalação sem regra assim não ganha leitura nenhuma por evento.
  // O negócio vem do CONTEXTO hidratado (`context.lead`), que é quem o
  // `lead.updated`, o gatilho de data e o de silêncio enchem.
  const leadIdDoEvento = (context.lead as { id?: unknown } | undefined)?.id;
  const fatosDoChecklist =
    typeof leadIdDoEvento === "string" &&
    matched.some((rule) => usaFatosDoChecklist(rule.conditions ?? []))
      ? await carregarFatosDoChecklist(portaDaAplicacao(), {
          organizationId: row.organization_id,
          leadId: leadIdDoEvento,
        })
      : null;

  // A pergunta ao banco é feita UMA vez por regra, antes do filtro (o filtro é
  // síncrono e não pode esperar): quem já rodou para este contato está aqui.
  //
  // ═══ QUAL DAS DUAS RÉGUAS VALE, POR REGRA (#2974) ═══
  //
  // O INTERVALO tem precedência: regra que diga `repetir_apos_horas` E
  // `uma_vez_por_contato` é medida pela janela (a tela nem deixa configurar as
  // duas; a API aceita as duas). A pergunta muda com a régua — "já rodou alguma
  // vez?" versus "rodou nas últimas N horas?" —, e a resposta é gravada como
  // MOTIVO, para a tela poder dizer qual delas barrou.
  const motivoDoBloqueio = new Map<string, MotivoDoBloqueio>();
  for (const rule of matched) {
    if (!contatoIdDoEvento) continue;
    const horas = intervaloPorContatoHoras(rule);
    if (horas !== null) {
      if (await regraRodouNasUltimasHoras(admin, row.organization_id, rule.id, contatoIdDoEvento, horas)) {
        motivoDoBloqueio.set(rule.id, "intervalo_por_contato");
      }
      continue;
    }
    if (!regraRodaUmaVezPorContato(rule)) continue;
    if (await regraJaRodouParaOCntato(admin, row.organization_id, rule.id, contatoIdDoEvento)) {
      motivoDoBloqueio.set(rule.id, "uma_vez_por_contato");
    }
  }

  const barradasPeloLimite: Array<{ rule: RuleRow; motivo: MotivoDoBloqueio }> = [];
  const applicable = matched.filter((rule) => {
    // O recorte do GATILHO (fonte do negócio, post + palavra do comentário)
    // mora num registro por tipo de evento — `recorte-do-gatilho.ts`. Aqui só se
    // pergunta; um `if` por gatilho dentro desta seleção envelheceria em cadeia.
    if (
      !recorteDoGatilhoCasa(row.event_type, rule.trigger_config, row.payload, { webhookSourceId })
    ) {
      return false;
    }
    if (!evaluateConditions(rule.conditions ?? [], context, fatosDoContato, fatosDoChecklist)) return false;
    const temLimite =
      regraRodaUmaVezPorContato(rule) || intervaloPorContatoHoras(rule) !== null;
    if (temLimite && !contatoIdDoEvento) {
      // FAIL-OPEN: sem contato resolvível a regra segue como hoje e o run
      // grava `contact_id` nulo — que é o rastro de que a conferência não
      // pôde ser feita.
      logger.warn(
        "[automation.engine] regra com limite por contato sem contato resolvível — segue como sempre (fail-open)",
        {
          rule_id: rule.id,
          organization_id: row.organization_id,
          event_id: row.id,
          event_type: row.event_type,
        },
      );
      return true;
    }
    const motivo = motivoDoBloqueio.get(rule.id);
    if (motivo) {
      barradasPeloLimite.push({ rule, motivo });
      return false;
    }
    return true;
  });

  return { applicable, barradasPeloLimite, context, contatoIdDoEvento };
}

export async function runAutomationForEvent(
  admin: SupabaseClient,
  row: EventRow,
): Promise<HandlerResult> {
  const serviceBoundaries = new Map<string, Promise<ServiceBoundary>>();
  const selecao = await selecionarRegrasDoEvento(admin, row);
  if ("fim" in selecao) return selecao.fim;
  const { applicable, barradasPeloLimite, context, contatoIdDoEvento } = selecao;

  // A decisão fica REGISTRADA, ainda que nada tenha rodado: quem montou a regra
  // precisa ver na aba Atividade que ela pulou este contato de propósito.
  //
  // Registrar o bloqueio FECHA a espera do par (#6184), e é na linha da espera
  // que mora a decisão `nao_enviar` congelada para a vizinha (#3813). Por isso,
  // quando alguma regra ainda vai rodar, o registro espera a passagem chegar à
  // execução: uma passagem que volta a esperar, ou que falha, não fecha nada —
  // senão a passagem seguinte do mesmo evento perderia o pulo. Sem regra para
  // rodar, nenhuma vizinha lê pulo, e o registro sai aqui mesmo.
  const registrarBarradasPeloLimite = async () => {
    for (const { rule, motivo } of barradasPeloLimite) {
      if (contatoIdDoEvento) await registrarBloqueioPorLimite(admin, row, rule, contatoIdDoEvento, motivo);
    }
  };

  if (!applicable.length) {
    await registrarBarradasPeloLimite();
    return {
      consumer_key: AUTOMATION_CONSUMER_KEY,
      status: "ok",
      detail: detailDoBloqueio(barradasPeloLimite.map((b) => b.motivo)),
    };
  }

  // Pré-checagem de postpone (throttle etc.): all-or-nothing ANTES de executar
  // qualquer ação — reexecução parcial no retry seria pior que atraso.
  //
  // O tudo-ou-nada adia também a regra `nao_enviar` vizinha, e ela não pode
  // decidir só na volta (ver `pulosCongeladosNoEvento`): por isso, depois do
  // primeiro adiamento, só ela ainda é consultada — as demais seguem como
  // sempre, sem pergunta nenhuma. A regra adiada por conta própria não congela
  // nada: sozinha, ela também reavaliaria na volta.
  let adiamento: {
    rule: RuleRow;
    actionType: string;
    until: string;
    espera: { reason: string; explicacao: string };
  } | null = null;
  const puladasPelaAgenda = new Map<string, string | null>();
  for (const rule of applicable) {
    if (adiamento && !regraPulaPelaAgenda(rule)) continue;
    let adiouAPropria = false;
    for (const action of rule.actions ?? []) {
      // A ação parada no assistido não roda agora: não pode adiar o evento inteiro.
      if (acaoFicaParada(row, action)) continue;
      const executor = getAction(action.type);
      if (!executor?.postponeUntil) continue;
      const until = await executor.postponeUntil(
        {
          admin, serviceBoundaries, organizationId: row.organization_id, ruleId: rule.id, ruleName: rule.name, event: row, context, requestId: row.id,
          anotarPuloPelaAgenda: (appointmentId) => puladasPelaAgenda.set(rule.id, appointmentId),
        },
        action.config ?? {},
      );
      if (until) {
        adiouAPropria = true;
        adiamento ??= { rule, actionType: action.type, until, espera: executor.espera ?? ESPERA_DA_JANELA };
        break;
      }
    }
    if (adiouAPropria) puladasPelaAgenda.delete(rule.id);
  }
  if (adiamento) {
    // A ESPERA É UM ESTADO, e um estado que ninguém vê é indistinguível de
    // morte. Sem esta linha o evento sumia até a janela reabrir e a aba
    // Atividade não mostrava NADA — para quem montou a regra, "não apareceu
    // nada" e "não rodou" são a mesma tela (migration 0175).
    await registrarAdiamento(
      admin,
      row,
      adiamento.rule,
      adiamento.actionType,
      adiamento.until,
      puladasPelaAgenda,
      adiamento.espera,
    );
    return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "retry", retry_at: adiamento.until };
  }

  // Só a regra `nao_enviar` pode ter decisão congelada; sem ela, nenhuma leitura
  // a mais. Falha de leitura é `error` — executar às cegas poderia enviar o que
  // a regra mandou não enviar. Vem ANTES da reserva: um `error` depois dela
  // deixaria a chave do contato tomada, e o retry se barraria sozinho.
  let pulosCongelados = new Map<string, string | null>();
  if (applicable.some(regraPulaPelaAgenda)) {
    const lidos = await pulosCongeladosNoEvento(admin, row);
    if ("error" in lidos) return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "error", detail: lidos.error };
    pulosCongelados = lidos.pulos;
  }

  // Só agora, com o adiamento descartado e os pulos já lidos, o bloqueio pode
  // fechar a espera do par (ver `registrarBarradasPeloLimite`).
  await registrarBarradasPeloLimite();

  // ═══ A RESERVA ANTES DE EXECUTAR (#2974) ═══
  //
  // A pré-checagem de adiamento acima vem ANTES de propósito: o adiamento devolve
  // o evento para a hora marcada (`retry_at`), e reservar antes disso consumiria
  // a única execução do contato sem nada ter saído — a regra esperaria a janela
  // e, quando ela reabrisse, encontraria a própria reserva e não rodaria nunca.
  //
  // Daqui para baixo a chave (regra, contato) está tomada, e o SEGUNDO dreno do
  // mesmo contato não executa: ele registra o bloqueio e o evento segue sem nada
  // sair. Sem contato resolvível não há chave a tomar, e aí não há o que reservar
  // (fail-open já declarado no filtro acima).
  const barradasPelaReserva: RuleRow[] = [];
  if (contatoIdDoEvento) {
    for (const rule of applicable) {
      // O INTERVALO não tem reserva, e é de propósito: a chave da tabela de
      // reservas não se solta (é isso que faz "uma vez" valer), enquanto a do
      // intervalo PRECISA soltar quando a janela termina. Quem decide ali é a
      // leitura acima; o preço é que dois drenos simultâneos do mesmo contato
      // podem executar os dois dentro da janela — a corrida que a reserva fecha
      // para "uma vez" fica aberta aqui, e está declarada no PR.
      if (intervaloPorContatoHoras(rule) !== null) continue;
      if (!regraRodaUmaVezPorContato(rule)) continue;
      if (!(await reservarExecucaoPorContato(admin, row, rule, contatoIdDoEvento))) {
        barradasPelaReserva.push(rule);
      }
    }
    for (const rule of barradasPelaReserva) {
      await registrarBloqueioPorLimite(admin, row, rule, contatoIdDoEvento, "uma_vez_por_contato");
    }
  }

  const paraExecutar = applicable.filter((rule) => !barradasPelaReserva.includes(rule));
  if (!paraExecutar.length) {
    // Toda regra que casou perdeu a corrida pela chave do contato. O desfecho é o
    // MESMO do bloqueio decidido na leitura (`detail: uma_vez_por_contato`) — a
    // diferença é só onde a corrida foi decidida: lá, sobre o estado gravado;
    // aqui, no próprio insert. O que a Atividade mostra são as linhas de bloqueio
    // gravadas acima.
    return {
      consumer_key: AUTOMATION_CONSUMER_KEY,
      status: "ok",
      detail: "uma_vez_por_contato",
    };
  }

  for (const rule of paraExecutar) {
    const results: ActionResultDetail[] = [];
    // O índice é o da lista INTEIRA — a posição do resultado em
    // `actions_result` e parte do id da entrega do webhook (#1529).
    for (const [indiceDaAcao, action] of (rule.actions ?? []).entries()) {
      const executor = getAction(action.type);
      if (!executor) {
        results.push({ type: action.type, status: "failed", error: "unknown_action" });
        continue;
      }
      // Defesa em profundidade do veto de #1528: a regra pode ter chegado por
      // outra porta que não o schema (SQL, import). Regravar o lead aqui
      // reemitiria o próprio gatilho, sem marca de anti-laço.
      if (acoesQueFechamLaco(row.event_type, [action]).length) {
        results.push({ type: action.type, status: "skipped", error: "acao_fecharia_laco" });
        continue;
      }
      // Doc 301 = B: a IA mexeu no modo assistido, e o que fala com o cliente
      // espera alguém disparar pela Central (`parada-no-assistido.ts`).
      if (acaoFicaParada(row, action)) {
        results.push({ type: action.type, status: "skipped", error: MOTIVO_PARADA_NO_ASSISTIDO });
        continue;
      }
      try {
        results.push(
          await executor.execute(
            {
              admin,
              serviceBoundaries,
              organizationId: row.organization_id,
              ruleId: rule.id,
              ruleName: rule.name,
              event: row,
              context,
              requestId: row.id,
              actionIndex: indiceDaAcao,
              ruleActions: rule.actions ?? [],
              puloCongeladoPelaAgenda: pulosCongelados.has(rule.id)
                ? { appointment_id: pulosCongelados.get(rule.id) ?? null }
                : undefined,
            },
            action.config ?? {},
          ),
        );
      } catch (err) {
        results.push(falhaDeExecucaoParaRecibo(action.type, err));
      }
    }

    // ═══ O AGREGADOR TAMBÉM PRECISA DIZER A VERDADE ═══
    //
    // `failed === 0 ? "success"` fazia uma ação `postponed` — mensagem que ficou
    // em `queued` e NÃO chegou ao cliente — virar "Sucesso" verde na tela. É o
    // MESMO defeito que `desfecho-do-envio.ts` existe para matar, ressurgindo
    // um nível acima: a ação passou a ser honesta e quem soma continuava
    // mentindo. Conserto por instância, não por classe.
    //
    // Achado por revisão adversarial, com o cenário alcançável: instalação sem
    // o transporte de WhatsApp configurado (o caso de TODA instalação nova), a
    // janela aberta, `postponeUntil` devolve null, a ação executa, e o envio
    // termina em `queued` com `queued_reason`. É exatamente o estado congelado
    // em `tests/invariants/automation-send-whatsapp.test.ts` caso 2.
    //
    // A MESMA mentira reapareceu de novo, um degrau abaixo: `status ===
    // "skipped"` (guarda-do-contato.ts — sem contato, bloqueado, sem telefone,
    // OU sem consentimento) também não era `failed` nem `postponed`, então caía
    // no `else` e virava "Sucesso" — pra uma mensagem que nunca foi NEM
    // TENTADA. Achado pelo e2e `tests/e2e/automacao-diz-a-verdade.spec.ts`: um
    // lead de webhook genérico (sem Respondi, sem pergunta de consentimento)
    // nunca tem `consent.marketing.granted_at`, então TODO envio automático
    // pra um lead assim batia no gate de consentimento — e a tela dizia
    // "Sucesso" pra um envio que nem chegou a discar o WhatsApp. Pior que o
    // defeito original: aquele pelo menos tinha TENTADO.
    //
    // `skipped` entra junto de `failed` na contagem: as duas significam "não
    // saiu, e não é a fila que vai resolver sozinha" — a diferença entre elas
    // (uma tentou e não conseguiu, a outra nem tentou) é o `reason`/`error` que
    // a ação já registra, não o status agregado.
    //
    // A ordem importa: falha (+ skip) vence adiamento. Uma regra em que uma
    // ação falhou/pulou e outra ficou esperando é `partial` — quem lê precisa
    // saber que algo quebrou, não que está tudo a caminho.
    // (A regra em si vive em `statusDoRun`, porque o registro da decisão de
    // bloqueio por contato — #2974 — também precisa dela: duas cópias da mesma
    // régua divergem no primeiro conserto que só um lado recebe.)
    const status = statusDoRun(results);
    // #6184 — O DESFECHO TOMA O LUGAR DA ESPERA.
    //
    // Se esta regra estava esperando ESTE mesmo evento, a linha `adiado` já
    // existe e é a que a Atividade mostra como "Aguardando — nova tentativa em
    // ...". Abrir uma segunda linha deixava esse cartão na lista para sempre,
    // ao lado do run que já tinha respondido pelo evento. `gravarDesfechoNoEvento`
    // converte a espera (status, recibo final, contato, batimento) e preserva o
    // `created_at` dela; sem espera pendente, insere como sempre.
    const gravado = await gravarDesfechoNoEvento(admin, row, rule, {
      status,
      actions_result: resultadosParaRecibo(results),
      contact_id: contatoIdDoEvento,
    });
    if (gravado.error) logger.error("[automation.engine] run insert failed", { error: gravado.error });
    const runRow = gravado.id ? { id: gravado.id } : null;

    const paradas = results.filter((r) => r.error === MOTIVO_PARADA_NO_ASSISTIDO).map((r) => r.type);
    if (paradas.length && runRow?.id) {
      await avisarAcoesParadas(admin, {
        organizationId: row.organization_id,
        ruleName: rule.name,
        runId: runRow.id as string,
        tipos: paradas,
      });
    }

    // Audit só em falha/partial (spec §9) — não inflar audit em toda run.
    if (status !== "success") {
      void audit({
        action: "automation.rule_executed",
        organizationId: row.organization_id,
        resourceType: "automation_rule_run",
        resourceId: runRow?.id ?? null,
        metadata: { rule_id: rule.id, status, event_type: row.event_type },
      });
    }

    // run_count sem RPC de increment: read-modify-write é aceitável aqui
    // (contador informativo de UI, não invariante).
    const { data: cur } = await admin.from("automation_rules").select("run_count").eq("id", rule.id).maybeSingle();
    await admin
      .from("automation_rules")
      .update({ last_run_at: new Date().toISOString(), run_count: (cur?.run_count ?? 0) + 1 })
      .eq("id", rule.id);
  }

  return { consumer_key: AUTOMATION_CONSUMER_KEY, status: "ok" };
}
