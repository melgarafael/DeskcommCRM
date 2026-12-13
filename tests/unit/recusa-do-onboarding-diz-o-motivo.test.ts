/**
 * A RECUSA DIZ O MOTIVO — "entre de novo" não resolve segundo fator em dívida.
 *
 * ─── O que este arquivo mede ───────────────────────────────────────────────
 * `chaveDaIa` e `aplicarQuadro` respondem com TEXTO para a tela, e o `catch` das
 * duas trocava qualquer `OnboardingError` por "Sua sessão expirou. Entre de
 * novo.". Enquanto a única recusa possível era sessão vencida, tudo bem. Agora
 * o contexto do wizard também recusa por papel e por segundo fator — e aí a
 * frase manda a pessoa fazer o que não resolve: entrar de novo devolve a mesma
 * sessão `aal1` e a tela devolve a mesma recusa, sem dizer por quê.
 *
 * A regra: motivo de ACESSO (papel, segundo fator) vai para a tela com a
 * mensagem do próprio erro; o resto (sessão vencida, organização sumida)
 * continua com o padrão que cada action escreve.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { OnboardingError, recusaEmTexto } from "@/app/actions/onboarding/_shared";

const PADRAO = "Sua sessão expirou. Entre de novo.";

describe("recusaEmTexto", () => {
  it("⭐ segundo fator em dívida chega na tela com o pedido de verificação", () => {
    const texto = recusaEmTexto(
      new OnboardingError("mfa_required", "Confirme a verificação em duas etapas."),
      PADRAO,
    );
    expect(texto).toBe("Confirme a verificação em duas etapas.");
    expect(texto).not.toContain("sessão expirou");
  });

  it("⭐ papel insuficiente chega com o motivo, não como sessão vencida", () => {
    expect(
      recusaEmTexto(new OnboardingError("forbidden", "Só um administrador da empresa segue neste passo."), PADRAO),
    ).toBe("Só um administrador da empresa segue neste passo.");
  });

  it("sessão vencida continua dizendo que a sessão venceu", () => {
    expect(recusaEmTexto(new OnboardingError("auth_required", "Sem sessão."), PADRAO)).toBe(PADRAO);
  });

  it("organização sumida também mantém o padrão da action", () => {
    expect(recusaEmTexto(new OnboardingError("no_active_org", "Sem organização ativa."), PADRAO)).toBe(PADRAO);
  });

  it("erro que não é do wizard não é reescrito pela camada de cima", () => {
    expect(recusaEmTexto(new Error("boom"), PADRAO)).toBe(PADRAO);
  });
});

describe("as duas actions que respondem com texto usam a régua", () => {
  const raiz = join(__dirname, "..", "..");

  for (const arquivo of ["app/actions/onboarding/chaveDaIa.ts", "app/actions/onboarding/montarQuadro.ts"]) {
    it(`${arquivo} não troca toda recusa por "sessão expirou"`, () => {
      const fonte = readFileSync(join(raiz, arquivo), "utf8");
      expect(fonte).toContain("recusaEmTexto(");
      // A frase pode continuar no arquivo — como PADRÃO do helper, que é o certo.
      expect(fonte).not.toMatch(/if \(err instanceof OnboardingError\) return \{ ok: false, erro: "Sua sessão expirou/);
    });
  }
});
