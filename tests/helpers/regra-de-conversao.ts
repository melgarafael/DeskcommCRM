/**
 * A FÁBRICA do dublê de regra de conversão da etapa (#5391).
 *
 * O dublê existe para a TELA ser medida; ele não é o objeto do teste. Durante
 * a #5391 o mesmo conjunto de telas quebrou duas vezes pelo mesmo motivo: o
 * tipo `RegraDeConversao*` ganhou `identificadores` e depois
 * `identificadoresExigidos`, e cada arquivo de teste carregava o literal
 * inteiro à mão — o campo novo virava erro de compilação em TRÊS lugares, e o
 * conserto era acrescentar a linha em três lugares.
 *
 * Aqui o literal mora em UM lugar, e os dois campos que já mudaram de forma
 * saem das MESMAS funções que a produção usa para ler a coluna
 * (`identificadoresDaColuna`, `identificadoresExigidosDaColuna`): não há cópia
 * do padrão da plataforma no teste, nem combinação inventada que o banco
 * recusaria (`exigidos ⊆ identificadores`). Um campo obrigatório novo quebra
 * esta fábrica — uma vez — e não cada tela.
 *
 * Os testes seguem passando só o que medem (`enabled`, `googleCustomerId`,
 * `metaEvent`), e a asserção de cada um continua intocada.
 */
import {
  identificadoresDaColuna,
  identificadoresExigidosDaColuna,
} from "@/lib/conversoes/identificadores-da-conversao";
import { eventoDaEtapa, type RegraDeConversaoGoogle } from "@/lib/conversoes/regras-google";
import { eventoDaEtapaMeta, type RegraDeConversaoMeta } from "@/lib/conversoes/regras-meta";

/**
 * A regra de uma etapa do Google, completa. `id` e `stageId` são obrigatórios
 * porque são o que os seletores da tela procuram (`regra-<stageId>`); o resto
 * tem o mesmo padrão que o banco devolve para uma regra recém-criada.
 */
export function regraDeConversaoGoogle(
  parcial: Partial<RegraDeConversaoGoogle> & Pick<RegraDeConversaoGoogle, "id" | "stageId">,
): RegraDeConversaoGoogle {
  const identificadores = identificadoresDaColuna("google", parcial.identificadores ?? null);
  return {
    eventName: eventoDaEtapa(parcial.stageId),
    label: `Lead ${parcial.id}`,
    googleActionId: "123456",
    googleCustomerId: null,
    googleLoginCustomerId: null,
    category: "QUALIFIED_LEAD",
    includedInConversions: true,
    channel: "todos",
    enabled: true,
    configuredAt: "2026-11-25T12:00:00Z",
    ...parcial,
    identificadores,
    identificadoresExigidos: identificadoresExigidosDaColuna(
      "google",
      parcial.identificadoresExigidos ?? null,
      identificadores,
    ),
  };
}

/**
 * A regra de uma etapa da Meta, completa. `metaEvent` é obrigatório: é o que a
 * tela mostra e o que os testes de aviso/evento medem — um padrão silencioso
 * aqui faria o teste passar medindo outro evento.
 */
export function regraDeConversaoMeta(
  parcial: Partial<RegraDeConversaoMeta> & Pick<RegraDeConversaoMeta, "id" | "stageId" | "metaEvent">,
): RegraDeConversaoMeta {
  const identificadores = identificadoresDaColuna("meta", parcial.identificadores ?? null);
  return {
    eventName: eventoDaEtapaMeta(parcial.stageId),
    metaEventDaPagina: null,
    enabled: true,
    configuredAt: "2026-01-01T00:00:00Z",
    ...parcial,
    identificadores,
    identificadoresExigidos: identificadoresExigidosDaColuna(
      "meta",
      parcial.identificadoresExigidos ?? null,
      identificadores,
    ),
  };
}
