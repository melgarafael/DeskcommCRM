/** Liga `gatilho-pagamento.ts` ao barramento. UM handler para abrir e fechar: registrar só metade seria cobrar sem nunca parar. */
import type { EventHandler } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

import { EVENTO_COBRANCA_ENVIADA, EVENTOS_QUE_FECHAM, aplicaGatilhoDePagamento } from "./gatilho-pagamento";

const CHAVE = "followup-gatilho-pagamento.v1";

export const followupGatilhoPagamentoHandler: EventHandler = {
  key: CHAVE,
  naOrgParada: "pula",
  events: [EVENTO_COBRANCA_ENVIADA, ...EVENTOS_QUE_FECHAM],
  async handle(row) {
    try {
      const { efeito, detalhe } = await aplicaGatilhoDePagamento(createAdminClient(), row);
      return { consumer_key: CHAVE, status: efeito > 0 ? "ok" : "skipped", detail: detalhe };
    } catch (e) {
      return { consumer_key: CHAVE, status: "error", detail: e instanceof Error ? e.message : String(e) };
    }
  },
};
