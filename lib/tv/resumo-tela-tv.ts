/**
 * O RESUMO DA TELA DE TV — a conta pura, sem banco e sem tela.
 *
 * A tela `/app/tv` mostra três blocos que o gerente consegue ler de longe:
 *
 *   1. meta do mês contra o vendido, por loja, com projeção pelo ritmo;
 *   2. ranking do mês (vendedores);
 *   3. faixa «Hoje» (leads novos, passados pela IA, visitas, propostas, vendas).
 *
 * ─── A loja é o setor ──────────────────────────────────────────────────────
 *
 * O produto não tem uma entidade «loja»: a divisão de uma empresa em lojas é
 * feita com os SETORES de atendimento (`attendant_sectors`), a mesma leitura
 * que a issue irmã #6431 usa para «visibilidade por loja (ou por setor)».
 * Logo, a meta da loja é a soma das metas dos vendedores que estão no setor.
 * Sem setor cadastrado, a organização inteira é uma loja só (o nome dela é o
 * nome da empresa); um vendedor com meta que não está em setor nenhum aparece
 * no grupo «sem loja» — nunca desaparece.
 *
 * ─── Projeção pelo ritmo ───────────────────────────────────────────────────
 *
 * A régua pedida é explícita: vendido do mês até hoje ÷ dias corridos × dias
 * do mês. Não é a fração de milissegundos do mês (que arredonda diferente às
 * 23h do último dia); é a contagem de dias do calendário no fuso da empresa.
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
import {
  INDICADORES_DE_META,
  type IndicadorDeMeta,
} from "@/lib/metrics/meta-em-valor";

/** Quem pode abrir a Tela de TV: os papeis humanos de leitura, inclusive «Somente leitura». */
export function podeLerTelaTv(role: string | null | undefined): role is Role {
  return typeof role === "string" && (PAPEIS_HUMANOS as readonly string[]).includes(role);
}

/** Quantas linhas o ranking traz. */
export const LIMITE_DO_RANKING = 10;

export interface SetorDaEmpresa {
  id: string;
  name: string;
  membros: readonly string[];
}

export interface MetaDeVendedor {
  vendedor_id: string;
  indicador: IndicadorDeMeta;
  alvo: number;
}

export interface NegocioGanhoBruto {
  id: string;
  status: string | null;
  closed_at: string | null;
  owner_user_id?: string | null;
  value_cents?: number | null;
  currency?: string | null;
}

