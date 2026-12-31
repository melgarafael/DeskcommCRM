/** O que a máscara redige numa organização ucraniana, antes de ir para a IA. */
import { describe, expect, it } from "vitest";

import { anonymize, detectResidualPii, padroesDePii } from "@/lib/ai/anonymize";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";

const padroes = padroesDePii([perfilDoPais("UA")]);

describe("máscara da Ucrânia", () => {
  it.each([
    "+380671234567",
    "380671234567",
    "0671234567",
    "+38 (067) 123-45-67",
    "067 123 45 67",
    "+380 67 123 45 67",
    "+380 (67) 123-45-67",
    "+380-67-123-45-67",
    "+380.67.123.45.67",
  ])(
    "telefone %s sai como [TELEFONE], inteiro",
    (telefone) => {
      const texto = `тел. ${telefone} дякую`;
      const mascarado = anonymize(texto, padroes).anonymized;
      expect(mascarado).toBe("тел. [TELEFONE] дякую");
      // A guarda final da ingestão no acervo lê o mesmo padrão: vê o número antes e nada depois.
      expect(detectResidualPii(texto, padroes)).toBe("telefoneUA");
      expect(detectResidualPii(mascarado, padroes)).toBeNull();
    },
  );

  // A regra ucraniana sozinha: o padrão universal de telefone, que vem depois, não entra na conta.
  it.each(["+55 11 91234-5678", "+351 912 345 678", "551191234567", "+48 67 123 45 67", "conta 4380 67 123 45 67"])(
    "a regra ucraniana não lê %s como telefone",
    (texto) => {
      const telefoneUA = padroes.find((p) => p.tipo === "telefoneUA");
      expect(telefoneUA).toBeDefined();
      expect(new RegExp(telefoneUA?.fonte ?? "").test(texto)).toBe(false);
    },
  );

  it("РНОКПП e IBAN", () => {
    const iban = "UA213223130000026007233566001";
    expect(anonymize(`код 1759013776, рахунок ${iban}.`, padroes).anonymized).toBe(
      "код [РНОКПП], рахунок [IBAN].",
    );
  });
});
