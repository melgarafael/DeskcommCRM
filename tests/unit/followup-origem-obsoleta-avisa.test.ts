import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #5545: o gatilho de follow-up (etapa ou negócio novo) que NÃO inscreveu
 * porque a origem do atendimento estava obsoleta abre o aviso na Central.
 *
 * O DEFEITO, medido: mover o card DEPOIS de encerrar o atendimento é o caso
 * comum de quem trabalha o funil — e é exatamente o caso em que
 * `fn_service_event_origin` levanta `service_stale` (40001). `serviceForEvent`
 * devolve `null`, `insereEnrollment` devolve `reason: "stale_origin"` e o
 * produtor só incrementa `skipped_stale_origin`. O `detail` desse contador
 * morre no dreno quando o desfecho é `ok`, e mesmo quando aparece é uma linha
 * de `event_log` que ninguém abre: nem a Central, nem a timeline do negócio
 * diziam que o follow-up não nasceu. "Não inscreve e não avisa" é o pior dos
 * dois mundos que a issue descreve.
 *
 * A DECISÃO de não inscrever (um follow-up vivo não nasce sobre atendimento
 * encerrado) é testada em `lib/followup/gatilho-{etapa,lead}.test.ts`; aqui,
 * só a LIGAÇÃO do handler — mesmo recorte de
 * `tests/unit/sequencia-parada-no-assistido-avisa.test.ts`, que é o precedente
 * do aviso de sequência parada no modo assistido.
 */

const inserts = vi.hoisted(() => [] as Array<{ tabela: string; linha: Record<string, unknown> }>);
const obsoletas = vi.hoisted(() => ({ n: 0 as number | undefined }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      // O aviso lê o idioma da organização antes de gravar.
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({
          data: tabela === "organizations" ? { locale: "pt-BR" } : null,
          error: null,
        }),
        insert: async (linha: Record<string, unknown>) => {
          inserts.push({ tabela, linha });
          return { error: null };
        },
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/followup/agent-followup-gate", () => ({ createSupabaseFollowupGateDb: () => ({}) }));
const resumo = () => ({
  matched: true,
  pointers_armados: 1,
  pointers_barrados_pelo_gate: 0,
  enrolled: 0,
  skipped_existing: 0,
  skipped_stale_origin: obsoletas.n,
  sem_contato: 0,
  vindos_de_planilha: 0,
});
vi.mock("@/lib/followup/gatilho-etapa", async () => {
  // As constantes vêm do módulo REAL: o handler lê `EVENTOS_DO_GATILHO_DE_ETAPA`
  // no topo, e um mock que copie o literal mente sobre o contrato no primeiro
  // ajuste. Só o I/O é substituído.
  const real = await vi.importActual<typeof import("@/lib/followup/gatilho-etapa")>(
    "@/lib/followup/gatilho-etapa",
  );
  return {
    EVENTO_DE_ETAPA: real.EVENTO_DE_ETAPA,
    EVENTO_DE_NASCIMENTO: real.EVENTO_DE_NASCIMENTO,
    EVENTOS_DO_GATILHO_DE_ETAPA: real.EVENTOS_DO_GATILHO_DE_ETAPA,
    aplicaGatilhoDeEtapa: async () => resumo(),
    createSupabaseGatilhoEtapaDb: () => ({}),
  };
});
vi.mock("@/lib/followup/gatilho-lead", async () => {
  const real = await vi.importActual<typeof import("@/lib/followup/gatilho-lead")>(
    "@/lib/followup/gatilho-lead",
  );
  return {
    EVENTO_DE_LEAD_CRIADO: real.EVENTO_DE_LEAD_CRIADO,
    aplicaGatilhoDeLead: async () => resumo(),
    createSupabaseGatilhoLeadDb: () => ({}),
  };
});

import type { EventRow } from "@/lib/event-log/dispatcher";
import { followupGatilhoEtapaHandler } from "@/lib/followup/gatilho-etapa.handler";
import { followupGatilhoLeadHandler } from "@/lib/followup/gatilho-lead.handler";

const LEAD = "44444444-4444-4444-8444-444444444444";
const linha = (event_type: string): EventRow => ({
  id: "evt-1",
  organization_id: "11111111-1111-4111-8111-111111111111",
  event_type,
  entity_kind: "crm_lead",
  entity_id: LEAD,
  payload: {},
  metadata: {},
  consumed_by: [],
  attempts: 0,
});

beforeEach(() => {
  inserts.length = 0;
});

describe.each([
  ["etapa", followupGatilhoEtapaHandler, "lead.stage_changed"],
  ["negócio novo", followupGatilhoLeadHandler, "lead.created"],
] as const)("gatilho de follow-up por %s", (_nome, handler, tipo) => {
  it("origem obsoleta abre o aviso na Central, apontando o negócio", async () => {
    obsoletas.n = 1;
    const r = await handler.handle(linha(tipo));

    expect(r.status).toBe("skipped");
    expect(r.detail).toContain("origem_obsoleta=1");
    expect(
      inserts,
      "origem obsoleta sem aviso: o follow-up não nasceu e ninguém ficou sabendo",
    ).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      tabela: "agent_inbox_items",
      linha: {
        kind: "other",
        severity: "warn",
        ref_kind: "lead",
        ref_id: LEAD,
        title: "Follow-up não iniciado porque o atendimento mudou",
      },
    });
    // O corpo diz o MOTIVO e o que fazer — é o que a tela da Central mostra.
    const corpo = String(inserts[0]?.linha.body ?? "");
    expect(corpo).toContain("encerrado");
    expect(corpo).toContain("inscreva");
  });

  it("CONTROLE: nada obsoleto, nenhum aviso", async () => {
    obsoletas.n = undefined;
    await handler.handle(linha(tipo));

    expect(inserts).toEqual([]);
  });
});
