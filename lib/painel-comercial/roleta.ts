/**
 * A REGRA DA ROLETA ASSISTIDA — quem é o próximo corretor de uma fila.
 *
 * A roleta não atribui sozinha: ela INDICA o próximo e uma pessoa confirma
 * (`roleta-servidor.ts`). Esta é a régua, pura, sem banco:
 *
 *  - PLACAR = atribuições que contam desde o início do ciclo ÷ peso. O próximo é
 *    quem tem o menor placar; empate pela ordem configurada (depois pelo id,
 *    para a resposta nunca depender da ordem em que o banco devolveu as linhas).
 *  - Com peso 1 para todos dá exatamente 1 para cada; com 2 × 1, dá 2 para 1.
 *  - O placar sai do LOG (as atividades `roleta_comercial` do lead), que nunca é
 *    apagado. Não existe contador guardado para dessincronizar.
 *  - Contam na roleta: a confirmação do próximo (`roleta`) e a atribuição a quem
 *    veio depois de um pulado (`pulo`, conta para quem RECEBEU). A atribuição
 *    manual (`manual`) não conta. Quem foi pulado não ganha ponto, então
 *    continua sendo o próximo.
 *  - Fora da fila: inativo e quem tem "ausente até" no futuro.
 *  - RETORNO: quem volta de uma ausência entra com o placar igualado ao MENOR
 *    placar dos outros naquele instante (e nunca abaixo do que já tinha). Assim
 *    ele volta a receber em alternância, sem receber uma enxurrada para
 *    "compensar" os dias fora. O instante vem da configuração (`ausente_ate`
 *    vencido ou `voltou_em`), e a conta é refeita do log a cada leitura.
 */
import type { FilaDaRoleta, MembroDaFila } from "./config";

export const TIPOS_DA_ROLETA = ["roleta", "pulo", "manual"] as const;
export type TipoDaRoleta = (typeof TIPOS_DA_ROLETA)[number];

/** Uma atribuição registrada, como sai do log. */
export interface EventoDaRoleta {
  tipo: TipoDaRoleta;
  /** Quem recebeu o lead. */
  corretor_id: string;
  /** ISO-8601. */
  em: string;
}

export interface PlacarDoMembro {
  id: string;
  ordem: number;
  peso: number;
  ativo: boolean;
  ausente: boolean;
  /** Atribuições que contaram desde o início do ciclo (sem as manuais). */
  recebidos_no_ciclo: number;
  placar: number;
}

export function contaNaRoleta(tipo: TipoDaRoleta): boolean {
  return tipo === "roleta" || tipo === "pulo";
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
};

export function estaAusente(m: Pick<MembroDaFila, "ausente_ate">, agora: Date): boolean {
  const ate = ms(m.ausente_ate);
  return ate !== null && ate > agora.getTime();
}

/** O instante do último retorno de ausência (já ocorrido), ou `null`. */
export function retornoDe(m: Pick<MembroDaFila, "ausente_ate" | "voltou_em">, agora: Date): number | null {
  const candidatos = [ms(m.ausente_ate), ms(m.voltou_em)].filter(
    (t): t is number => t !== null && t <= agora.getTime(),
  );
  return candidatos.length ? Math.max(...candidatos) : null;
}

export function placarDaFila(
  fila: Pick<FilaDaRoleta, "membros" | "ciclo_desde">,
  eventos: readonly EventoDaRoleta[],
  agora: Date,
): PlacarDoMembro[] {
  const inicio = ms(fila.ciclo_desde) ?? Number.NEGATIVE_INFINITY;
  const fim = agora.getTime();
  const contam = eventos
    .filter((e) => contaNaRoleta(e.tipo))
    .map((e) => ({ corretor_id: e.corretor_id, t: ms(e.em) }))
    .filter((e): e is { corretor_id: string; t: number } => e.t !== null && e.t >= inicio && e.t <= fim);

  const recebidos = (userId: string, ate = Number.POSITIVE_INFINITY, desde = inicio) =>
    contam.filter((e) => e.corretor_id === userId && e.t >= desde && e.t < ate).length;
  const peso = (m: MembroDaFila) => (m.peso > 0 ? m.peso : 1);

  return fila.membros.map((m) => {
    const total = recebidos(m.id);
    let placar = total / peso(m);
    const retorno = retornoDe(m, agora);
    if (retorno !== null && retorno > inicio) {
      // O menor placar entre os OUTROS que estavam na fila no instante da volta.
      const outros = fila.membros.filter((o) => {
        if (o.id === m.id || !o.ativo) return false;
        const ate = ms(o.ausente_ate);
        return !(ate !== null && ate > retorno);
      });
      if (outros.length) {
        const base = Math.min(...outros.map((o) => recebidos(o.id, retorno) / peso(o)));
        const depois = recebidos(m.id, Number.POSITIVE_INFINITY, retorno) / peso(m);
        placar = Math.max(placar, base + depois);
      }
    }
    return {
      id: m.id,
      ordem: m.ordem,
      peso: peso(m),
      ativo: m.ativo,
      ausente: estaAusente(m, agora),
      recebidos_no_ciclo: total,
      placar,
    };
  });
}

/** Ordem da vez: menor placar, depois a ordem configurada, depois o id. */
export function ordemDaVez(a: PlacarDoMembro, b: PlacarDoMembro): number {
  // Placar é razão de inteiros pequenos; a tolerância evita 1/3*3 ≠ 1.
  if (Math.abs(a.placar - b.placar) > 1e-9) return a.placar - b.placar;
  if (a.ordem !== b.ordem) return a.ordem - b.ordem;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** O próximo da vez entre os disponíveis, ou `null` se não há ninguém. */
export function proximoDaFila(
  placar: readonly PlacarDoMembro[],
  excluir: readonly string[] = [],
): PlacarDoMembro | null {
  const disponiveis = placar.filter((p) => p.ativo && !p.ausente && !excluir.includes(p.id));
  return [...disponiveis].sort(ordemDaVez)[0] ?? null;
}
