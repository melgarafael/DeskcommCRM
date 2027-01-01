import { contatoRecusouOFluxo } from "@/lib/opt-out/recusa-no-fluxo";
import { fronteiraDoEnrollment } from "@/lib/followup/fronteira-do-enrollment";
import { lerContatosComInscricaoViva } from "@/lib/followup/inscricao-viva";
/**
 * Gatilho de ETAPA DO FUNIL (`trigger_config.kind='stage_change'`) — o
 * follow-up passa a nascer sozinho quando o negócio entra numa etapa escolhida.
 *
 * EVENT-DRIVEN, não time-driven, e a escolha não é gosto. "O lead entrou na
 * etapa X" É um evento, com hora e autor: já existe a linha
 * `event_log.event_type='lead.stage_changed'`. Silêncio (`silence-sweep.ts`) é
 * o contrário — AUSÊNCIA de evento por um período, que nenhuma linha registra,
 * e por isso aquele é varredura periódica. Aqui reusamos o dispatcher genérico
 * (`lib/event-log/dispatcher.ts` + `drain.ts`), como `reactivity.ts` já faz:
 * `consumed_by[]` dá idempotência de re-drain de graça, e uma falha nossa não
 * derruba o tick do motor, que roda noutra rota.
 *
 * QUEM EMITE `lead.stage_changed` (levantado no código, não presumido):
 *   - `app/api/v1/leads/[id]/move/route.ts`  — o arrasto do card no Kanban
 *   - `app/api/v1/leads/_handler.ts` (`moveLeadHandler`) — MCP e automações
 *   - `app/api/v1/leads/bulk/route.ts` — movimento em lote
 * O payload traz `from_stage_id`/`to_stage_id` e `entity_id` = id do negócio;
 * `contact_id` NÃO vem, por isso é resolvido aqui a partir do lead.
 *
 * ⚠️ NASCER NA ETAPA TAMBÉM É ENTRAR NELA (#5501). `lead.stage_changed` só
 * existe quando alguém MOVE o card; o negócio que a campanha de Prospecção cria
 * já na etapa gatilho — e o da importação e o do webhook de entrada — nasce por
 * `lead.created` (`_handler.ts:1082`, `nascimento-do-lead.ts:881`), sem
 * movimento nenhum. Antes deste corte esses negócios nunca entravam na fila:
 * 20 leads parados e a Fila zerada, medido na issue. Por isso este motor
 * consome os DOIS eventos e o `stage_id` do nascimento é a etapa de destino.
 * Não é um segundo motor: é o mesmo `aplicaGatilhoDeEtapa`, com os mesmos
 * portões e o mesmo índice de idempotência.
 *
 * ⚠️ O ASSISTENTE TAMBÉM ARMA ESTE GATILHO. `lib/leads/agent-stage-sync.ts:309`
 * emite `lead.stage_changed` no `event_log` quando a IA move o card, igual às
 * rotas HTTP de movimento — então card movido por humano e card movido pelo
 * assistente entram por aqui pelo mesmo caminho. (Este bloco já afirmou o
 * contrário, e a afirmação sobreviveu ao conserto do emissor: typecheck, lint e
 * a suíte inteira passam com um comentário falso dentro. Num arquivo em que o
 * comentário é a doutrina, isso grava modelo mental errado — o gate não lê
 * comentário, então quem lê é quem edita.)
 *
 * Regras do motor que este produtor RESPEITA (nenhuma é contornada):
 *   - **Um follow-up vivo por lead.** `idx_followup_enrollments_one_live` é
 *     org-wide `(organization_id, contact_id)`: um contato vivo em QUALQUER
 *     fluxo barra o insert. `23505` é caminho normal — vira `skipped_existing`,
 *     nunca erro.
 *   - **Gate do agente.** `decidirAgenteDoEnrollmentAutomatico` — grafo que
 *     pede IA só enrolla se algum agente PUBLICADO da org arma este pointer.
 *     Texto fixo / template segue com `agent_id` nulo, igual a `manual`.
 *   - **Trigger Postgres nunca faz HTTP.** Nada aqui roda dentro da transação
 *     do banco: o trigger só emitiu a linha, quem consome é este worker.
 *   - **Importação de planilha não inscreve.** O irmão `gatilho-lead.ts` já
 *     tinha esse corte, pelo mesmo motivo: 400 linhas viram 400 mensagens
 *     proativas de uma vez. O evento chega marcado (`metadata.via`) e o
 *     descarte é contado em `vindos_de_planilha`, nunca calado.
 *
 * PROVENIÊNCIA sem coluna nova (doutrina DIRC — Calcular/Referenciar antes de
 * Duplicar): o enrollment nascido aqui grava um `followup_enrollment_events`
 * `enrolled_by_stage_change` com o negócio, a etapa de origem (ausente quando o
 * negócio NASCEU na etapa) e a de destino. A fila lê essa timeline; uma coluna
 * `origem` em `followup_enrollments` seria uma segunda verdade sobre o mesmo
 * fato.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { eventoDaIaNoAssistido } from "@/lib/automation/parada-no-assistido";
import { ORIGEM_DA_PLANILHA } from "@/lib/leads/planilha";
import { flowGraphSchema } from "./graph-schema";
import { triggerConfigSchema } from "./api-schemas";
import {
  decidirAgenteDoEnrollmentAutomatico,
  noDeGatilhoDoGrafo,
  type FollowupGateDb,
  type NoDeGatilho,
} from "./agent-followup-gate";

/** O evento que este produtor consome. Constante porque o handler e os testes
 *  precisam do MESMO literal — duas cópias divergiriam no primeiro ajuste. */
