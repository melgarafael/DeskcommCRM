/**
 * Vendas e conversão por anúncio e campanha no Desempenho (#6316) — conta PURA,
 * sem banco, para ligar os contatos novos da #5627 ao ganho × perda da #1750.
 *
 * ## A pergunta que o cartão responde
 *
 * Quem faz tráfego pago quer saber, por anúncio e por campanha: quantos
 * contatos chegaram no período, quantos viraram proposta, quantos fecharam,
 * quanto foi vendido e qual a taxa de conversão. O anúncio é o de PRIMEIRO
 * TOQUE gravado no contato (`ad_id`/`ad_title`), lido pelo MESMO leitor da
 * inbox (`lerAnuncioDoContato`); a campanha vem dos campos já normalizados de
 * `source_metadata` (`utm_campaign`/`campaign_name`), pela mesma régua da ficha
 * (`origemDoContato`).
 *
 * ## As réguas (explícitas para tela e teste dizerem a mesma coisa)
 *
 * - **Contatos**: fichas criadas na janela, agrupadas pelo primeiro toque. A
 *   janela da rota é `[from, to)`, semiaberta, como nos outros painéis.
 * - **Propostas**: contatos da coorte com ao menos um negócio (`crm_leads`)
 *   CRIADO dentro da janela. É contato distinto, não contagem de linhas: dois
 *   negócios da mesma pessoa continuam sendo uma proposta.
 * - **Vendas**: contatos da coorte com ao menos um negócio GANHO fechado
 *   (`status = 'won'`, `closed_at` dentro da janela). Também distinto por
 *   contato, para a taxa nunca passar de 100%.
 * - **Valor fechado**: soma de `value_cents` dos negócios ganhos fechados na
 *   janela. Venda sem valor entra na contagem e soma zero. Moeda estrangeira
 *   não se mistura com a da organização: a venda conta, o valor fica de fora.
 * - **Negócio não comercial** (#4191, `nao_comercial_em` preenchido) não conta
 *   como proposta nem como venda: é o mesmo `apenasComerciais` do funil, para o
 *   golpe que a operação tirou do comercial não reaparecer aqui como proposta.
 * - **Taxa de conversão**: vendas ÷ contatos. Sem contato no balde é `null`
 *   (nunca `0%` inventado); anúncio com contatos e sem venda é `0`, não `null`.
 *
 * ## O total não engole ninguém
 *
 * Assim como na #5627, quem chegou sem anúncio (ou sem campanha) tem LINHA
 * EXPLÍCITA (`sem_anuncio`, `sem_campanha`) e entra no `total`: a soma das
 * linhas por anúncio mais `sem_anuncio` fecha exatamente com `total`, e o mesmo
 * vale para campanha. Anúncio sem venda também não some: ele aparece com zero.
 * A campanha é lida independente do anúncio porque contato de site/LP pode ter
 * `utm_campaign` sem `ad_platform`; por isso as duas quebras têm totais iguais
 * em contatos, mas linhas diferentes.
 */
import { lerAnuncioDoContato } from "@/lib/leads/atribuicao-de-anuncio";
import { apenasComerciais } from "@/lib/leads/elegibilidade-comercial";
import { origemDoContato } from "@/lib/leads/origem-do-contato";

/** A janela semiaberta `[from, to)` já resolvida pela rota. */
export interface JanelaDaConversao {
  from: string;
  to: string;
}

/** O contato cru que a rota lê de `contacts`: id para ligar o negócio. */
export interface ContatoDaCoorte {
  id?: string | null;
  created_at?: string | null;
  source_metadata?: unknown;
  source?: string | null;
}

/** O negócio cru que a rota lê de `crm_leads` (não importa a ordem da união). */
export interface NegocioDaCoorte {
  id?: string | null;
  contact_id?: string | null;
  status?: string | null;
  value_cents?: number | null;
  currency?: string | null;
  created_at?: string | null;
  closed_at?: string | null;
  nao_comercial_em?: string | null;
}

