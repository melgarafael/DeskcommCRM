import { describe, expect, it } from "vitest";

import type { SituacaoNoGateway } from "./adaptadores/porta";
import { decidirDesfecho } from "./desfecho";
import type { SituacaoDoRecebimento } from "./vocabulario";

const decide = (status: SituacaoDoRecebimento, jaPago: number | null, situacao: SituacaoNoGateway, pagoCents = 0, estornadoCents = 0, antes: { valor_devolvido_cents?: number; external_id?: string } = {}) =>
  decidirDesfecho({ status, valor_cents: 15_000, valor_pago_cents: jaPago, ...antes }, { situacao, pagoCents, estornadoCents });
const muda = (status: string, motivo: string | null, efeitos: boolean) => ({ tipo: "muda", status, motivo, efeitos });

describe("a tabela de desfechos", () => {
  it.each([
    ["igual ao cobrado", "pendente", null, 15_000, muda("paga", null, true)],
    ["a mais", "pendente", null, 15_001, muda("paga", "a_maior", true)],
    ["a menos", "pendente", null, 14_999, muda("a_conferir", "a_menor", false)],
    ["completou o que faltava", "a_conferir", 14_999, 15_000, muda("paga", null, true)],
    ["pago depois de cancelada", "cancelada", null, 15_000, muda("a_conferir", "fora_do_prazo", false)],
    ["pago depois de expirada", "expirada", null, 15_000, muda("a_conferir", "fora_do_prazo", false)],
    ["outro pagamento", "paga", 15_000, 30_000, muda("paga", "em_dobro", false)],
    ["a mesma leitura de novo", "paga", 15_000, 15_000, { tipo: "nada" }],
    ["a mesma leitura a menos de novo", "a_conferir", 14_999, 14_999, { tipo: "nada" }],
    ["cancelada e já a conferir", "a_conferir", 15_000, 15_000, { tipo: "nada" }],
  ] as const)("%s", (_nome, status, jaPago, pago, esperado) => {
    expect(decide(status, jaPago, "paga", pago)).toEqual(esperado);
  });

  it("apagada no gateway cancela só o que estava aberto", () => {
    expect(decide("pendente", null, "cancelada")).toEqual(muda("cancelada", null, false));
    expect(decide("paga", 15_000, "cancelada")).toEqual({ tipo: "nada" });
    expect(decide("cancelada", null, "cancelada")).toEqual({ tipo: "nada" });
  });

  it("em atraso continua pendente", () => {
    expect(decide("pendente", null, "atrasada")).toEqual({ tipo: "nada" });
  });

  it("devolução total vira situação; em parte guarda quanto, uma vez só", () => {
    expect(decide("paga", 15_000, "estornada", 15_000, 15_000)).toEqual(muda("estornada", null, false));
    expect(decide("estornada", 15_000, "estornada", 15_000, 15_000)).toEqual({ tipo: "nada" });
    expect(decide("paga", 15_000, "paga", 15_000, 5_000)).toEqual({ tipo: "devolveu_parte", devolvidoCents: 5_000 });
    expect(decide("paga", 15_000, "paga", 15_000, 5_000, { valor_devolvido_cents: 5_000 })).toEqual({ tipo: "nada" });
  });

  it("quem já tinha baixa à mão e paga pelo código pagou em dobro", () => {
    expect(decide("paga", 15_000, "paga", 15_000, 0, { external_id: "baixa-manual:x" })).toEqual(muda("paga", "em_dobro", false));
    expect(decide("paga", 15_000, "paga", 15_000, 0, { external_id: "pay_1" })).toEqual({ tipo: "nada" });
  });

  it("devolução em andamento, contestação e situação nova avisam sem mexer na linha", () => {
    expect(decide("paga", 15_000, "em_estorno", 15_000)).toEqual({ tipo: "avisa", aviso: "devolvendo" });
    expect(decide("paga", 15_000, "contestada", 15_000)).toEqual({ tipo: "avisa", aviso: "contestada" });
    expect(decide("pendente", null, "desconhecida")).toEqual({ tipo: "avisa", aviso: "situacao_desconhecida" });
  });

  it("pago com devolução parcial marca pago primeiro", () => {
    expect(decide("pendente", null, "paga", 15_000, 5_000)).toEqual(muda("paga", null, true));
  });
});
