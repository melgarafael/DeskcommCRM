/**
 * Adapter fino que pluga `aplicaGatilhoDeEtapa` (lib/followup/gatilho-etapa.ts)
 * no dispatcher genérico do `event_log` — mesmo padrão de
 * `reactivity.handler.ts`: a lógica fica pura e testável, aqui só há a ligação
 * com o registry e o client de produção.
 */
import type { EventHandler, HandlerResult } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";
import { avisarSequenciaParada } from "@/lib/automation/parada-no-assistido";
import { avisarOrigemObsoleta } from "@/lib/followup/aviso-de-origem-obsoleta";
import { createSupabaseFollowupGateDb } from "@/lib/followup/agent-followup-gate";
import {
  EVENTOS_DO_GATILHO_DE_ETAPA,
  aplicaGatilhoDeEtapa,
  createSupabaseGatilhoEtapaDb,
} from "@/lib/followup/gatilho-etapa";

export const FOLLOWUP_GATILHO_ETAPA_HANDLER_KEY = "followup-gatilho-etapa.v1";

export const followupGatilhoEtapaHandler: EventHandler = {
  key: FOLLOWUP_GATILHO_ETAPA_HANDLER_KEY,
  naOrgParada: "pula",
  // #5501: o movimento (`lead.stage_changed`) e o nascimento (`lead.created`).
  // Os dois fatos dizem a MESMA coisa — o negócio entrou nesta etapa —, e é o
  // mesmo motor que decide, com os mesmos portões e o mesmo índice.
  events: [...EVENTOS_DO_GATILHO_DE_ETAPA],
  async handle(row): Promise<HandlerResult> {
    try {
      const admin = createAdminClient();
      const summary = await aplicaGatilhoDeEtapa(
        {
          db: createSupabaseGatilhoEtapaDb(admin),
          gateDb: createSupabaseFollowupGateDb(admin),
          clock: () => new Date(),
        },
        row,
      );
      if (summary.parados_no_assistido && row.entity_id) {
        await avisarSequenciaParada(admin, {
          organizationId: row.organization_id,
          leadId: row.entity_id,
          quantas: summary.parados_no_assistido,
        });
      }
      // #5545: a origem obsoleta é o desfecho em que o gatilho estava armado,
      // o contato existia e o follow-up NÃO nasceu. Mover o card depois de
      // encerrar o atendimento é o caso comum — e até aqui ele só deixava um
      // contador no `detail`, que o dreno descarta no `ok`. Sem o aviso, a
      // equipe não tem nem inscrição, nem sinal de que faltou uma.
      if (summary.skipped_stale_origin && row.entity_id) {
        await avisarOrigemObsoleta(admin, {
          organizationId: row.organization_id,
          leadId: row.entity_id,
          quantas: summary.skipped_stale_origin,
        });
      }
      return {
        consumer_key: FOLLOWUP_GATILHO_ETAPA_HANDLER_KEY,
        // `ok` DESCARTA o `detail` (lib/event-log/drain.ts): só o de `skipped`
        // sobrevive na linha do event_log. Enquanto o único desfecho mudo era
        // "nenhum fluxo armado" isso custava pouco; com o portão de origem
        // (`origem_obsoleta`) o motivo de o follow-up NÃO nascer virou
        // invisível — e um e2e vermelho passou a não dizer por quê. Casar
        // `matched` com `enrolled > 0` faz o contador chegar à linha.
        status: summary.matched && summary.enrolled > 0 ? "ok" : "skipped",
        // `sem_contato` vai no detail de propósito: é o desfecho em que o
        // gatilho estava armado e mesmo assim ninguém foi enrollado. Sem ele,
        // esse caso seria indistinguível de "nenhum fluxo armado".
        detail:
          `armados=${summary.pointers_armados} enrolled=${summary.enrolled} ` +
          `origem_obsoleta=${summary.skipped_stale_origin ?? 0} ja_vivo=${summary.skipped_existing} recusou_ofertas=${summary.recusou_ofertas ?? 0} gate=${summary.pointers_barrados_pelo_gate} ` +
          `parado_no_assistido=${summary.parados_no_assistido ?? 0} sem_contato=${summary.sem_contato} ` +
          `sem_canal=${summary.sem_canal ?? 0} ` +
          `planilha=${summary.vindos_de_planilha}`,
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { consumer_key: FOLLOWUP_GATILHO_ETAPA_HANDLER_KEY, status: "error", detail };
    }
  },
};
