/** O que a máscara redige numa organização ucraniana, antes de ir para a IA. */
import { describe, expect, it } from "vitest";

import { anonymize, padroesDePii } from "@/lib/ai/anonymize";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";

const padroes = padroesDePii([perfilDoPais("UA")]);

describe("máscara da Ucrânia", () => {
  it.each(["+380671234567", "380671234567", "0671234567", "+38 (067) 123-45-67", "067 123 45 67"])(
    "telefone %s sai como [TELEFONE], inteiro",
    (telefone) => {
      expect(anonymize(`тел. ${telefone} дякую`, padroes).anonymized).toBe("тел. [TELEFONE] дякую");
    },
  );

  it("РНОКПП e IBAN", () => {
    const iban = "UA213223130000026007233566001";
    expect(anonymize(`код 1759013776, рахунок ${iban}.`, padroes).anonymized).toBe(
      "код [РНОКПП], рахунок [IBAN].",
    );
  });
});
