// @vitest-environment node
/**
 * A ligação FEITA que ninguém atendeu como gatilho de automação.
 *
 * O par de `gatilho-ligacao-perdida.test.ts`. O que se mede aqui é o CATÁLOGO:
 * o gatilho está na fonte única (`ENTIDADE_ESPERADA_POR_GATILHO`) com a entidade
 * CONTATO, o handler do motor o assina, o schema da regra o aceita com a ação de
 * mensagem que já existe, e a tela o oferece com um rótulo que não se confunde
 * com o da ligação recebida.
 *
 * O motor em si não muda: a entidade é a mesma do par (`contact`), e o caminho
 * do evento até o envio, com as recusas de bloqueado, pessoal e janela fechada,
 * já é medido no par com o executor de verdade.
 *
 * Fica oferecido SEM capacidade da organização, ao contrário do par. A
 * `telefonia` responde "esta organização tem a telefonia do próprio CRM"
 * (`lib/telefonia/em-uso.ts`), e quem avisa este fato é um sistema de voz de
 * fora, que não deixa rastro nenhuma das fontes que ela lê. Prender o gatilho a
 * ela o esconderia justamente de quem o usa.
 *
 * SABOTAGEM: tirar `"voice_call.outbound_unanswered": "contact"` de
 * `ENTIDADE_ESPERADA_POR_GATILHO` deixa este arquivo vermelho (e o handler para
 * de assinar o evento).
 */
import { describe, expect, it } from "vitest";

import {
  CAPACIDADE_DO_GATILHO,
  TRIGGER_LABELS,
  gatilhoOferecido,
} from "@/app/app/webhooks/_components/labels";
import { automationRulesHandler } from "@/lib/automation/engine.handler";
import {
  ENTIDADE_ESPERADA_POR_GATILHO,
  TRIGGER_EVENTS,
  createAutomationRuleSchema,
} from "@/lib/schemas/webhooks";
import { EVENTO_LIGACAO_FEITA_NAO_ATENDIDA } from "@/lib/voip/evento-de-ligacao-feita-nao-atendida";

const CANAL = "33333333-3333-4333-8333-333333333333";

describe("catálogo: 'Ligação feita não atendida' é um gatilho de primeira classe", () => {
  it("está na fonte única, com a entidade CONTATO", () => {
    expect(TRIGGER_EVENTS).toContain("voice_call.outbound_unanswered");
    expect(ENTIDADE_ESPERADA_POR_GATILHO["voice_call.outbound_unanswered"]).toBe("contact");
  });

  it("o produtor publica exatamente o tipo que o catálogo declara", () => {
    expect(EVENTO_LIGACAO_FEITA_NAO_ATENDIDA).toBe("voice_call.outbound_unanswered");
  });

  it("o handler do motor assina o evento (sem isso a regra salva e nada roda)", () => {
    expect(automationRulesHandler.events).toContain("voice_call.outbound_unanswered");
  });

  it("o schema da regra aceita o gatilho com a ação de mensagem que já existe", () => {
    const resultado = createAutomationRuleSchema.safeParse({
      name: "Ligação feita não atendida → tentamos te ligar",
      trigger_event: "voice_call.outbound_unanswered",
      conditions: [],
      actions: [
        {
          type: "send_whatsapp_message",
          config: { channel_session_id: CANAL, template: "Oi! Tentamos te ligar agora há pouco." },
        },
      ],
    });
    expect(resultado.success, JSON.stringify(resultado.error?.issues)).toBe(true);
  });
});

describe("tela: o gatilho aparece com a frase do fato", () => {
  it("tem rótulo próprio, diferente do da ligação recebida", () => {
    expect(TRIGGER_LABELS["voice_call.outbound_unanswered"]).toBe("Quando uma ligação feita não for atendida");
    expect(TRIGGER_LABELS["voice_call.outbound_unanswered"]).not.toBe(TRIGGER_LABELS["voice_call.missed"]);
  });

  it("é oferecido sem capacidade ligada (quem avisa é o sistema de voz de fora)", () => {
    expect(CAPACIDADE_DO_GATILHO["voice_call.outbound_unanswered"]).toBeUndefined();
    expect(gatilhoOferecido("voice_call.outbound_unanswered", [])).toBe(true);
  });
});
