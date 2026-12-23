/**
 * O nome do provider de canal não pode chegar ao cliente — e isso não estava vigiado.
 *
 * Medido por sabotagem: zerando `PROVIDERES_DE_CANAL` no detector, os 143 testes de
 * vazamento continuavam VERDES. A cobertura existia no código e não existia em teste
 * nenhum, então qualquer refactor podia removê-la sem sintoma no CI.
 *
 * ⚠️ A primeira versão deste comentário dizia que a guarda era "improibível de escrever",
 * porque `lint-channels` reprovaria o nome do provider dentro de um teste. **Falso, e medido:**
 * o literal num arquivo sob `tests/` passa (exit 0); o mesmo literal em `lib/` reprova
 * (exit 1) — `ROOTS` é `["app","lib","components","workers"]` e nunca incluiu `tests/`.
 * A causa real da ausência é a chata: ninguém escreveu o teste. Fica registrado porque a
 * explicação elegante sobreviveu cercada de medição de verdade (sabotagem, controle
 * positivo, exit codes) — que é exatamente quando ninguém a checa.
 *
 * O teste DERIVA os nomes de `CHANNEL_CAPABILITIES` mesmo assim, por um motivo que se
 * sustenta sozinho: provider novo entra na cobertura sem ninguém lembrar de vir aqui.
 *
 * Derivar da mesma fonte não torna isto tautológico: o que se guarda é a propriedade
 * "todo provider conhecido é barrado". Se alguém esvaziar ou desligar a lista lá dentro,
 * este teste continua sabendo quais deveriam ser — e reprova.
 */
import { describe, expect, it } from "vitest";

import { detectarVazamentoInterno } from "@/lib/agent-engine/guardrails/vazamento-interno";
import { CHANNEL_CAPABILITIES, PROVIDERS_COM_NOME_DE_PALAVRA_COMUM } from "@/lib/channels/capabilities";

/**
 * Menos os providers cujo id é palavra comum do português: esses o cliente escreve e lê
 * todo dia, e barrá-los é o falso positivo vigiado no último caso deste arquivo.
 */
const PROVIDERS = Object.keys(CHANNEL_CAPABILITIES).filter(
  (p) => !PROVIDERS_COM_NOME_DE_PALAVRA_COMUM.includes(p),
);

describe("nome de provider de canal é vazamento", () => {
  /**
   * Guarda de vacuidade. Sem ela, um `CHANNEL_CAPABILITIES` vazio faria o `it.each`
   * abaixo rodar zero caso e o arquivo passar sem ter medido nada — o mesmo verde
   * silencioso que a sabotagem expôs, só que um andar acima.
   */
  it("a fonte derivada não está vazia (senão o resto deste arquivo é vácuo)", () => {
    expect(PROVIDERS.length).toBeGreaterThanOrEqual(2);
  });

  it.each(PROVIDERS)("barra o nome do provider: %s", (p) => {
    const r = detectarVazamentoInterno(`Não consegui enviar pelo ${p}, tente de novo.`);
    expect(r.achou, `o nome do provider chegou ao cliente`).toBe(true);
    expect(r.categorias).toContain("arquitetura");
  });

  /**
   * O risco deste gate é barrar demais: no follow-up determinístico o veto é drop
   * silencioso. A palavra do cliente que mais se aproxima aqui é "canal" — ele fala
   * "outro canal", "canal de atendimento", e isso NÃO pode morrer.
   */
  it("não barra a palavra do cliente que orbita o termo", () => {
    for (const frase of [
      "Prefere que eu te chame em outro canal?",
      "Esse é o nosso canal de atendimento.",
      "Te respondo pelo mesmo canal, combinado?",
    ]) {
      const r = detectarVazamentoInterno(frase);
      expect(r.achou, `barrado por ${r.categorias.join(",")}: ${r.termos.join(", ")}`).toBe(false);
    }
  });

  /**
   * Provider cujo id é palavra comum (#6730): com o canal de e-mail na matriz, a derivação
   * sem filtro passou a barrar pedido de contato em TODA instalação, com o canal ligado ou
   * não. Medido no head do PR antes do conserto: as frases abaixo barradas; na main, nenhuma.
   */
  it("não barra provider cujo nome é palavra comum do cliente", () => {
    for (const frase of [
      "Me passa seu email que eu envio a proposta.",
      "Pode me passar seu email para eu enviar a proposta?",
      "Enviei o orçamento no seu email agora há pouco.",
      "Me manda por email que eu confiro.",
      "Meu contato é joao@email.com.br",
      "Pode me passar seu E-mail ou Email?",
    ]) {
      const r = detectarVazamentoInterno(frase);
      expect(r.achou, `"${frase}" barrado por ${r.categorias.join(",")}: ${r.termos.join(", ")}`).toBe(false);
    }
  });
});
