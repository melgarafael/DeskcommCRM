/**
 * O BLOCO DA AGENDA FALA O IDIOMA DA ORGANIZAÇÃO — a fatia que ficou declarada
 * na #5725.
 *
 * ─── Por que este arquivo existe, e o que ele remede ────────────────────────
 *
 * A reabertura da #4260 fechou os blocos residentes que nasceram só em
 * português (`blocos-residentes-no-idioma.test.ts`): o interesse no banco
 * externo, a nota de voz e o modo `agente_decide`. Ficou UM de fora, registrado
 * como exceção no cabeçalho de `idioma-do-turno.ts`: o `agendaSystemBlock` — o
 * bloco que ensina o modelo a nunca confirmar um horário sem checar.
 *
 * Ele é o único bloco residente COMPOSTO ramo a ramo por `tem(ferramenta)`: o
 * texto muda conforme as ferramentas do agente, então o bloco inteiro não cabe
 * numa entrada do dicionário e ficava em português em qualquer locale. Um turno
 * em espanhol lia prosa portuguesa no meio do `system` — o atrito que a #4260
 * descreve ("blocos do motor injetados em português enviesam o modelo").
 *
 * Este teste usa a montagem REAL (`blocosDoSistemaDoTurno` + `blocosNoIdioma`),
 * nunca uma lista à mão, e cobre o PIOR caso: um agente com todas as
 * ferramentas de agenda — o bloco nomeia as ferramentas, interpola a
 * remarcação e escolhe cada ramo condicional.
 */
import { describe, expect, it } from "vitest";

import { blocosNoIdioma } from "./idioma-do-turno";
import { blocosDeAgendaResidentes, blocosDoSistemaDoTurno } from "./inbound-turn";

/** Um agente com as DUAS ferramentas de marcação — o ramo que junta os nomes. */
const FERRAMENTAS = [
  "crm_find_free_slots",
  "crm_list_event_types",
  "crm_book_appointment",
  "crm_find_and_book_appointment",
  "crm_reschedule_appointment",
];

/** Mensagem de vazamento — literal, para o vermelho dizer exatamente o quê. */
const VAZOU_AGENDA = "o bloco da agenda vazou em português no turno em espanhol";

/**
 * O prompt do agente por idioma. Mapa, e não uma comparação com o literal do
 * espanhol: o guarda da `idioma-do-turno.test.ts` reprova comparação de idioma
 * com literal fora do módulo do idioma, e este teste não é exceção à regra.
 */
const PROMPT_DO_AGENTE: Record<"pt-BR" | "es", string> = {
  "pt-BR": "Instruções do agente.",
  es: "Instrucciones del agente.",
};

/** O `system` do turno como ele sai para o modelo, no idioma pedido. */
function systemDoTurno(idioma: "pt-BR" | "es"): string {
  const blocos = blocosDoSistemaDoTurno({
    promptDoAgente: PROMPT_DO_AGENTE[idioma],
    casosLigados: false,
    toolIds: FERRAMENTAS,
    previewKind: null,
    idioma,
    blocoDaVoz: null,
  });
  return blocosNoIdioma(blocos, idioma).join("\n\n");
}

describe("o bloco residente da agenda fala o idioma da organização (#4260)", () => {
  it("es: não vaza a prosa de agenda em português", () => {
    const sistema = systemDoTurno("es");
    expect(sistema, VAZOU_AGENDA).not.toContain("## Agenda — nunca confirme sem checar");
    expect(sistema, VAZOU_AGENDA).not.toContain("Checar e marcar horário");
    expect(sistema, VAZOU_AGENDA).not.toContain("EXCEÇÃO");
    expect(sistema, VAZOU_AGENDA).not.toContain("para remarcação");
    // Os três parágrafos condicionais: cada um é uma chave própria no
    // dicionário, e uma edição do texto em português sem a chave devolveria
    // o parágrafo em português em silêncio.
    expect(sistema, VAZOU_AGENDA).not.toContain("Isso NÃO é desculpa para procrastinar");
    expect(sistema, VAZOU_AGENDA).not.toContain("Se o lead escolheu um horário");
    expect(sistema, VAZOU_AGENDA).not.toContain("Se o lead já disse DIA e HORA");
    // A conjunção dos nomes de ferramenta não pode sair em português.
    expect(sistema, VAZOU_AGENDA).not.toContain(" ou `crm_");
  });

  it("es: leva a versão em espanhol, com os nomes de ferramenta preservados", () => {
    const sistema = systemDoTurno("es");
    expect(sistema).toContain("## Agenda — nunca confirmes sin verificar");
    expect(sistema).toContain("EXCEPCIÓN");
    expect(sistema).toContain("para reprogramación");
    expect(sistema).toContain(" o `crm_find_and_book_appointment`");
    // Nome de ferramenta é código: não muda de idioma.
    expect(sistema).toContain("`crm_book_appointment`");
    expect(sistema).toContain("`crm_find_and_book_appointment`");
  });

  it("pt-BR: o bloco continua o texto de hoje, byte a byte (controle)", () => {
    const sistema = systemDoTurno("pt-BR");
    for (const bloco of blocosDeAgendaResidentes(FERRAMENTAS)) {
      expect(sistema, "o bloco em pt-BR mudou em relação ao texto de hoje").toContain(bloco);
    }
    expect(sistema).toContain("## Agenda — nunca confirme sem checar");
    expect(sistema).toContain(" ou `crm_find_and_book_appointment`");
    expect(sistema).toContain("para remarcação");
  });
});