export interface MetaDaLoja {
  loja_id: string | null;
  loja_nome: string | null;
  indicador: IndicadorDeMeta;
  alvo: number;
  vendido: number;
  percentual: number;
  atingida: boolean;
  projecao: number | null;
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
  metas_por_loja: MetaDaLoja[];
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
 * Projeção pelo ritmo: vendido até hoje ÷ dias corridos × dias do mês.
 * `null` quando não há dias corridos válidos (não se inventa número).
 */
export function projetarPeloRitmo(params: {
  vendido: number;
  diasCorridos: number;
  diasDoMes: number;
}): number | null {
  const { vendido, diasCorridos, diasDoMes } = params;
  if (!Number.isFinite(vendido) || vendido < 0) return null;
  if (!Number.isInteger(diasCorridos) || !Number.isInteger(diasDoMes)) return null;
  if (diasCorridos <= 0 || diasDoMes <= 0) return null;
  return Math.round((vendido / diasCorridos) * diasDoMes);
}

/**
 * Metas de vendedor agrupadas por loja (setor), com o vendido do mês e a
 * projeção pelo ritmo. A meta da loja é a SOMA das metas dos vendedores dela;
 * o vendido é o de todos os negócios ganhos na janela cujo dono está na loja.
 */
export function montarMetasPorLoja(entrada: {
  metas: readonly MetaDeVendedor[];
  setores: readonly SetorDaEmpresa[];
  negocios: readonly NegocioGanhoBruto[];
  janela: { from: string; to: string };
  moeda: string;
  nomeDaOrganizacao: string;
  diasCorridos: number;
  diasDoMes: number;
}): MetaDaLoja[] {
  const { metas, setores, negocios, moeda, nomeDaOrganizacao } = entrada;
  const fromMs = Date.parse(entrada.janela.from);
  const toMs = Date.parse(entrada.janela.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return [];

  const validas = metas.filter(
    (m) =>
      typeof m.vendedor_id === "string" &&
      m.vendedor_id !== "" &&
      Number.isFinite(m.alvo) &&
      m.alvo > 0 &&
      (INDICADORES_DE_META as readonly string[]).includes(m.indicador),
  );
  if (validas.length === 0) return [];

  interface Grupo {
    loja_id: string | null;
    loja_nome: string | null;
    vendedoresComMeta: Set<string>;
    vendedores: Set<string>;
  }
  const grupos: Grupo[] = [];

  const setoresReais = setores.filter((s) => s && typeof s.id === "string" && s.id !== "");
  const emAlgumSetor = new Set<string>();
  for (const setor of setoresReais) {
    const membros = new Set(setor.membros.filter((id) => typeof id === "string" && id !== ""));
    for (const id of membros) emAlgumSetor.add(id);
    const comMeta = new Set<string>();
    for (const m of validas) {
      if (membros.has(m.vendedor_id)) comMeta.add(m.vendedor_id);
    }
    // Setor sem nenhum vendedor com meta não tem alvo: não vira linha de meta.
    if (comMeta.size === 0) continue;
    grupos.push({
      loja_id: setor.id,
      loja_nome: setor.name?.trim() || null,
      vendedoresComMeta: comMeta,
      vendedores: membros,
    });
  }

  if (setoresReais.length === 0) {
    // Sem setores, a empresa inteira é a loja. O vendido só pode vir de quem
    // tem meta, porque é o único recorte de vendedores que existe aqui.
    const vendedores = new Set(validas.map((m) => m.vendedor_id));
    grupos.push({
      loja_id: null,
      loja_nome: nomeDaOrganizacao.trim() || null,
      vendedoresComMeta: vendedores,
      vendedores,
    });
  } else {
    const semLoja = new Set<string>();
    for (const m of validas) {
      if (!emAlgumSetor.has(m.vendedor_id)) semLoja.add(m.vendedor_id);
    }
    if (semLoja.size > 0) {
      grupos.push({
        loja_id: null,
        loja_nome: null,
        vendedoresComMeta: semLoja,
        vendedores: semLoja,
      });
    }
  }

  const saida: MetaDaLoja[] = [];
  for (const grupo of grupos) {
    for (const indicador of INDICADORES_DE_META) {
      const metasDoGrupo = validas.filter(
        (m) => m.indicador === indicador && grupo.vendedoresComMeta.has(m.vendedor_id),
      );
      if (metasDoGrupo.length === 0) continue;
      const alvo = metasDoGrupo.reduce((soma, m) => soma + Math.round(m.alvo), 0);
      let vendido = 0;
      for (const negocio of negocios) {
        if (!ganhoNaJanela(negocio, fromMs, toMs)) continue;
        const dono = negocio.owner_user_id ?? null;
        if (!dono || !grupo.vendedores.has(dono)) continue;
        if (indicador === "valor_vendido") {
          vendido += valorNaMoedaDaOrg(negocio, moeda);
        } else {
          vendido += 1;
        }
      }
      const percentual = alvo > 0 ? Math.round((vendido / alvo) * 100) : 0;
      saida.push({
        loja_id: grupo.loja_id,
        loja_nome: grupo.loja_nome,
        indicador,
        alvo,
        vendido,
        percentual,
        atingida: alvo > 0 && vendido >= alvo,
        projecao: projetarPeloRitmo({
          vendido,
          diasCorridos: entrada.diasCorridos,
          diasDoMes: entrada.diasDoMes,
        }),
      });
    }
  }

  return saida.sort(
    (a, b) =>
      compararTexto(a.loja_nome ?? "\uffff", b.loja_nome ?? "\uffff") ||
      INDICADORES_DE_META.indexOf(a.indicador) - INDICADORES_DE_META.indexOf(b.indicador),
  );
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