export const EVENTO_DE_ETAPA = "lead.stage_changed";

/**
 * O NASCIMENTO do negócio (#5501). Quando a campanha de Prospecção, a
 * importação (marcada, ver abaixo) ou o webhook de entrada criam o card JÁ na
 * etapa gatilho não há movimento — só `lead.created`, com o `stage_id` no
 * payload. Nascer na etapa é entrar nela, e este motor escuta os dois fatos.
 *
 * Só a linha com `entity_kind='crm_lead'` conta: o trigger legado do banco
 * (`fn_emit_event_on_lead_change`) também grava `lead.created`, mas com
 * `entity_kind='lead'` e sem `service_origin`; a linha da feature é a que
 * descreve o nascimento com proveniência (mesmo corte de `gatilho-lead.ts`).
 */
export const EVENTO_DE_NASCIMENTO = "lead.created";

/** Os dois fatos que significam "o negócio entrou nesta etapa". */
export const EVENTOS_DO_GATILHO_DE_ETAPA: readonly string[] = [
  EVENTO_DE_ETAPA,
  EVENTO_DE_NASCIMENTO,
];

/** Um pointer ativo armado por etapa, já com a etapa que ele espera. */
export interface PointerDeEtapa {
  id: string;
  organization_id: string;
  active_version_id: string;
  stage_id: string;
}

/** A linha de `followup_flow_pointers` que a regra de seleção lê — `status='active'` já veio recortado no SQL. */
export interface LinhaDePointer {
  active_version_id: string | null;
  trigger_config: unknown;
  surface?: string | null;
}

/**
 * A etapa que este pointer arma por `stage_change` — `null` quando ele não arma
 * nenhuma. PURA, e a MESMA para o motor (`carregaPointersDeEtapa`, abaixo) e
 * para a tela de etapas (`./fluxos-da-etapa.ts`, #3603): duas cópias da regra
 * dariam uma tela listando fluxo que o motor não dispara.
 */
