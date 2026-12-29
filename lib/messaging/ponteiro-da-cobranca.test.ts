import { expect, it } from "vitest";

import { semLinkNemCodigo } from "./ponteiro-da-cobranca";

it("o modelo não lê o link nem o código, e o resto da conversa fica igual", () => {
  const cobranca = { pagamento_recebimento_id: "id-1" };
  expect(semLinkNemCodigo("Consulta: R$ 150,00.\nPague por aqui: https://pague/1", cobranca)).toBe("Consulta: R$ 150,00.\nPague por aqui: [link de pagamento, enviado pelo sistema]");
  expect(semLinkNemCodigo("Veja https://site.com", {})).toBe("Veja https://site.com");
  expect(semLinkNemCodigo("00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D", null)).toMatch(/^\[código Pix/);
});
