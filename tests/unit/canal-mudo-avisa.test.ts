import { describe, expect, it } from "vitest";

import {
  avaliarCanal,
  DIAS_ATE_AVISAR,
  emModoDeTeste,
  motivoDoAviso,
  numerosAutorizados,
  type AtendimentoDoCanal,
  type CanalParaAvaliar,
} from "@/lib/channels/canal-mudo";

/**
 * A REGRA DO CANAL MUDO (doc 11, decisão B do dono).
 *
 * O canal em modo de teste sem número autorizado não responde a ninguém — e
 * esse é o estado que, esquecido, faz quem instalou concluir que o produto está
 * quebrado: as mensagens chegam, o Inbox enche, e a IA nunca fala.
 *
 * Os casos abaixo prendem as duas pontas: QUANDO avisar e QUANDO o aviso deixa
 * de valer sozinho. A segunda é a que costuma faltar — aviso que só some no
 * clique de alguém vira lista que ninguém lê.
 */

const AGORA = new Date("2026-09-19T12:00:00.000Z");
const haDias = (n: number): string =>
  new Date(AGORA.getTime() - n * 86_400_000).toISOString();

function canal(over: Partial<CanalParaAvaliar> = {}): CanalParaAvaliar {
  return {
    id: "canal-1",
    organization_id: "org-1",
    status: "WORKING",
    archived_at: null,
    last_status_change_at: haDias(DIAS_ATE_AVISAR + 1),
    metadata: { ai_gate: "allowlist", ai_test_phone_numbers: [] },
    ...over,
  };
}

describe("quando o canal mudo vira aviso", () => {
  it("ligado, em modo de teste, sem número e há dias: avisa", () => {
    const d = avaliarCanal(canal(), AGORA);
    expect(d.acao).toBe("avisar");
    expect(d.acao === "avisar" && d.diasMudo).toBe(DIAS_ATE_AVISAR + 1);
  });

  it("recém-ligado NÃO avisa — é o estado normal de quem está no wizard", () => {
    // Sem esta espera, o aviso chega no minuto em que a pessoa está montando a
    // instalação, que é exatamente quando ela não precisa dele.
    expect(avaliarCanal(canal({ last_status_change_at: haDias(0) }), AGORA).acao).toBe("aguardar");
    expect(
      avaliarCanal(canal({ last_status_change_at: haDias(DIAS_ATE_AVISAR - 1) }), AGORA).acao,
    ).toBe("aguardar");
  });

  it("no dia exato do limite já avisa", () => {
    expect(avaliarCanal(canal({ last_status_change_at: haDias(DIAS_ATE_AVISAR) }), AGORA).acao).toBe(
      "avisar",
    );
  });

  it("canal que não está WORKING não entra: quem avisa conexão caída é outro", () => {
    // Dois avisos para o mesmo silêncio seria a Central disputando com ela
    // mesma a atenção de quem lê. Parado, ele não responde de qualquer jeito.
    for (const status of ["STARTING", "SCAN_QR_CODE", "FAILED", "STOPPED", null]) {
      expect(avaliarCanal(canal({ status }), AGORA).acao, `status ${status}`).toBe("aguardar");
    }
  });

  it("sem data de mudança de situação, espera — não chuta a idade do silêncio", () => {
    expect(avaliarCanal(canal({ last_status_change_at: null }), AGORA).acao).toBe("aguardar");
    expect(avaliarCanal(canal({ last_status_change_at: "não é data" }), AGORA).acao).toBe(
      "aguardar",
    );
  });
});

describe("quando o aviso deixa de valer — o laço de retorno", () => {
  it("ganhou número autorizado: resolve", () => {
    const d = avaliarCanal(
      canal({ metadata: { ai_gate: "allowlist", ai_test_phone_numbers: ["+5511999990000"] } }),
      AGORA,
    );
    expect(d).toEqual({ acao: "resolver", motivo: "ganhou_numero" });
  });

  it("saiu do modo de teste (aberto ao público): resolve", () => {
    const d = avaliarCanal(canal({ metadata: { ai_gate: "open" } }), AGORA);
    expect(d).toEqual({ acao: "resolver", motivo: "saiu_do_modo_de_teste" });
  });

  it("canal arquivado: resolve — conexão aposentada não é problema aberto", () => {
    const d = avaliarCanal(canal({ archived_at: "2026-09-18T10:00:00.000Z" }), AGORA);
    expect(d).toEqual({ acao: "resolver", motivo: "canal_arquivado" });
  });

  it("resolver vence a espera: canal novo que JÁ tem número não fica pendente", () => {
    // A ordem importa. Se a checagem de tempo viesse antes, um canal que ganhou
    // número no primeiro dia continuaria com o aviso aberto até completar os
    // dias — e o aviso já não era verdade.
    const d = avaliarCanal(
      canal({
        last_status_change_at: haDias(0),
        metadata: { ai_gate: "allowlist", ai_test_phone_numbers: ["+5511999990000"] },
      }),
      AGORA,
    );
    expect(d).toEqual({ acao: "resolver", motivo: "ganhou_numero" });
  });
});