export function etapaQueOPointerArma(row: LinhaDePointer): string | null {
  // Roteiro de atendimento (0394) é do turno, nunca do relógio: o banco
  // já o prende em gatilho manual, e este corte é a segunda porta.
  if (!row.active_version_id || row.surface === "atendimento") return null;
  // O parse é o MESMO schema do publish — um `trigger_config` que não
  // passa nele não arma nada, em vez de armar torto.
  const parsed = triggerConfigSchema.safeParse(row.trigger_config);
  if (!parsed.success || parsed.data.kind !== "stage_change") return null;
  return parsed.data.params.stage_id;
}

/** Interface estreita de DB — mesma doutrina de `SilenceSweepDb`/`ReactivityAdminClient`:
 *  narrow por consumidor, para o teste rodar contra Postgres cru sem arrastar o
 *  `SupabaseClient` inteiro. */
export interface GatilhoEtapaDb {
  /** Pointers `status='active'` da org com `trigger_config.kind='stage_change'`. */
  carregaPointersDeEtapa(orgId: string): Promise<PointerDeEtapa[]>;
  /** `contact_id` do negócio — `null` quando o negócio não tem contato (coluna é nullable). */
  carregaContatoDoNegocio(orgId: string, leadId: string): Promise<string | null>;
  /** id do nó `trigger` do grafo pinado; `null` se a version sumiu (defensivo). */
  carregaNoDeGatilho(orgId: string, versionId: string): Promise<NoDeGatilho | null>;
  /** `inserted:false` = 23505 (contato já vivo em algum fluxo) → skip silencioso. */
  insereEnrollment(input: {
    service_origin?: unknown;
    event_id?: string;
    organization_id: string;
    pointer_id: string;
    version_id: string;
    contact_id: string;
    /** #4191: o negócio que mudou de etapa — ver `gatilho-lead.ts`. */
    lead_id?: string | null;
    current_node_id: string;
    /**
     * ⚠️ OMITIDO DE PROPÓSITO quando o enrollment nasce vencido — e é sempre o
     * caso deste produtor. Quem grava aqui o "agora" do PROCESSO grava um
     * instante que ainda é FUTURO para o claim (que compara com `now()` do
     * Postgres, e o banco fica 17–34 ms atrás): o tick seguinte pula o
     * enrollment e ele espera o tick DEPOIS, até 60 s. Ausente, o
     * `default now()` da coluna (migration 0147) resolve com o relógio certo,
     * sem round-trip e sem nada para chamar errado. Só preencha para agendar no
     * FUTURO, onde o desvio é irrelevante.
     */
    next_eval_at?: string;
    agent_id: string | null;
  }): Promise<{ inserted: boolean; id: string | null; reason?: "stale_origin" | "sem_canal" | "recusou_ofertas" }>;
  /** A linha de proveniência na timeline do enrollment. */
  insereEventoDoEnrollment(evento: {
    organization_id: string;
    enrollment_id: string;
    node_id: string;
    event_type: string;
    payload: Record<string, unknown>;
    idempotency_key: string;
  }): Promise<void>;
}

export interface GatilhoEtapaSummary {
  /** `false` = evento não utilizável por este produtor (sem etapa de destino, sem negócio). */
  matched: boolean;
  pointers_armados: number;
  pointers_barrados_pelo_gate: number;
  enrolled: number;
  skipped_existing: number;
  skipped_stale_origin?: number;
  /** Contatos que recusaram ofertas, num fluxo de Marketing (#6433). */
  recusou_ofertas?: number;
  /**
   * O contato existe, o fluxo estava armado, mas a organização NÃO tem número
   * conectado para abrir o atendimento (#5501). Contado, nunca calado: é o
   * desfecho em que a fila fica vazia por falta de canal, não por falta de fluxo.
   */
  sem_canal?: number;
  /** A IA moveu no modo assistido: a sequência espera alguém inscrever (doc 301 = B). */
  parados_no_assistido?: number;
  /** Negócio entrou na etapa mas não tem contato — não há a quem escrever. Contado, nunca calado. */
  sem_contato: number;
  /**
   * O card NASCEU já na etapa, mas nasceu de importação de planilha (#5501).
   * Mesmo corte do irmão `gatilho-lead.ts`: 400 linhas não podem virar 400
   * mensagens proativas. Contado, nunca calado.
   */
  vindos_de_planilha: number;
}

