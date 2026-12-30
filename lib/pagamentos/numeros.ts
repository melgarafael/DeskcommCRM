/**
 * OS CINCO NÚMEROS de Pagamentos de clientes (desenho §12.1, Entrega 5). Pura: a
 * rota lê as linhas que a pessoa enxerga, daqui sai a conta. Conta de teste não
 * chega aqui.
 */
import { MOEDA_PADRAO } from "@/lib/money";

import type { Cobranca } from "./cobranca";

export const PERIODOS_EM_DIAS = [7, 30, 90] as const;
export const COLUNAS_DOS_NUMEROS =
  "status, prova, valor_cents, valor_pago_cents, valor_devolvido_cents, moeda, instrumento, enviado_em, pago_em, created_at, criado_por_user_id, criado_por_agente_id";
export type LinhaDosNumeros = Pick<
  Cobranca,
  "status" | "prova" | "valor_cents" | "valor_pago_cents" | "valor_devolvido_cents" | "moeda" | "instrumento" | "enviado_em" | "pago_em" | "created_at" | "criado_por_user_id" | "criado_por_agente_id"
>;

/** Chegou ao cliente: saiu pela conversa, ou foi paga (o link pode ter ido por fora). O filtro da lista é o mesmo. */
export const FILTRO_DAS_ENVIADAS = "enviado_em.not.is.null,pago_em.not.is.null";
const enviada = (l: LinhaDosNumeros) => l.enviado_em !== null || l.pago_em !== null;

export interface Numeros {
  enviadas: number;
  pagas: number;
  cobrado_cents: number;
  recebido_cents: number;
  /** Mediana, só do que o meio de pagamento datou: baixa à mão tem a hora de quem marcou. */
  tempo_ate_pagar_ms: number | null;
}

function somar(linhas: readonly LinhaDosNumeros[]): Numeros {
  const enviadas = linhas.filter(enviada);
  const pagas = enviadas.filter((l) => l.status === "paga");
  // ponytail: só a moeda do produto entra na soma; outra moeda só existe no modo manual.
  const emReais = (l: LinhaDosNumeros) => l.moeda === MOEDA_PADRAO;
  const tempos = pagas
    .filter((l) => l.prova !== "baixa_manual")
    .map((l) => Date.parse(l.pago_em!) - Date.parse(l.enviado_em ?? l.created_at))
    .filter((ms) => ms >= 0)
    .sort((a, b) => a - b);
  const meio = Math.floor(tempos.length / 2);
  return {
    enviadas: enviadas.length,
    pagas: pagas.length,
    cobrado_cents: enviadas.filter(emReais).reduce((s, l) => s + Number(l.valor_cents), 0),
    recebido_cents: pagas.filter(emReais).reduce((s, l) => s + Number(l.valor_pago_cents ?? l.valor_cents) - Number(l.valor_devolvido_cents ?? 0), 0),
    tempo_ate_pagar_ms: tempos.length === 0 ? null : tempos.length % 2 ? tempos[meio]! : (tempos[meio - 1]! + tempos[meio]!) / 2,
  };
}

/** O que a equipe desfez do que o agente pediu, inclusive o que ele só sugeriu. */
export interface AcertoDoAgente {
  pedidas: number;
  canceladas: number;
  devolvidas: number;
  vencidas: number;
  sugestoes_recusadas: number;
}

function agrupar(linhas: readonly LinhaDosNumeros[], de: (l: LinhaDosNumeros) => string | null) {
  const grupos = new Map<string, LinhaDosNumeros[]>();
  for (const l of linhas) {
    const id = de(l);
    if (id) grupos.set(id, [...(grupos.get(id) ?? []), l]);
  }
  return [...grupos];
}

export function calcularNumeros(linhas: readonly LinhaDosNumeros[]) {
  const quantas = (ls: readonly LinhaDosNumeros[], f: (l: LinhaDosNumeros) => boolean) => ls.filter(f).length;
  return {
    total: somar(linhas),
    // Sugestão aprovada é de quem aprovou; cobrança que a IA fez sozinha é do agente.
    pessoas: agrupar(linhas, (l) => l.criado_por_user_id)
      .map(([id, ls]) => ({ id, ...somar(ls) }))
      .filter((g) => g.enviadas > 0)
      .sort((a, b) => b.recebido_cents - a.recebido_cents || b.enviadas - a.enviadas),
    agentes: agrupar(linhas, (l) => l.criado_por_agente_id)
      .map(([id, ls]) => ({
        id,
        ...somar(ls.filter((l) => l.criado_por_user_id === null)),
        acerto: {
          pedidas: ls.length,
          // Sem instrumento, nunca passou de sugestão.
          canceladas: quantas(ls, (l) => l.status === "cancelada" && l.instrumento !== null && enviada(l)),
          devolvidas: quantas(ls, (l) => l.status === "estornada"),
          vencidas: quantas(ls, (l) => l.status === "expirada" && l.instrumento !== null),
          sugestoes_recusadas: quantas(ls, (l) => l.status === "cancelada" && l.instrumento === null),
        } satisfies AcertoDoAgente,
      }))
      .sort((a, b) => b.recebido_cents - a.recebido_cents || b.acerto.pedidas - a.acerto.pedidas),
  };
}
export type NumerosDosPagamentos = ReturnType<typeof calcularNumeros>;