describe("leitura da metadata — o que o operador digitou pode chegar torto", () => {
  it("lista ausente, nula ou de outro tipo conta como nenhum número", () => {
    expect(numerosAutorizados(null)).toEqual([]);
    expect(numerosAutorizados({})).toEqual([]);
    expect(numerosAutorizados({ ai_test_phone_numbers: null })).toEqual([]);
    expect(numerosAutorizados({ ai_test_phone_numbers: "+5511999990000" })).toEqual([]);
  });

  it("entrada vazia dentro da lista não conta como número autorizado", () => {
    // Uma lista com `[""]` diz "tem número" para um `length > 0` ingênuo — e o
    // canal seguiria mudo sem aviso nenhum, que é o defeito inteiro.
    expect(numerosAutorizados({ ai_test_phone_numbers: ["", "   "] })).toEqual([]);
    expect(
      avaliarCanal(canal({ metadata: { ai_gate: "allowlist", ai_test_phone_numbers: [""] } }), AGORA)
        .acao,
    ).toBe("avisar");
  });

  it("o modo de teste é lido do `ai_gate`, como o runtime lê", () => {
    expect(emModoDeTeste({ ai_gate: "allowlist" })).toBe(true);
    expect(emModoDeTeste({ ai_gate: "open" })).toBe(false);
    expect(emModoDeTeste({ ai_gate_mode: "pre_go_live" })).toBe(false);
    expect(emModoDeTeste(null)).toBe(false);
  });
});

/**
 * #4909, saída 2: o canal fica mudo por MAIS de um motivo.
 *
 * A régua de antes olhava só o gate e as listas, então um canal sem agente
 * publicado (e sem roteador) recebia "autorize os números de teste" — clique
 * que não faz a IA responder, porque não há quem responda. O aviso só é útil se
 * disser QUAL bloqueio existe; e não pode alarmar quando está tudo ligado.
 */
describe("por que o canal está mudo — agente e roteador (#4909, saída 2)", () => {
  const comAtendimento = (atendimento: AtendimentoDoCanal): CanalParaAvaliar =>
    canal({ atendimento });

  it("agente publicado e PAUSADO: o motivo é o agente, não a lista", () => {
    expect(avaliarCanal(comAtendimento({ agente: "parado", roteadorAtivo: null }), AGORA)).toEqual({
      acao: "avisar",
      motivo: "agente_pausado",
      diasMudo: DIAS_ATE_AVISAR + 1,
    });
  });

  it("roteador existente e INATIVO, sem agente no canal: o motivo é o roteador", () => {
    expect(avaliarCanal(comAtendimento({ agente: null, roteadorAtivo: false }), AGORA)).toEqual({
      acao: "avisar",
      motivo: "roteador_inativo",
      diasMudo: DIAS_ATE_AVISAR + 1,
    });
  });

  it("nenhum agente publicado e nenhum roteador: o canal não tem quem responda", () => {
    expect(avaliarCanal(comAtendimento({ agente: null, roteadorAtivo: null }), AGORA)).toEqual({
      acao: "avisar",
      motivo: "sem_agente_no_canal",
      diasMudo: DIAS_ATE_AVISAR + 1,
    });
  });

  it("com agente NO AR, nada de alarme: o motivo segue o de sempre", () => {
    // A saída 1 e a 3 continuam valendo para este canal — o aviso é o de antes,
    // e a orientação de autorizar o testador é a certa.
    const d = avaliarCanal(comAtendimento({ agente: "no_ar", roteadorAtivo: false }), AGORA);
    expect(d).toMatchObject({ acao: "avisar", motivo: "sem_testador_autorizado" });
  });

  it("roteador ATIVO cobre o canal mesmo sem agente publicado nele", () => {
    // O roteador escolhe entre os agentes membros; o canal não está sem quem
    // responda, então o aviso não pode mandar procurar agente.
    const d = avaliarCanal(comAtendimento({ agente: null, roteadorAtivo: true }), AGORA);
    expect(d).toMatchObject({ acao: "avisar", motivo: "sem_testador_autorizado" });
  });

  it("agente pausado com roteador ATIVO: o roteador cobre, motivo de sempre", () => {
    // Com o roteador ativo, quem responde é o membro escolhido; a pausa do agente
    // da sessão não cala o canal, e autorizar testadores muda o resultado.
    const d = avaliarCanal(comAtendimento({ agente: "parado", roteadorAtivo: true }), AGORA);
    expect(d).toMatchObject({ acao: "avisar", motivo: "sem_testador_autorizado" });
  });

  it("sem leitura do atendimento (cron antigo ou leitura que falhou), vale a régua de antes", () => {
    // O motivo novo é ADITIVO: ausência de dado nunca vira alarme de agente.
    expect(avaliarCanal(canal(), AGORA)).toMatchObject({
      acao: "avisar",
      motivo: "sem_testador_autorizado",
    });
    expect(motivoDoAviso(undefined)).toBe("sem_testador_autorizado");
    expect(motivoDoAviso(null)).toBe("sem_testador_autorizado");
  });
});