export interface GatilhoEtapaDeps {
  db: GatilhoEtapaDb;
  gateDb: FollowupGateDb;
  clock: () => Date;
}

function textoOuNulo(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v : null;
}

function vazio(): GatilhoEtapaSummary {
  return {
    matched: false,
    pointers_armados: 0,
    pointers_barrados_pelo_gate: 0,
    enrolled: 0,
    skipped_existing: 0,
    sem_contato: 0,
    vindos_de_planilha: 0,
  };
}

/**
 * Aplica UMA linha de `lead.stage_changed`. Chamado pelo adapter do dispatcher
 * (`gatilho-etapa.handler.ts`) e diretamente pelos testes contra Postgres real.
 */
export async function aplicaGatilhoDeEtapa(
  deps: GatilhoEtapaDeps,
  row: EventRow,
): Promise<GatilhoEtapaSummary> {
  const summary = vazio();
  const nascimento = row.event_type === EVENTO_DE_NASCIMENTO;
  if (row.event_type !== EVENTO_DE_ETAPA && !nascimento) return summary;
  // O trigger legado do banco também grava `lead.created`, mas com
  // `entity_kind='lead'` e sem `service_origin`: só a linha da feature
  // ('crm_lead') descreve o nascimento com proveniência. Mesmo corte de
  // `gatilho-lead.ts`.
  if (nascimento && row.entity_kind !== "crm_lead") return summary;

  // No movimento a etapa de destino é `to_stage_id`; no nascimento é a etapa em
  // que o card já nasceu (`stage_id` do payload).
  const etapaDestino = textoOuNulo(nascimento ? row.payload.stage_id : row.payload.to_stage_id);
  const negocioId = textoOuNulo(row.entity_id);
  // Sem etapa de destino ou sem negócio o evento não descreve o fato que este
  // gatilho espera. `matched:false` faz o dispatcher registrar 'skipped' — o
  // evento fica marcado como visto, não como consumido com efeito.
  if (!etapaDestino || !negocioId) return summary;
  // No nascimento não há origem: nascer JÁ na etapa é entrar nela (#5501), e é
  // `matched` — a comparação de reordenação (#5337) só existe no movimento.
  if (!nascimento) {
    // Reordenar dentro da mesma etapa NÃO é entrada (#5337). A rota de mover
    // emite `lead.stage_changed` também nesse caso, então quem decide que o fato
    // não é uma mudança de etapa é este gatilho: sem origem diferente da destino,
    // o evento não descreve entrada. `matched:false` → 'skipped', sem efeito.
    const etapaOrigem = textoOuNulo(row.payload.from_stage_id);
    if (etapaOrigem === etapaDestino) return summary;
  }
  summary.matched = true;

  const armados = (await deps.db.carregaPointersDeEtapa(row.organization_id)).filter(
    (p) => p.stage_id === etapaDestino,
  );
  summary.pointers_armados = armados.length;
  // Sai ANTES de consultar o negócio: a esmagadora maioria das mudanças de
  // etapa não tem fluxo armado, e uma ida ao banco por card arrastado seria
  // custo puro.
  if (armados.length === 0) return summary;

  // Importação de planilha não inscreve (#5501): o card nasceu na etapa, mas o
  // disparo em massa é o que a doutrina anti-banimento existe para impedir. O
  // corte é o MESMO de `gatilho-lead.ts`, pela mesma marca no evento.
  if (nascimento && row.metadata?.via === ORIGEM_DA_PLANILHA) {
    summary.vindos_de_planilha = armados.length;
    return summary;
  }

  const contatoId = await deps.db.carregaContatoDoNegocio(row.organization_id, negocioId);
  if (!contatoId) {
    summary.sem_contato = armados.length;
    return summary;
  }

  // Doc 301 = B: a IA moveu o card no modo ASSISTIDO (ou a regra que rodou por
  // causa dela). Sequência fala com o cliente, então não inscreve: o handler
  // abre o aviso na Central, e quem quiser inscreve pelo painel do contato.
  if (eventoDaIaNoAssistido(row)) {
    summary.parados_no_assistido = armados.length;
    return summary;
  }

  for (const pointer of armados) {
    const noDeGatilho = await deps.db.carregaNoDeGatilho(
      row.organization_id,
      pointer.active_version_id,
    );
    if (!noDeGatilho) continue;
    // #3852: este produtor NÃO passa o canal, e é deliberado. O evento
    // `lead.stage_changed` não carrega conversa: o payload do gatilho traz só
    // `lead_id/from_stage_id/to_stage_id` (`supabase/baseline.sql:244`), e a
    // conversa só é resolvida DEPOIS, no INSERT (`serviceForEvent` →
    // `fn_service_event_origin`, `supabase/baseline.sql:20571`/`20577` — que
    // escolhe a sessão pelo snapshot do comando, não por "a última conversa").
    // Deduzir a conversa aqui escolheria uma sessão possivelmente diferente da
    // que o envio vai usar, e o turno resolve o agente pelo número
    // (`agent-config.ts:430`, `v.channel_session_id = $2`): persona de um número
    // e envio por outro. Diferença haveria, conserto não. Fica o comportamento
    // por organização até o evento ter canal.
    const { agentId, barrado } = await decidirAgenteDoEnrollmentAutomatico(
      deps.gateDb,
      row.organization_id,
      pointer.id,
      noDeGatilho.pedeAgente,
    );
    if (barrado) {
      summary.pointers_barrados_pelo_gate++;
      continue;
    }

    const { inserted, id, reason } = await deps.db.insereEnrollment({
      service_origin: row.payload.service_origin,
      event_id: row.id,
      organization_id: row.organization_id,
      pointer_id: pointer.id,
      version_id: pointer.active_version_id,
      contact_id: contatoId,
      // #4191: a inscrição nasce do NEGÓCIO que mudou de etapa, não do contato.
      lead_id: negocioId,
      current_node_id: noDeGatilho.id,
      // `next_eval_at` NÃO vai: o default do banco decide. Ver o comentário na
      // interface e a migration 0147.
      agent_id: agentId,
    });
    if (!inserted) {
      if (reason === "stale_origin")
        summary.skipped_stale_origin = (summary.skipped_stale_origin ?? 0) + 1;
      else if (reason === "sem_canal") summary.sem_canal = (summary.sem_canal ?? 0) + 1;
      else if (reason === "recusou_ofertas") summary.recusou_ofertas = (summary.recusou_ofertas ?? 0) + 1;
      else summary.skipped_existing++;
      continue;
    }
    summary.enrolled++;

    if (id) {
      // A proveniência é o que faz a fila conseguir responder "por que este
      // contato está aqui?". Chave idempotente pela linha do event_log: um
      // re-drain do MESMO evento não escreve a linha duas vezes.
      await deps.db.insereEventoDoEnrollment({
        organization_id: row.organization_id,
        enrollment_id: id,
        node_id: noDeGatilho.id,
        event_type: "enrolled_by_stage_change",
        payload: {
          lead_id: negocioId,
          from_stage_id: textoOuNulo(row.payload.from_stage_id),
          to_stage_id: etapaDestino,
          event_log_id: row.id,
        },
        idempotency_key: `gatilho-etapa:${row.id}`,
      });
    }
  }

  return summary;
}

