/**
 * A QUEDA NA RESERVA DA ASSINATURA TEM ORIGEM E MOTIVO NA LINHA DE SUCESSO (#6304).
 *
 * A chamada que falhava na assinatura trocava `config` pela chave `openai` da
 * empresa e gravava a linha de sucesso com `origem_da_escolha` da escolha
 * original — só o `provider` mudava, e o motivo classificado (`limite_de_uso`,
 * `token_expirado`…) morria no log. Esta cerca prende as quatro pontas:
 *
 *  1. `sem-preco.ts` conhece `reserva_da_assinatura` e não a trata como furo
 *     de preço (nem no predicado em memória, nem no filtro SQL do orçamento);
 *  2. o seam grava a origem própria e o motivo na linha de sucesso (o trecho
 *     funcional está coberto também em `reserva-da-assinatura-no-seam.test.ts`);
 *  3. o tipo `OrigemDaEscolha` e a explicação da tela incluem a origem nova;
 *  4. a API e a aba Execuções selecionam e mostram o motivo.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const fonte = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("origem e motivo da reserva da assinatura (#6304)", () => {
  it("sem-preco conhece a origem nova e não a conta como chamada sem preço", () => {
    const semPreco = fonte("lib/ai/budget/sem-preco.ts");
    expect(semPreco).toContain('ORIGENS_LEGITIMAS_SEM_PRECO = ["reserva_da_assinatura"]');
    expect(semPreco).toMatch(/chamadaSemPrecoConta[\s\S]*ORIGENS_LEGITIMAS_SEM_PRECO\.some/);
    expect(semPreco).toContain("FILTRO_DE_ORIGEM_FORA_DO_ALERTA");

    const orcamento = fonte("lib/ai/budget/check.ts");
    expect(orcamento).toContain("FILTRO_DE_ORIGEM_FORA_DO_ALERTA");
    expect(orcamento).toMatch(/semPreco = semPreco\.or\(filtro\)/);
  });

  it("o seam grava origem própria e motivo na linha de sucesso", () => {
    const seam = fonte("lib/agent-engine/edge/llm/run-model-call.ts");
    expect(seam).toContain(
      'return { acao: "tentar_reserva", config: configDaReserva, motivo: decisaoDaQueda.motivo };',
    );
    expect(seam).toMatch(/motivoDaQuedaDaAssinatura\s*=\s*desfecho\?\.motivo/);
    expect(seam).toMatch(/origem\s*=\s*['"]reserva_da_assinatura['"]/);
    expect(seam).toContain("motivoDaQuedaQueCaiu()");
    expect(seam).toMatch(/motivo_da_queda\)[\s\S]{0,300}\$25/);
  });

  it("o resolver conhece a origem e a explicação, e o dicionário fala espanhol", () => {
    const resolver = fonte("lib/ai/pontos/resolver.ts");
    expect(resolver).toContain('| "reserva_da_assinatura"');
    expect(resolver).toContain('"A assinatura do ChatGPT não respondeu');
    const dicionario = fonte("lib/i18n/dicionario.ts");
    expect(dicionario).toContain("A assinatura do ChatGPT não respondeu");
    expect(dicionario).toContain("reserva da assinatura");
  });

  it("a API seleciona o motivo e a aba Execuções o mostra", () => {
    const rota = fonte("app/api/v1/ai/runs/route.ts");
    expect(rota).toContain("origem_da_escolha, motivo_da_queda");
    expect(rota).toContain("motivoDaQuedaRotulo: fraseDoMotivoDaQueda(l.motivo_da_queda)");

    const tela = fonte("app/app/ai/runs/_components/ExecucoesDeIa.tsx");
    expect(tela).toContain('data-testid="badge-reserva-da-assinatura"');
    expect(tela).toContain("e.motivoDaQuedaRotulo");
  });
});