export interface TotaisDaConversao {
  /** Contatos distintos da coorte no balde. */
  contatos: number;
  /** Contatos distintos com ao menos um negócio criado na janela. */
  propostas: number;
  /** Contatos distintos com ao menos um negócio ganho fechado na janela. */
  vendas: number;
  /** Soma dos valores dos negócios ganhos fechados na janela, na moeda da org. */
  valor_fechado_centavos: number;
  /** `vendas / contatos`; `null` quando o balde não tem contato. */
  taxa_conversao: number | null;
}

export interface LinhaDeConversaoPorAnuncio extends TotaisDaConversao {
  ad_id: string | null;
  titulo: string | null;
}

export interface LinhaDeConversaoPorCampanha extends TotaisDaConversao {
  campanha: string | null;
}

export interface ConversaoPorAnuncio {
  /** Moeda da organização; `null` quando a ficha da org não a trouxe. */
  moeda: string | null;
  total: TotaisDaConversao;
  por_anuncio: LinhaDeConversaoPorAnuncio[];
  sem_anuncio: LinhaDeConversaoPorAnuncio;
  por_campanha: LinhaDeConversaoPorCampanha[];
  sem_campanha: LinhaDeConversaoPorCampanha;
}

interface Balde {
  contatos: Set<string>;
  propostas: Set<string>;
  vendas: Set<string>;
  valor: number;
}

function baldeVazio(): Balde {
  return { contatos: new Set(), propostas: new Set(), vendas: new Set(), valor: 0 };
}

function dentroDaJanela(iso: string | null | undefined, janela: JanelaDaConversao): boolean {
  if (!iso) return false;
  const instante = Date.parse(iso);
  const de = Date.parse(janela.from);
  const ate = Date.parse(janela.to);
  if (!Number.isFinite(instante) || !Number.isFinite(de) || !Number.isFinite(ate)) return false;
  return instante >= de && instante < ate;
}

function textoNormalizado(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim() !== "" ? valor.trim() : null;
}

function resumir(balde: Balde): TotaisDaConversao {
  const contatos = balde.contatos.size;
  const vendas = balde.vendas.size;
  return {
    contatos,
    propostas: balde.propostas.size,
    vendas,
    valor_fechado_centavos: balde.valor,
    taxa_conversao: contatos > 0 ? vendas / contatos : null,
  };
}

function rotuloDoAnuncio(linha: { titulo: string | null; ad_id: string | null }): string {
  return linha.titulo ?? linha.ad_id ?? "";
}