// ---------------------------------------------------------------------------
// Adapter de produção — `GatilhoEtapaDb` sobre o client service-role real.
// ---------------------------------------------------------------------------

export function createSupabaseGatilhoEtapaDb(admin: SupabaseClient): GatilhoEtapaDb {
  return {
    async carregaPointersDeEtapa(orgId) {
      const { data, error } = await admin
        .from("followup_flow_pointers")
        .select("id, organization_id, active_version_id, trigger_config, surface")
        .eq("organization_id", orgId)
        .eq("status", "active")
        .not("active_version_id", "is", null);
      if (error) throw new Error(error.message);

      const pointers: PointerDeEtapa[] = [];
      for (const row of (data ?? []) as Array<{
        id: string;
        organization_id: string;
        active_version_id: string | null;
        trigger_config: unknown;
        surface?: string | null;
      }>) {
        const stageId = etapaQueOPointerArma(row);
        if (!stageId || !row.active_version_id) continue;
        pointers.push({
          id: row.id,
          organization_id: row.organization_id,
          active_version_id: row.active_version_id,
          stage_id: stageId,
        });
      }
      return pointers;
    },

    async carregaContatoDoNegocio(orgId, leadId) {
      const { data, error } = await admin
        .from("crm_leads")
        .select("contact_id")
        .eq("id", leadId)
        .eq("organization_id", orgId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data?.contact_id ?? null;
    },

    async carregaNoDeGatilho(orgId, versionId) {
      const { data, error } = await admin
        .from("followup_flow_versions")
        .select("graph")
        .eq("organization_id", orgId)
        .eq("id", versionId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      const graph = flowGraphSchema.parse(data.graph);
      return noDeGatilhoDoGrafo(graph);
    },

    async insereEnrollment(input) {
      const { service_origin: _origin, event_id, ...values } = input;
      // Doc 478: abrir o atendimento só para inscrever. Com um follow-up vivo o
      // índice `idx_followup_enrollments_one_live` recusaria o INSERT DEPOIS de
      // `fn_service_begin` já ter reaberto a conversa encerrada — conversa aberta
      // e nada inscrito. Pergunta antes; o 23505 abaixo segue cobrindo a corrida.
      const vivos = await lerContatosComInscricaoViva(admin, input.organization_id, [input.contact_id]);
      if (vivos.size > 0) return { inserted: false, id: null };
      // #6433: quem recusou ofertas não entra em fluxo de Marketing. Antes de
      // abrir o atendimento, para não reabrir a conversa à toa.
      if (await contatoRecusouOFluxo(admin, input)) return { inserted: false, id: null, reason: "recusou_ofertas" };
      // #5501: a fronteira do evento quando ela serve; senão o atendimento é
      // ABERTO aqui — a mesma régua da inscrição manual (`enroll.ts`). Sem
      // número conectado não há por onde escrever: conta `sem_canal`, não cala.
      const boundary = await fronteiraDoEnrollment(admin, {
        organization_id: input.organization_id,
        contact_id: input.contact_id,
        event_id,
      });
      if (!boundary) return { inserted: false, id: null, reason: "sem_canal" };
      // O `.select("id")` não é enfeite: sem o id não há linha de proveniência,
      // e o enrollment apareceria na fila sem dizer de onde veio.
      const { data, error } = await admin
        .from("followup_enrollments")
        .insert({
          ...values,
          conversation_id: boundary.conversation_id,
          service_boundary: boundary,
        })
        .select("id")
        .maybeSingle();
      if (error) {
        if (error.code === "23505") return { inserted: false, id: null };
        throw new Error(error.message);
      }
      return { inserted: true, id: (data as { id: string } | null)?.id ?? null };
    },

    async insereEventoDoEnrollment(evento) {
      const { error } = await admin.from("followup_enrollment_events").insert(evento);
      // 23505 aqui é o índice de idempotência (re-drain do mesmo evento):
      // caminho normal, não erro.
      if (error && error.code !== "23505") throw new Error(error.message);
    },
  };
}
