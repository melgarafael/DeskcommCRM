/**
 * A janela das rotas de Desempenho em UM lugar (#5627).
 *
 * As rotas de métricas aceitam `from`/`to` ISO e recusam o que passa de 90
 * dias. A exceção é o período da TELA: ele é alinhado aos dias civis do fuso da
 * organização, e o dia em que o relógio recua tem 25 horas — 90 dias civis
 * viram 90 dias e 1 hora em ISO. Recalcular essa exceção em cada rota nova é a
 * "segunda versão da verdade" que o resto de `lib/metrics` evita.
 *
 * A função é PURA: quem lê o fuso da organização é a rota (uma consulta), e o
 * que chega aqui é o fuso já validado — ou `null` quando a rota nem precisou
 * consultá-lo (janela dentro do teto).
 */
import {
  datasDaJanela,
  janelaDoDesempenho,
  MAXIMO_DE_DIAS,
  MS_POR_DIA,
  type JanelaIso,
} from "./periodo-do-desempenho";

export const DIAS_PADRAO_DA_JANELA = 30;

export type VereditoDaJanela =
  { ok: true; janela: JanelaIso } | { ok: false; motivo: "ordem" | "limite"; dias: number };

/**
 * `from >= to` → `ordem`. Até 90 dias → aceita. Exatamente 91 dias ISO só passa
 * quando é o MESMO intervalo que `janelaDoDesempenho` calcula para o período
 * civil de 90 dias no fuso da organização (o recuo do relógio); qualquer outro
 * 91 é `limite`.
 */
export function vereditoDaJanela(from: Date, to: Date, fuso: string | null): VereditoDaJanela {
  const inicio = from.getTime();
  const fim = to.getTime();
  if (inicio >= fim) return { ok: false, motivo: "ordem", dias: 0 };

  const dias = Math.ceil((fim - inicio) / MS_POR_DIA);
  const janela = { from: from.toISOString(), to: to.toISOString() };
  if (dias <= MAXIMO_DE_DIAS) return { ok: true, janela };

  if (dias === MAXIMO_DE_DIAS + 1 && fuso) {
    const civil = janelaDoDesempenho(datasDaJanela({ from, to }, fuso), fuso);
    if ("janela" in civil && civil.janela.from === janela.from && civil.janela.to === janela.to) {
      return { ok: true, janela };
    }
  }

  return { ok: false, motivo: "limite", dias };
}
