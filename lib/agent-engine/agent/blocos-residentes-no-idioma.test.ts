/**
 * OS BLOCOS RESIDENTES DO TURNO FALAM O IDIOMA DA ORGANIZAÇÃO — a reabertura da
 * #4260 no caminho REAL de montagem.
 *
 * ─── Por que este arquivo existe, e o que ele mede ─────────────────────────
 *
 * O conserto da #4260 (`idioma-do-turno.test.ts`) mede uma lista de blocos
 * escrita À MÃO. Dois blocos residentes entraram no `system` DEPOIS daquele
 * conserto e nasceram só em português, sem tradução no dicionário:
 *
 *   - `INTERESSE_EXTERNO_SYSTEM_BLOCK` (Spec 25, R5c) — o ensino de registrar o
 *     item do banco externo com `crm_create_lead`;
 *   - `BLOCO_DA_RESPOSTA_FALADA` (nota de voz da ElevenLabs) — o que manda o
 *     modelo escrever para ser ouvido;
 *   - `BLOCO_DO_AGENTE_DECIDE` (#4228) — o bloco do modo `agente_decide`, em que
 *     o próprio modelo escolhe falar com `falar: true`.
 *
 * Com `organizations.locale = es`, `blocosNoIdioma` procura a chave no
 * dicionário, não acha e devolve a chave em português. O modelo lê um turno em
 * espanhol com um bloco inteiro em português — exatamente o atrito que a #4260
 * descreve: "blocos do motor injetados em português enviesam o modelo".
 *
 * Este teste usa a montagem de VERDADE (`blocosDoSistemaDoTurno` +
 * `blocosNoIdioma`), e não a lista à mão, para que a próxima fatia que
 * acrescentar um bloco sem tradução caia aqui no dia em que for escrita.
 */
import { describe, expect, it } from "vitest";

import { blocosNoIdioma } from "./idioma-do-turno";
import { blocosDoSistemaDoTurno } from "./inbound-turn";
import {
  BLOCO_DA_RESPOSTA_FALADA,
  BLOCO_DO_AGENTE_DECIDE,
  blocoDaRespostaFalada,
  type VozResolvidaDoTurno,
} from "./voz-do-turno";

const FERRAMENTAS_COM_BANCO_EXTERNO = ["crm_consultar_receita", "crm_create_lead"];

/** A voz resolvida que basta para o bloco do sistema (o texto não usa a chave). */
const VOZ = { apiKey: "k", voiceId: "v1", formato: "mp3" as const } satisfies VozResolvidaDoTurno;

/**
 * O prompt do agente em cada idioma. Mapa, e não uma comparação de igualdade
 * com o código do espanhol: o guarda da `idioma-do-turno.test.ts` reprova
 * comparação de idioma com literal fora do módulo do idioma, e este teste não
 * é exceção à regra.
 */
const PROMPT_DO_AGENTE: Record<"pt-BR" | "es", string> = {
  "pt-BR": "Instruções do agente.",
  es: "Instrucciones del agente.",
};

/** O `system` do turno como ele sai para o modelo, no idioma pedido. */
function systemDoTurno(
  idioma: "pt-BR" | "es",
  blocoDaVoz: string | null = BLOCO_DA_RESPOSTA_FALADA,
): string {
  const blocos = blocosDoSistemaDoTurno({
    promptDoAgente: PROMPT_DO_AGENTE[idioma],
    casosLigados: true,
    toolIds: FERRAMENTAS_COM_BANCO_EXTERNO,
    previewKind: "assisted",
    idioma,
    // O bloco da voz chega em português (é a chave); quem traduz é `blocosNoIdioma`.
    blocoDaVoz,
  });
  return blocosNoIdioma(blocos, idioma).join("\n\n");
}

describe("os blocos residentes do turno falam o idioma da organização (#4260)", () => {
  it("es: o bloco do banco externo não vaza a prosa em português", () => {
    const sistema = systemDoTurno("es");
    expect(
      sistema,
      "o bloco do interesse externo vazou em português no turno em espanhol",
    ).not.toContain("## Banco de dados externo — o cliente escolheu um item");
    expect(sistema).toContain("## Base de datos externa — el cliente eligió un artículo");
  });

  it("es: o bloco da nota de voz (ElevenLabs) fala o idioma do turno", () => {
    const sistema = systemDoTurno("es");
    expect(
      sistema,
      "o bloco da nota de voz vazou em português no turno em espanhol",
    ).not.toContain("## Esta resposta vai sair como NOTA DE VOZ");
    expect(sistema).toContain("## Esta respuesta saldrá como NOTA DE VOZ");
  });

  it("es: o bloco do modo 'o agente decide' (ElevenLabs) também fala o idioma do turno", () => {
    // O caminho REAL: o bloco nasce em `blocoDaRespostaFalada` e chega ao
    // `system` pelo mesmo `blocosDoSistemaDoTurno` + `blocosNoIdioma`.
    const sistema = systemDoTurno(
      "es",
      blocoDaRespostaFalada({ ...VOZ, agenteDecide: true }),
    );
    expect(
      sistema,
      "o bloco da escolha de voz vazou em português no turno em espanhol",
    ).not.toContain("## Você decide se esta resposta sai como NOTA DE VOZ");
    expect(sistema).toContain("## Tú decides si esta respuesta sale como NOTA DE VOZ");
  });

  it("pt-BR: os blocos continuam o texto de hoje, byte a byte (controle)", () => {
    const sistema = systemDoTurno("pt-BR");
    // A chave é o próprio português: `traduzir` devolve o texto intacto.
    expect(sistema).toContain("## Banco de dados externo — o cliente escolheu um item");
    expect(sistema).toContain(BLOCO_DA_RESPOSTA_FALADA);
    expect(
      systemDoTurno("pt-BR", blocoDaRespostaFalada({ ...VOZ, agenteDecide: true })),
    ).toContain(BLOCO_DO_AGENTE_DECIDE);
  });
});
