/**
 * O MOTIVO DO FIM DO PAREAMENTO DE VOZ — a régua, caso a caso.
 *
 * O defeito da #4937 tem duas pontas: a imagem do serviço de voz que o WhatsApp
 * recusava (`Client outdated (405)`) e o SILÊNCIO no CRM. Este arquivo mede a
 * segunda ponta no ponto em que ela decide: o evento de fim (`auth-state
 * {state:"logged_out", paired:false}`) e o texto — quando existe — que o
 * serviço manda junto.
 *
 * A regra que estes casos travam é a de não inventar causa:
 *
 *  - a recusa de versão só é `client_outdated` quando o TEXTO diz isso;
 *  - erro comum de canal (`wacalls_405` é status HTTP, não versão recusada;
 *    "websocket not connected", "no session") NÃO vira `client_outdated`;
 *  - sem texto e sem código exibido, o motivo é `sem_codigo` — o serviço
 *    encerrou antes de gerar um. Chamar isso de "venceu" seria mentira: nunca
 *    houve código para vencer.
 */
import { describe, expect, it } from "vitest";

import {
  ehMotivoDoFimDoPareamento,
  ehRecusaDeVersaoDoCliente,
  motivoDoFimDoPareamento,
} from "@/lib/wacalls/motivo-do-pareamento";

describe("#4937 — o fim do pareamento ganha motivo nomeado", () => {
  it("o texto do whatsmeow ('Client outdated (405)') vira client_outdated", () => {
    expect(
      motivoDoFimDoPareamento({
        state: "logged_out",
        paired: false,
        erro: "Client outdated (405)",
        teveQr: false,
      }),
    ).toBe("client_outdated");
  });

  it("o nome do evento do whatsmeow ('err-client-outdated') também", () => {
    expect(
      motivoDoFimDoPareamento({
        state: "logged_out",
        paired: false,
        erro: "err-client-outdated",
        teveQr: false,
      }),
    ).toBe("client_outdated");
  });

  it("erro do pareamento SEM ser a recusa de versão não vira client_outdated", () => {
    expect(
      motivoDoFimDoPareamento({
        state: "logged_out",
        paired: false,
        erro: "unexpected state while pairing",
        teveQr: false,
      }),
    ).toBe("erro_do_pareamento");
  });

  it("erro comum de canal NÃO vira client_outdated (falso positivo provado)", () => {
    // `wacalls_405` é o status HTTP de uma rota do serviço (método errado), não
    // a recusa de versão: nomear como `client_outdated` mandaria o operador
    // caçar imagem nova por causa de um 405 de método.
    const comuns = [
      "wacalls_405: Method Not Allowed",
      "websocket not connected",
      "wacalls_500: no session 4f2a",
      "connect ECONNREFUSED 10.0.0.5:8080",
      "operator already on a call",
    ];
    for (const erro of comuns) {
      expect(ehRecusaDeVersaoDoCliente(erro)).toBe(false);
      expect(
        motivoDoFimDoPareamento({ state: "logged_out", paired: false, erro, teveQr: false }),
      ).toBe("erro_do_pareamento");
    }
  });

  it("sem texto e sem código exibido: sem_codigo — nunca 'venceu'", () => {
    expect(motivoDoFimDoPareamento({ state: "logged_out", paired: false, teveQr: false })).toBe(
      "sem_codigo",
    );
  });

  it("código exibido e caducado: codigo_venceu", () => {
    expect(motivoDoFimDoPareamento({ state: "logged_out", paired: false, teveQr: true })).toBe(
      "codigo_venceu",
    );
  });

  it("evento que NÃO é fim de pareamento não vira motivo", () => {
    expect(motivoDoFimDoPareamento({ state: "qr", paired: false, teveQr: true })).toBeNull();
    expect(
      motivoDoFimDoPareamento({ state: "connecting", paired: false, teveQr: false }),
    ).toBeNull();
    // Pareado é sucesso, mesmo com `state` estranho.
    expect(
      motivoDoFimDoPareamento({ state: "logged_out", paired: true, teveQr: false }),
    ).toBeNull();
  });

  it("a lista fechada recusa o que não é motivo de pareamento", () => {
    expect(ehMotivoDoFimDoPareamento("sem_codigo")).toBe(true);
    expect(ehMotivoDoFimDoPareamento("client_outdated")).toBe(true);
    // `aparelho_desvinculado` é o desfecho de quem JÁ estava pareado — não é
    // motivo de pareamento falhado e a tela não deve tratá-lo como tal.
    expect(ehMotivoDoFimDoPareamento("aparelho_desvinculado")).toBe(false);
    expect(ehMotivoDoFimDoPareamento(null)).toBe(false);
    expect(ehMotivoDoFimDoPareamento(42)).toBe(false);
  });
});
