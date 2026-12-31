/**
 * A FÁBRICA do dublê de transporte de conversão (#5391, fatia 3).
 *
 * Mesma lição de `regra-de-conversao.ts`, aplicada ao outro tipo que cresce:
 * `TransporteDeConversao` já ganhou dois membros obrigatórios nesta saga, e
 * CADA vez o conserto foi acrescentar a linha em todos os literais de teste —
 * três vezes no mesmo PR. Aqui o literal mora em UM lugar: um membro
 * obrigatório novo quebra esta fábrica (uma vez) e não cada tela.
 *
 * O `identificadoresNoEvento` do padrão DELEGA ao transporte real da Meta
 * (`identificadoresNoEventoMeta`), pela mesma razão do cabeçalho de
 * `montarUserData`: lista paralela no dublê envelhece calada. Quem precisa de
 * uma resposta própria passa por override — nunca escreve o literal inteiro.
 *
 * `enviar` é obrigatório: é o que os testes medem (contagem, payload, ordem).
 * Um padrão silencioso aqui faria o teste passar sem enviar nada.
 */
import type { TransporteDeConversao } from "@/lib/plataformas-de-anuncio/types";
import { identificadoresNoEventoMeta } from "@/lib/plataformas-de-anuncio/meta/conversions";

export function transporteDeTeste(
  parcial: Partial<TransporteDeConversao> & Pick<TransporteDeConversao, "enviar">,
): TransporteDeConversao {
  return {
    plataforma: "meta_ads",
    identificadoresNoEvento: identificadoresNoEventoMeta,
    ...parcial,
  };
}