export function montarConversaoPorAnuncio(entrada: {
  contatos: readonly ContatoDaCoorte[] | null | undefined;
  negocios: readonly NegocioDaCoorte[] | null | undefined;
  janela: JanelaDaConversao;
  moedaDaOrganizacao?: string | null;
}): ConversaoPorAnuncio {
  const contatos = Array.isArray(entrada.contatos) ? entrada.contatos : [];
  const negocios = apenasComerciais(Array.isArray(entrada.negocios) ? entrada.negocios : []);
  const moeda = textoNormalizado(entrada.moedaDaOrganizacao)?.toUpperCase() ?? null;

  const semAnuncio = { ad_id: null as string | null, titulo: null as string | null, balde: baldeVazio() };
  const semCampanha = { campanha: null as string | null, balde: baldeVazio() };
  const anuncios = new Map<
    string,
    { ad_id: string | null; titulo: string | null; balde: Balde }
  >();
  const campanhas = new Map<string, { campanha: string; balde: Balde }>();
  const contextos = new Map<string, { anuncio: Balde; campanha: Balde }>();
  const total = baldeVazio();

  for (const [indice, bruto] of contatos.entries()) {
    const contato = bruto ?? {};
    const chaveDoContato =
      typeof contato.id === "string" && contato.id.trim() !== ""
        ? contato.id.trim()
        : `sem-id:${indice}`;

    const anuncio = lerAnuncioDoContato(contato.source_metadata);
    const titulo = anuncio ? anuncio.titulo?.trim() || anuncio.texto?.trim() || null : null;
    const chaveDoAnuncio = anuncio
      ? anuncio.ad_id
        ? `id:${anuncio.ad_id}`
        : `texto:${titulo ?? ""}\u0000${anuncio.texto ?? ""}`
      : null;

    let baldeDoAnuncio = semAnuncio.balde;
    if (anuncio && chaveDoAnuncio) {
      let linha = anuncios.get(chaveDoAnuncio);
      if (!linha) {
        linha = { ad_id: anuncio.ad_id, titulo, balde: baldeVazio() };
        anuncios.set(chaveDoAnuncio, linha);
      } else if (!linha.titulo && titulo) {
        linha.titulo = titulo;
      }
      baldeDoAnuncio = linha.balde;
    }

    const meta =
      contato.source_metadata &&
      typeof contato.source_metadata === "object" &&
      !Array.isArray(contato.source_metadata)
        ? (contato.source_metadata as Record<string, unknown>)
        : null;
    const campanha = origemDoContato(meta, textoNormalizado(contato.source) ?? "").campanha;
    let baldeDaCampanha = semCampanha.balde;
    if (campanha) {
      let linha = campanhas.get(campanha);
      if (!linha) {
        linha = { campanha, balde: baldeVazio() };
        campanhas.set(campanha, linha);
      }
      baldeDaCampanha = linha.balde;
    }

    for (const balde of [baldeDoAnuncio, baldeDaCampanha, total]) {
      balde.contatos.add(chaveDoContato);
    }
    contextos.set(chaveDoContato, { anuncio: baldeDoAnuncio, campanha: baldeDaCampanha });
  }

  const negociosVistos = new Set<string>();
  for (const bruto of negocios) {
    if (!bruto) continue;
    const idDoNegocio = typeof bruto.id === "string" && bruto.id.trim() !== "" ? bruto.id.trim() : null;
    if (idDoNegocio) {
      if (negociosVistos.has(idDoNegocio)) continue;
      negociosVistos.add(idDoNegocio);
    }

    const contatoId =
      typeof bruto.contact_id === "string" && bruto.contact_id.trim() !== ""
        ? bruto.contact_id.trim()
        : null;
    if (!contatoId) continue;
    const contexto = contextos.get(contatoId);
    if (!contexto) continue;

    const proposta = dentroDaJanela(bruto.created_at, entrada.janela);
    const venda = bruto.status === "won" && dentroDaJanela(bruto.closed_at, entrada.janela);
    if (!proposta && !venda) continue;

    for (const balde of [contexto.anuncio, contexto.campanha, total]) {
      if (proposta) balde.propostas.add(contatoId);
      if (venda) balde.vendas.add(contatoId);
    }

    if (venda) {
      const valor =
        typeof bruto.value_cents === "number" && Number.isFinite(bruto.value_cents)
          ? bruto.value_cents
          : 0;
      const moedaDoNegocio = textoNormalizado(bruto.currency)?.toUpperCase() ?? null;
      // Sem moeda na venda ou na org, soma; com as duas, só a mesma moeda entra
      // no valor — moeda estrangeira continua contando como venda, nunca como
      // valor misturado à moeda da organização.
      const somaValor = moeda === null || moedaDoNegocio === null || moedaDoNegocio === moeda;
      if (somaValor) {
        contexto.anuncio.valor += valor;
        contexto.campanha.valor += valor;
        total.valor += valor;
      }
    }
  }

  const porAnuncio = [...anuncios.values()]
    .map((linha) => ({
      ad_id: linha.ad_id,
      titulo: linha.titulo,
      ...resumir(linha.balde),
    }))
    .sort(
      (a, b) => b.contatos - a.contatos || rotuloDoAnuncio(a).localeCompare(rotuloDoAnuncio(b)),
    );

  const porCampanha = [...campanhas.values()]
    .map((linha) => ({
      campanha: linha.campanha,
      ...resumir(linha.balde),
    }))
    .sort((a, b) => b.contatos - a.contatos || (a.campanha ?? "").localeCompare(b.campanha ?? ""));

  return {
    moeda,
    total: resumir(total),
    por_anuncio: porAnuncio,
    sem_anuncio: {
      ad_id: semAnuncio.ad_id,
      titulo: semAnuncio.titulo,
      ...resumir(semAnuncio.balde),
    },
    por_campanha: porCampanha,
    sem_campanha: {
      campanha: semCampanha.campanha,
      ...resumir(semCampanha.balde),
    },
  };
}
