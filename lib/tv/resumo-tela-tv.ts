/**
 * O RESUMO DO «MODO TV» DO DESEMPENHO — a conta pura, sem banco e sem tela.
 *
 * O modo TV (`/app/metrics?modo=tv`) é um modo da tela de Desempenho, em tela
 * cheia, e não uma página própria (#6429, decisão A'). Ele mostra o que o
 * gerente consegue ler de longe:
 *
 *   1. meta do mês contra o vendido, por loja — VEM DO DESEMPENHO
 *      (`lib/metrics/metas-do-mes.ts` + `lib/metrics/meta-por-loja.ts`, a mesma
 *      leitura e a mesma projeção `projetarFimDaJanela` do painel «Meta do mês»);
 *   2. ranking do mês (vendedores) — este módulo;
 *   3. faixa «Hoje» (leads novos, passados pela IA, visitas, propostas, vendas)
 *      — este módulo.
 *
 * Aqui ficam só o ranking e a faixa «Hoje». Qualquer conta de meta que exista
 * neste arquivo seria uma segunda régua para o mesmo número; por isso não há.
 *
 * ─── Dinheiro só na moeda da organização ───────────────────────────────────
 *
 * Somar dólar com real inventa um número que não existe. Negócio em outra
 * moeda continua contando como VENDA (quantidade), mas fica fora da soma em
 * valor — a mesma regra de `somarValorRealizado` (`lib/metrics/meta-em-valor`).
 *
 * Módulo PURO: recebe linhas já lidas e devolve números.
 */
import { PAPEIS_HUMANOS, type Role } from "@/lib/auth/types";

/** Quem pode abrir o modo TV: os papeis humanos de leitura, inclusive «Somente leitura». */
export function podeLerTelaTv(role: string | null | undefined): role is Role {
  return typeof role === "string" && (PAPEIS_HUMANOS as readonly string[]).includes(role);
}

/** Quantas linhas o ranking traz. */
export const LIMITE_DO_RANKING = 10;

export interface NegocioGanhoBruto {
  id: string;
  status: string | null;
  closed_at: string | null;
  owner_user_id?: string | null;
  value_cents?: number | null;
  currency?: string | null;
}

export interface LinhaDoRanking {
  posicao: number;
  vendedor_id: string | null;
  nome: string | null;
  vendas: number;
  centavos: number;
}

export interface HojeDaTelaTv {
  leads_novos: number;
  passados_pela_ia: number;
  visitas: number;
  propostas: number;
  vendas: number;
}

export interface TelaTvDados {
  periodo: string;
  dia: string;
  fuso: string;
  gerado_em: string;
  moeda: string;
  ranking: LinhaDoRanking[];
  hoje: HojeDaTelaTv;
  truncado: boolean;
}

function compararTexto(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function centavosValidos(valor: number | null | undefined): number {
  if (typeof valor !== "number" || !Number.isFinite(valor) || valor <= 0) return 0;
  return Math.round(valor);
}

function moedaNormalizada(moeda: string | null | undefined): string {
  return (moeda ?? "").trim().toUpperCase();
}

function ganhoNaJanela(negocio: NegocioGanhoBruto, fromMs: number, toMs: number): boolean {
  if (negocio.status !== "won") return false;
  if (typeof negocio.closed_at !== "string" || negocio.closed_at === "") return false;
  const quando = Date.parse(negocio.closed_at);
  return Number.isFinite(quando) && quando >= fromMs && quando < toMs;
}

function valorNaMoedaDaOrg(negocio: NegocioGanhoBruto, moeda: string): number {
  const moedaDoNegocio = moedaNormalizada(negocio.currency) || moedaNormalizada(moeda);
  if (moedaDoNegocio !== moedaNormalizada(moeda)) return 0;
  return centavosValidos(negocio.value_cents);
}

/**
 * Ranking do mês: negócios GANHOS na janela agrupados pelo responsável.
 * Ordena por valor vendido, depois por quantidade, depois pelo nome.
 */
export function montarRankingDoMes(entrada: {
  negocios: readonly NegocioGanhoBruto[];
  janela: { from: string; to: string };
  moeda: string;
  nomes?: ReadonlyMap<string, string | null>;
  limite?: number;
}): LinhaDoRanking[] {
  const fromMs = Date.parse(entrada.janela.from);
  const toMs = Date.parse(entrada.janela.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return [];

  const porDono = new Map<string, { vendas: number; centavos: number }>();
  for (const negocio of entrada.negocios) {
    if (!ganhoNaJanela(negocio, fromMs, toMs)) continue;
    const chave = negocio.owner_user_id ?? "";
    const atual = porDono.get(chave) ?? { vendas: 0, centavos: 0 };
    atual.vendas += 1;
    atual.centavos += valorNaMoedaDaOrg(negocio, entrada.moeda);
    porDono.set(chave, atual);
  }

  const linhas = [...porDono.entries()].map(([chave, conta]) => ({
    vendedor_id: chave || null,
    nome: chave ? (entrada.nomes?.get(chave) ?? null) : null,
    vendas: conta.vendas,
    centavos: conta.centavos,
  }));
  linhas.sort(
    (a, b) =>
      b.centavos - a.centavos ||
      b.vendas - a.vendas ||
      compararTexto(a.nome ?? "", b.nome ?? "") ||
      compararTexto(a.vendedor_id ?? "", b.vendedor_id ?? ""),
  );
  return linhas
    .slice(0, entrada.limite ?? LIMITE_DO_RANKING)
    .map((linha, indice) => ({ ...linha, posicao: indice + 1 }));
}

/** Quantos negócios GANHOS fecharam dentro do dia civil `[from, to)`. */
export function contarVendasNoDia(
  negocios: readonly NegocioGanhoBruto[],
  janelaDoDia: { from: string; to: string },
): number {
  const fromMs = Date.parse(janelaDoDia.from);
  const toMs = Date.parse(janelaDoDia.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 0;
  let total = 0;
  for (const negocio of negocios) {
    if (ganhoNaJanela(negocio, fromMs, toMs)) total += 1;
  }
  return total;
}
