/**
 * PROGRAMA DE INDICAÇÃO DO REVENDEDOR (#5618) — o link por empresa-cliente e a
 * comissão por assinatura paga.
 *
 * Regras que este arquivo prende, todas medidas em `indicacao.test.ts`:
 *
 * 1. O CÓDIGO É DERIVADO do UUID da empresa-cliente: `IND` + os 10 primeiros
 *    hex. Não há tabela de links, não há coluna nova e nada pode ser forjado —
 *    quem tem o link de uma empresa tem o identificador dela, e o servidor acha
 *    a empresa por uma faixa de UUID (o id é PK, então é uma leitura de índice).
 *    É o caminho que a própria issue sugere ("link por empresa-cliente") sem
 *    abrir uma tabela paralela de afiliados.
 *
 * 2. A ATRIBUIÇÃO mora em `organizations.settings.indicacao`, o mesmo jsonb que
 *    o provisionamento já usa para marcar o plano do cadastro. Gravada UMA vez,
 *    no nascimento da empresa nova (`lib/auth/provision.ts`): o primeiro toque
 *    manda, e um segundo link não reescreve quem chegou antes — senão bastaria
 *    reenviar o cadastro para roubar a indicação de outro.
 *
 * 3. SÓ ASSINATURA PAGA GERA COMISSÃO: `estado = 'ativa'` E
 *    `periodo_pago_desde` preenchido (a marca de que dinheiro entrou, migration
 *    0679). Teste grátis, atraso e cancelada aparecem na lista com zero — a
 *    pessoa vê a indicação dela sem o sistema prometer o que não entrou.
 *    O valor é o DO MÊS, o grão do repasse: plano anual rende 1/12 da comissão
 *    do ano em cada mês em que está pago, senão ela seria devida doze vezes.
 *
 * 4. O PAGAMENTO DA COMISSÃO FICA FORA DO SISTEMA (decisão da #5618, item 4):
 *    aqui se calcula e se mostra o "a receber", nunca se paga. A saída 2 da
 *    #6464 acrescenta só o REGISTRO do repasse que o revendedor já fez
 *    (`indicacao_repasses`, por indicadora, mês e moeda) — o sistema continua
 *    sem mover dinheiro. Marcar o mês como pago é idempotente pela chave única
 *    parcial `(organization_id, competencia, moeda) where estornado_em is null`
 *    e alimenta o histórico e o total já repassado. Um lançamento errado recebe
 *    ESTORNO (`estornado_em`/`estornado_por`) sem apagar a linha original; o
 *    histórico guarda o nome da indicadora (`indicadora_nome`) e o
 *    `organization_id` vira `null` (`on delete set null`) se a empresa for
 *    excluída, então o repasse continua visível.
 *
 * Sem efeito colateral em quem não usa: sem código no cadastro, nada acontece.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { PERCENTUAL_PADRAO_BPS } from "@/lib/cobranca/faixa-da-comissao";
import { formatadorDeData } from "@/lib/cobranca/fuso";
import { mesesDoIntervalo } from "@/lib/cobranca/pagamento-manual";
import { ehOperante, STATUS_OPERANTE } from "@/lib/organizacao/operante";
import type { createAdminClient } from "@/lib/supabase/admin";

/** Prefixo do código. `IND` + 10 hex do UUID. */
export const PREFIXO_DO_CODIGO = "IND";

/** Comissão padrão: 20% do preço do plano, em pontos-base (2000 = 20%). Mora no módulo puro. */
export { PERCENTUAL_PADRAO_BPS };

const HEX_DO_CODIGO = 10;
const UUID_SEM_TRACO = /^[0-9a-f]{32}$/;
const CORPO_DO_CODIGO = /^[0-9A-F]{10}$/;

/** O código de indicação de uma empresa — `null` quando o id não é UUID. */
export function codigoDeIndicacao(organizationId: string): string | null {
  if (typeof organizationId !== "string") return null;
  const limpo = organizationId.trim().replace(/-/g, "").toLowerCase();
  if (!UUID_SEM_TRACO.test(limpo)) return null;
  return `${PREFIXO_DO_CODIGO}${limpo.slice(0, HEX_DO_CODIGO).toUpperCase()}`;
}

/** O código que veio da URL, na forma canônica — ou `null` se não é código. */
export function normalizarCodigoDeIndicacao(bruto: unknown): string | null {
  if (typeof bruto !== "string") return null;
  const limpo = bruto.replace(/\s+/g, "").toUpperCase();
  const corpo = limpo.startsWith(PREFIXO_DO_CODIGO) ? limpo.slice(PREFIXO_DO_CODIGO.length) : limpo;
  if (!CORPO_DO_CODIGO.test(corpo)) return null;
  return `${PREFIXO_DO_CODIGO}${corpo}`;
}

/**
 * A faixa de UUID que o código cobre: `(de, ate)` fechado nos dois lados. É o
 * que transforma "o código é derivado" em "dá para achar a empresa" sem guardar
 * o código em lugar nenhum — `id` é PK, então isto é leitura de índice.
 */
export function intervaloDoCodigo(codigo: string): { de: string; ate: string } | null {
  const normalizado = normalizarCodigoDeIndicacao(codigo);
  if (!normalizado) return null;
  const hex = normalizado.slice(PREFIXO_DO_CODIGO.length).toLowerCase();
  const grupo1 = hex.slice(0, 8);
  const grupo2 = hex.slice(8, HEX_DO_CODIGO);
  return {
    de: `${grupo1}-${grupo2}00-0000-0000-000000000000`,
    ate: `${grupo1}-${grupo2}ff-ffff-ffff-ffffffffffff`,
  };
}

/** O endereço de cadastro que a empresa-cliente repassa para outras empresas. */
export function linkDeIndicacao(base: string, organizationId: string): string | null {
  const codigo = codigoDeIndicacao(organizationId);
  if (!codigo) return null;
  const limpa = (base ?? "").trim().replace(/\/+$/, "");
  if (!limpa || !URL.canParse(limpa)) return null;
  return `${limpa}/signup?indica=${codigo}`;
}

export interface IndicacaoGravada {
  codigo: string;
  indicadorOrganizationId: string;
  em: string;
}

/** O marcador de `organizations.settings` — ou `null` quando não há indicação. */
export function lerIndicacao(settings: unknown): IndicacaoGravada | null {
  if (!settings || typeof settings !== "object") return null;
  const bruto = (settings as Record<string, unknown>).indicacao;
  if (!bruto || typeof bruto !== "object") return null;
  const { codigo, indicador_organization_id, em } = bruto as Record<string, unknown>;
  if (typeof codigo !== "string" || typeof indicador_organization_id !== "string" || typeof em !== "string") {
    return null;
  }
  return { codigo, indicadorOrganizationId: indicador_organization_id, em };
}

export type MotivoDaRecusa =
  | "codigo_invalido"
  | "indicador_inexistente"
  | "auto_indicacao"
  | "empresa_inexistente"
  | "falha_de_leitura"
  | "falha_de_escrita";

export interface Indicador {
  id: string;
  nome: string;
}

export type ResultadoDaAtribuicao =
  | { ok: true; indicador: Indicador; mantida: boolean }
  | { ok: false; motivo: MotivoDaRecusa };

/**
 * Liga a empresa nova a quem indicou. Roda no provisionamento, depois do insert
 * da empresa (o id tem de existir para o "não indique a si mesma" valer).
 *
 * `mantida: true` = já havia indicação e ela foi preservada; o cadastro novo
 * não rouba a atribuição de quem chegou primeiro.
 */
export async function atribuirIndicacao(
  admin: ReturnType<typeof createAdminClient>,
  pedido: { codigo: unknown; organizacaoId: string; agora?: Date },
): Promise<ResultadoDaAtribuicao> {
  const codigo = normalizarCodigoDeIndicacao(pedido.codigo);
  const faixa = codigo ? intervaloDoCodigo(codigo) : null;
  if (!codigo || !faixa) return { ok: false, motivo: "codigo_invalido" };

  // O filtro de status usa a régua (`STATUS_OPERANTE`) em vez do literal: a
  // "organização operante" tem uma definição só, `lib/organizacao/operante.ts`.
  const { data: candidatos, error: erroIndicador } = await admin
    .from("organizations")
    .select("id, display_name, status")
    .gte("id", faixa.de)
    .lte("id", faixa.ate)
    .eq("status", STATUS_OPERANTE)
    .limit(1);
  if (erroIndicador) return { ok: false, motivo: "falha_de_leitura" };

  const achado = (candidatos ?? [])[0] as { id: string; display_name: string; status: string } | undefined;
  // A faixa de UUID pode cair num id que não existe, e o `status` é conferido
  // pela régua: a faixa sozinha não sabe se a empresa que indica está de pé.
  if (!achado?.id || !ehOperante(achado.status)) return { ok: false, motivo: "indicador_inexistente" };
  if (achado.id === pedido.organizacaoId) return { ok: false, motivo: "auto_indicacao" };

  // `organizations.display_name` é NOT NULL (baseline.sql:1762): não há cadeia
  // de reserva a montar aqui — o nome da org que indica é a coluna.
  const indicador: Indicador = { id: achado.id, nome: achado.display_name };

  const { data: alvo, error: erroAlvo } = await admin
    .from("organizations")
    .select("id, settings")
    .eq("id", pedido.organizacaoId)
    .maybeSingle();
  if (erroAlvo) return { ok: false, motivo: "falha_de_leitura" };
  if (!alvo) return { ok: false, motivo: "empresa_inexistente" };

  const alvoTipado = alvo as { settings?: Record<string, unknown> | null };
  if (lerIndicacao(alvoTipado.settings)) return { ok: true, indicador, mantida: true };

  const em = (pedido.agora ?? new Date()).toISOString();
  const settings = {
    ...(alvoTipado.settings ?? {}),
    indicacao: { codigo, indicador_organization_id: achado.id, em },
  };
  const { error: erroEscrita } = await admin.from("organizations").update({ settings }).eq("id", pedido.organizacaoId);
  if (erroEscrita) return { ok: false, motivo: "falha_de_escrita" };

  return { ok: true, indicador, mantida: false };
}

export interface AssinaturaIndicada {
  organizacaoId: string;
  organizacaoNome: string;
  estado: string;
  /** Quando entrou dinheiro pela última vez (migration 0679). `null` = nunca. */
  periodoPagoDesde: string | null;
  plano: string | null;
  /** O preço cheio do plano: o do ano inteiro, no plano anual. */
  precoCents: number;
  moeda: string;
  /** `cobranca_planos.intervalo` (`mes` | `ano`). Ausente = mensal. */
  intervalo?: string | null;
}

export interface LinhaDaComissao extends AssinaturaIndicada {
  /** `true` só com assinatura ativa E período pago: é o que gera comissão. */
  paga: boolean;
  comissaoCents: number;
}

export interface ResumoDaComissao {
  moeda: string;
  assinaturasPagas: number;
  baseCents: number;
  comissaoCents: number;
}

/**
 * A comissão de UM MÊS de uma assinatura, arredondada no centavo uma vez só.
 * `meses` é quantos meses o preço cobre (12 no plano anual): doze parcelas
 * diferem da comissão do ano em no máximo 6 centavos.
 */
export function comissaoCents(precoCents: number, bps: number = PERCENTUAL_PADRAO_BPS, meses = 1): number {
  if (!Number.isFinite(precoCents) || precoCents <= 0) return 0;
  // `0` é um percentual válido (comissão de 0%); só ausência/negativo/lixo cai
  // no padrão de 20%. Antes `bps > 0` fazia o 0% da tela virar 20%.
  const pontos = Number.isFinite(bps) && bps >= 0 ? bps : PERCENTUAL_PADRAO_BPS;
  return Math.round((precoCents * pontos) / (10_000 * meses));
}

/** As linhas do relatório: toda empresa indicada aparece, só a paga rende. */
export function linhasDaComissao(
  assinaturas: readonly AssinaturaIndicada[],
  bps: number = PERCENTUAL_PADRAO_BPS,
): LinhaDaComissao[] {
  return assinaturas.map((a) => {
    const paga = a.estado === "ativa" && a.periodoPagoDesde !== null;
    // Intervalo que o sistema não conhece não rende: melhor zero à vista que valor inventado.
    const meses = mesesDoIntervalo(a.intervalo ?? "mes");
    return { ...a, paga, comissaoCents: paga && meses !== null ? comissaoCents(a.precoCents, bps, meses) : 0 };
  });
}

/** O total a receber, POR MOEDA: dólar não se soma com real. */
export function resumoDaComissao(linhas: readonly LinhaDaComissao[]): ResumoDaComissao[] {
  const porMoeda = new Map<string, ResumoDaComissao>();
  for (const linha of linhas) {
    if (!linha.paga) continue;
    const atual = porMoeda.get(linha.moeda) ?? {
      moeda: linha.moeda,
      assinaturasPagas: 0,
      baseCents: 0,
      comissaoCents: 0,
    };
    atual.assinaturasPagas += 1;
    atual.baseCents += linha.precoCents;
    atual.comissaoCents += linha.comissaoCents;
    porMoeda.set(linha.moeda, atual);
  }
  return [...porMoeda.values()].sort((a, b) => a.moeda.localeCompare(b.moeda));
}

export interface DonoDaOrganizacao {
  id: string | null;
  email: string | null;
}

export interface EmpresaIndicada {
  id: string;
  nome: string;
}

/** Só na aba de quem revende: o dono é de OUTRA empresa (decisão 481-B). */
export interface IndicadaDoRelatorio extends EmpresaIndicada {
  dono: DonoDaOrganizacao;
}

export interface RelatorioDoIndicador {
  /** O código de quem indica — o mesmo do link que ele repassa. */
  codigo: string | null;
  /** As empresas que nasceram pelo link — sem o dono: isso é de quem revende. */
  indicadas: EmpresaIndicada[];
  linhas: LinhaDaComissao[];
  resumo: ResumoDaComissao[];
}

interface PlanoCru {
  nome?: string | null;
  preco_cents?: number | null;
  moeda?: string | null;
  intervalo?: string | null;
}

interface AssinaturaCrua {
  estado?: string;
  periodo_pago_desde?: string | null;
  cobranca_planos?: PlanoCru | PlanoCru[] | null;
}

interface LinhaCrua {
  id?: string;
  display_name?: string | null;
  created_by?: string | null;
  cobranca_assinaturas?: AssinaturaCrua | AssinaturaCrua[] | null;
}

/**
 * `cobranca_assinaturas` tem TRÊS FKs para `cobranca_planos` (`plano_id`,
 * `plano_agendado_id`, `plano_troca_pendente_id`). Sem dizer qual, o PostgREST
 * responde 300 PGRST201 e os dois relatórios viram `null` sempre. A comissão é
 * sobre o plano VIGENTE, então o embed vai pela FK de `plano_id`. A chave na
 * resposta continua `cobranca_planos`.
 */
const COLUNAS_DA_ASSINATURA =
  "cobranca_assinaturas(estado, periodo_pago_desde, cobranca_planos!cobranca_assinaturas_plano_id_fkey(nome, preco_cents, moeda, intervalo))";

/**
 * A assinatura da empresa indicada. `organization_id` é a PK de
 * `cobranca_assinaturas`, então o PostgREST devolve o embed 1-para-1 como
 * OBJETO (ou `null`), não lista — iterar o objeto direto lança.
 */
function assinaturaDaCrua(crua: LinhaCrua): AssinaturaIndicada | null {
  const bruto = crua.cobranca_assinaturas;
  const assinatura = Array.isArray(bruto) ? bruto[0] : bruto;
  if (!crua.id || !assinatura) return null;
  const plano = Array.isArray(assinatura.cobranca_planos)
    ? assinatura.cobranca_planos[0] ?? null
    : assinatura.cobranca_planos ?? null;
  return {
    organizacaoId: crua.id,
    organizacaoNome: nomeDaOrganizacao(crua),
    estado: assinatura.estado ?? "isenta",
    periodoPagoDesde: assinatura.periodo_pago_desde ?? null,
    plano: plano?.nome ?? null,
    precoCents: plano?.preco_cents ?? 0,
    moeda: plano?.moeda ?? "BRL",
    intervalo: plano?.intervalo,
  };
}

/**
 * O e-mail do dono de uma organização (`created_by`, o mesmo vínculo que o
 * painel admin chama de "Dono"). O e-mail mora no GoTrue, não na tabela:
 * leitura que falha vira `null` e a tela mostra "—" em vez de inventar nome.
 */
async function emailDoDono(admin: SupabaseClient, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const auth = admin.auth as typeof admin.auth | undefined;
  const adminAuth = auth?.admin;
  if (!adminAuth || typeof adminAuth.getUserById !== "function") return null;
  try {
    const { data } = await adminAuth.getUserById(userId);
    return data?.user?.email ?? null;
  } catch {
    return null;
  }
}

/** Nome de exibição da organização; quando não há, cai no id (nunca vazio). */
function nomeDaOrganizacao(crua: LinhaCrua): string {
  const nome = crua.display_name?.trim();
  if (nome) return nome;
  return crua.id ?? "";
}

// ponytail: um getUserById por dono, sem teto de concorrência; roda em toda aba
// de /admin/cobranca. Lote no GoTrue (listUsers) quando as indicações passarem de centenas.
async function donosPorId(admin: SupabaseClient, ids: Array<string | null | undefined>): Promise<Map<string, string | null>> {
  const unicos = [...new Set(ids.filter((id): id is string => typeof id === "string" && id !== ""))];
  const pares = await Promise.all(unicos.map(async (id) => [id, await emailDoDono(admin, id)] as const));
  return new Map(pares);
}

/**
 * O teto de linhas por resposta do PostgREST (`max_rows` em `supabase/config.toml`).
 * Uma página maior que isso volta CORTADA em silêncio — por isso o fim só é
 * provado pela página VAZIA, nunca por uma página curta (#6458, molde de
 * `lib/campanhas/consulta-de-audiencia.ts`).
 */
const PAGINA_DO_POSTGREST = 1000;

/** Cursor de keyset: a última linha LIDA da página anterior. */
interface CursorDeLeitura {
  created_at: string;
  id: string;
}

/**
 * O filtro `.or()` do PostgREST para "depois deste cursor", na ordem
 * (`created_at`, `id`) — o mesmo desenho de `lib/campanhas/consulta-de-audiencia.ts`
 * e de `lib/agenda/protecao-followup.ts`.
 */
function filtroDepoisDoCursor(cursor: CursorDeLeitura): string {
  return `created_at.gt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.gt.${cursor.id})`;
}

/**
 * Comparação ORDINAL, não `localeCompare`: o cursor tem de casar com a ordem de
 * bytes do `ORDER BY` do Postgres — com timestamp em UTC no formato do PostgREST
 * e uuid em hex minúsculo, a ordem de bytes é a do banco.
 */
function ordinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** O cursor AVANÇOU? Página que repete linhas põe a leitura em laço. */
function avancou(anterior: CursorDeLeitura, novo: CursorDeLeitura): boolean {
  return (ordinal(novo.created_at, anterior.created_at) || ordinal(novo.id, anterior.id)) > 0;
}

/**
 * A linha de `organizations` com as duas colunas do cursor — `id` é PK e
 * `created_at` é NOT NULL no `baseline.sql`, então as duas vêm sempre.
 */
type LinhaDaOrganizacao = {
  id: string;
  created_at: string;
  display_name?: string | null;
  created_by?: string | null;
  settings?: unknown;
  cobranca_assinaturas?: AssinaturaCrua | AssinaturaCrua[] | null;
};

/**
 * Lê `organizations` por keyset em (`created_at`, `id`) até a página VAZIA
 * (#6458): os dois relatórios deste módulo não têm outro corte por onde
 * fatiar, e o teto `limit(N)` antigo cortava em silêncio quando a empresa tinha
 * mais linhas que ele — e o `max_rows` do kit Supabase (1000) corta QUALQUER
 * resposta, vencendo o `.limit` do client. A ordem de apresentação
 * (`display_name`) é recomposta em memória por quem chama. Falha fechada:
 * erro de leitura OU página que repete linhas devolve `null` — o mesmo
 * contrato de leitura que falhou, e melhor que servir lista pela metade.
 */
async function lerOrganizacoesEmPaginas(
  admin: SupabaseClient,
  colunas: string,
  indicador: string | null,
): Promise<LinhaDaOrganizacao[] | null> {
  const linhas: LinhaDaOrganizacao[] = [];
  let cursor: CursorDeLeitura | null = null;
  for (;;) {
    let consulta = admin.from("organizations").select(colunas);
    consulta =
      indicador !== null
        ? consulta.eq("settings->indicacao->>indicador_organization_id", indicador)
        : consulta.not("settings->indicacao->>indicador_organization_id", "is", null);
    if (cursor) consulta = consulta.or(filtroDepoisDoCursor(cursor));
    const { data, error } = await consulta
      .order("created_at")
      .order("id")
      .limit(PAGINA_DO_POSTGREST);
    if (error) return null;
    const pagina = (data ?? []) as unknown as LinhaDaOrganizacao[];
    if (pagina.length === 0) return linhas;
    const ultima = pagina[pagina.length - 1]!;
    const novo = { created_at: ultima.created_at, id: ultima.id };
    if (cursor && !avancou(cursor, novo)) return null;
    cursor = novo;
    linhas.push(...pagina);
  }
}

/**
 * A ordem de apresentação que o `.order("display_name")` do banco dava —
 * recomposta em memória depois da leitura por keyset.
 */
function ordemPorNome(a: LinhaDaOrganizacao, b: LinhaDaOrganizacao): number {
  return (a.display_name ?? "").localeCompare(b.display_name ?? "") || ordinal(a.id, b.id);
}

/**
 * O "a receber" de quem indica: as empresas que nasceram pelo link dele, com a
 * assinatura e o plano de cada uma. Leitura que falha devolve `null` — a tela
 * não mostra comissão inventada.
 */
export async function relatorioDoIndicador(
  admin: SupabaseClient,
  organizacaoId: string,
  opcoes: { bps?: number } = {},
): Promise<RelatorioDoIndicador | null> {
  const lidas = await lerOrganizacoesEmPaginas(
    admin,
    `id, display_name, created_at, ${COLUNAS_DA_ASSINATURA}`,
    organizacaoId,
  );
  if (!lidas) return null;
  lidas.sort(ordemPorNome);

  const cruas = lidas.filter((c): c is LinhaDaOrganizacao & { id: string } => Boolean(c.id));
  const assinaturas = cruas.map(assinaturaDaCrua).filter((a): a is AssinaturaIndicada => a !== null);
  const linhas = linhasDaComissao(assinaturas, opcoes.bps);
  return {
    codigo: codigoDeIndicacao(organizacaoId),
    indicadas: cruas.map((c) => ({ id: c.id, nome: nomeDaOrganizacao(c) })),
    linhas,
    resumo: resumoDaComissao(linhas),
  };
}

export interface IndicacaoDaLista {
  codigo: string;
  em: string;
  indicadora: IndicadaDoRelatorio;
  indicada: IndicadaDoRelatorio;
  /** A assinatura da indicada, paga ou não, com a comissão. `null` = sem assinatura. */
  comissao: LinhaDaComissao | null;
  /** `true` quando a empresa indicadora já foi excluída: não há a quem pagar. */
  indicadoraExcluida?: boolean;
}

/**
 * O painel de quem revende: todas as indicações gravadas no nascimento das
 * empresas, com a indicadora, a indicada, o dono de cada uma e a comissão — o
 * que quem revende confere antes de pagar. Leitura que
 * falha devolve `null` — a tela não mostra relação inventada.
 */
export async function relatorioDasIndicacoes(
  admin: SupabaseClient,
  opcoes: { bps?: number } = {},
): Promise<IndicacaoDaLista[] | null> {
  const lidas = await lerOrganizacoesEmPaginas(
    admin,
    `id, display_name, created_by, settings, created_at, ${COLUNAS_DA_ASSINATURA}`,
    null,
  );
  if (!lidas) return null;
  lidas.sort(ordemPorNome);

  const indicacoes = lidas
    .map((linha) => {
      if (!linha.id) return null;
      const marcador = lerIndicacao(linha.settings);
      if (!marcador) return null;
      return { linha, marcador };
    })
    .filter((x): x is { linha: LinhaDaOrganizacao; marcador: IndicacaoGravada } => x !== null);

  const idsIndicadoras = [...new Set(indicacoes.map((i) => i.marcador.indicadorOrganizationId))];
  const indicadoras = idsIndicadoras.length
    ? await admin
        .from("organizations")
        .select("id, display_name, created_by")
        .in("id", idsIndicadoras)
    : { data: [] as LinhaCrua[], error: null };
  if (indicadoras.error) return null;
  const porId = new Map((indicadoras.data ?? []).map((i) => [(i as LinhaCrua).id, i as LinhaCrua]));
  const donos = await donosPorId(admin, [
    ...indicacoes.map((i) => i.linha.created_by),
    ...(indicadoras.data ?? []).map((i) => (i as LinhaCrua).created_by),
  ]);

  return indicacoes.map(({ linha, marcador }) => {
    const cruaIndicadora = porId.get(marcador.indicadorOrganizationId);
    const doNome = (id: string, nome: string | null | undefined, createdBy: string | null | undefined): IndicadaDoRelatorio => ({
      id,
      nome: nome ?? id,
      dono: { id: createdBy ?? null, email: createdBy ? donos.get(createdBy) ?? null : null },
    });
    return {
      codigo: marcador.codigo,
      em: marcador.em,
      indicadora: doNome(
        marcador.indicadorOrganizationId,
        cruaIndicadora?.display_name,
        cruaIndicadora?.created_by,
      ),
      indicadoraExcluida: cruaIndicadora === undefined,
      indicada: doNome(linha.id, linha.display_name, linha.created_by),
      comissao: linhasDaComissao(
        [assinaturaDaCrua(linha)].filter((a): a is AssinaturaIndicada => a !== null),
        opcoes.bps,
      )[0] ?? null,
    };
  });
}

/** Competência mensal (`YYYY-MM`) — o grão do repasse da comissão. */
export const COMPETENCIA_REGEX = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

/** O mês civil (`YYYY-MM`) de um instante, no fuso da empresa (padrão São Paulo). */
export function competenciaDe(data: Date = new Date(), fuso: string | null = null): string {
  const partes = formatadorDeData("pt-BR", fuso, { year: "numeric", month: "2-digit" }).formatToParts(data);
  const ano = partes.find((p) => p.type === "year")?.value ?? "";
  const mes = partes.find((p) => p.type === "month")?.value ?? "";
  return `${ano}-${mes}`;
}

/** O dia civil (`YYYY-MM-DD`) de um instante, no fuso da empresa. */
export function diaNoFuso(data: Date = new Date(), fuso: string | null = null): string {
  const partes = formatadorDeData("pt-BR", fuso, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(data);
  const ano = partes.find((p) => p.type === "year")?.value ?? "";
  const mes = partes.find((p) => p.type === "month")?.value ?? "";
  const dia = partes.find((p) => p.type === "day")?.value ?? "";
  return `${ano}-${mes}-${dia}`;
}

/** Um repasse registrado: o revendedor pagou a comissão daquela indicadora naquele mês e moeda. */
export interface RepasseDaIndicacao {
  id: string;
  /** `null` depois que a empresa indicadora é excluída (`on delete set null`). */
  indicadorOrganizationId: string | null;
  /** Nome da indicadora no momento da marcação: o histórico sobrevive à exclusão. */
  indicadoraNome: string;
  /** `YYYY-MM`. */
  competencia: string;
  valorCents: number;
  moeda: string;
  /** `YYYY-MM-DD`, o dia em que o dinheiro saiu. */
  pagoEm: string;
  /** `null` se o usuário que marcou for apagado (`on delete set null`). */
  marcadoPor: string | null;
  /** `null` = lançamento vigente; preenchido = estornado (a linha original fica). */
  estornadoEm: string | null;
  /** `null` se o usuário que estornou for apagado (`on delete set null`). */
  estornadoPor: string | null;
  createdAt: string;
}

interface RepasseCru {
  id?: string | null;
  organization_id?: string | null;
  indicadora_nome?: string | null;
  competencia?: string | null;
  valor_cents?: number | string | null;
  moeda?: string | null;
  pago_em?: string | null;
  marcado_por?: string | null;
  estornado_em?: string | null;
  estornado_por?: string | null;
  created_at?: string | null;
}

const COLUNAS_DO_REPASSE =
  "id, organization_id, indicadora_nome, competencia, valor_cents, moeda, pago_em, marcado_por, estornado_em, estornado_por, created_at";

function repasseDaLinha(cru: RepasseCru): RepasseDaIndicacao | null {
  if (!cru.id || !cru.competencia || !cru.pago_em) return null;
  const valorCents = Number(cru.valor_cents);
  if (!Number.isFinite(valorCents)) return null;
  const indicadorOrganizationId = cru.organization_id ?? null;
  return {
    id: cru.id,
    indicadorOrganizationId,
    indicadoraNome: cru.indicadora_nome?.trim() || indicadorOrganizationId || "",
    competencia: cru.competencia,
    valorCents,
    moeda: cru.moeda ?? "BRL",
    pagoEm: cru.pago_em,
    marcadoPor: cru.marcado_por ?? null,
    estornadoEm: cru.estornado_em ?? null,
    estornadoPor: cru.estornado_por ?? null,
    createdAt: cru.created_at ?? "",
  };
}

/**
 * Todos os repasses registrados, em ordem de leitura estável (`created_at`, `id`)
 * por keyset até a página VAZIA — o mesmo corte do PostgREST que os relatórios
 * acima usam (#6458). Falha de leitura devolve `null`.
 */
export async function listarRepasses(admin: SupabaseClient): Promise<RepasseDaIndicacao[] | null> {
  const repasses: RepasseDaIndicacao[] = [];
  let cursor: CursorDeLeitura | null = null;
  for (;;) {
    let consulta = admin.from("indicacao_repasses").select(COLUNAS_DO_REPASSE);
    if (cursor) consulta = consulta.or(filtroDepoisDoCursor(cursor));
    const { data, error } = await consulta
      .order("created_at")
      .order("id")
      .limit(PAGINA_DO_POSTGREST);
    if (error) return null;
    const pagina = (data ?? []) as RepasseCru[];
    if (pagina.length === 0) return repasses;
    const ultima = pagina[pagina.length - 1]!;
    const novo = { created_at: ultima.created_at ?? "", id: ultima.id ?? "" };
    if (cursor && !avancou(cursor, novo)) return null;
    cursor = novo;
    for (const cru of pagina) {
      const repasse = repasseDaLinha(cru);
      if (repasse) repasses.push(repasse);
    }
  }
}

export type MotivoDaRecusaDeRepasse = "indicador_inexistente" | "falha_de_leitura" | "falha_de_escrita";

export type ResultadoDoRepasse =
  | { ok: true; repasse: RepasseDaIndicacao; jaExistia: boolean }
  | { ok: false; motivo: MotivoDaRecusaDeRepasse };

/**
 * Marca a comissão de uma indicadora num mês e moeda como paga. A chave única
 * parcial `(organization_id, competencia, moeda) where estornado_em is null`
 * decide quem chegou primeiro: se a linha vigente já existe (inclusive numa
 * corrida, pelo `23505`), devolve a gravada com `jaExistia: true` e NÃO reescreve
 * valor nem data — o passado não muda. O nome da indicadora é guardado na linha
 * (`indicadora_nome`) para o histórico sobreviver à exclusão da empresa; uma
 * marcação estornada não bloqueia um novo lançamento do mês corrigido.
 */
export async function registrarRepasse(
  admin: SupabaseClient,
  pedido: {
    indicadorOrganizationId: string;
    competencia: string;
    valorCents: number;
    moeda: string;
    pagoEm: string;
    marcadoPor: string;
  },
): Promise<ResultadoDoRepasse> {
  const { data: indicadora, error: erroDaIndicadora } = await admin
    .from("organizations")
    .select("id, display_name")
    .eq("id", pedido.indicadorOrganizationId)
    .maybeSingle();
  if (erroDaIndicadora) return { ok: false, motivo: "falha_de_leitura" };
  if (!indicadora) return { ok: false, motivo: "indicador_inexistente" };
  const nomeDaIndicadora =
    (indicadora as { display_name?: string | null }).display_name?.trim() || pedido.indicadorOrganizationId;

  const { data: criado, error } = await admin
    .from("indicacao_repasses")
    .insert({
      organization_id: pedido.indicadorOrganizationId,
      indicadora_nome: nomeDaIndicadora,
      competencia: pedido.competencia,
      valor_cents: pedido.valorCents,
      moeda: pedido.moeda,
      pago_em: pedido.pagoEm,
      marcado_por: pedido.marcadoPor,
    })
    .select(COLUNAS_DO_REPASSE)
    .single();

  if (error?.code === "23505") {
    const { data: existente, error: erroDeLeitura } = await admin
      .from("indicacao_repasses")
      .select(COLUNAS_DO_REPASSE)
      .eq("organization_id", pedido.indicadorOrganizationId)
      .eq("competencia", pedido.competencia)
      .eq("moeda", pedido.moeda)
      .is("estornado_em", null)
      .maybeSingle();
    if (erroDeLeitura) return { ok: false, motivo: "falha_de_leitura" };
    const repasse = existente ? repasseDaLinha(existente as RepasseCru) : null;
    if (!repasse) return { ok: false, motivo: "falha_de_leitura" };
    return { ok: true, repasse, jaExistia: true };
  }
  if (error || !criado) return { ok: false, motivo: "falha_de_escrita" };
  const repasse = repasseDaLinha(criado as RepasseCru);
  if (!repasse) return { ok: false, motivo: "falha_de_escrita" };
  return { ok: true, repasse, jaExistia: false };
}

export type MotivoDaRecusaDeEstorno = "repasse_inexistente" | "falha_de_leitura" | "falha_de_escrita";

export type ResultadoDoEstorno =
  | { ok: true; repasse: RepasseDaIndicacao; jaEstornado: boolean }
  | { ok: false; motivo: MotivoDaRecusaDeEstorno };

/**
 * Estorna um repasse errado SEM apagar a linha original: grava `estornado_em` e
 * `estornado_por` (auditoria). Idempotente — repetir num repasse já estornado
 * devolve a linha com `jaEstornado: true`, sem reescrever quando/quem estornou
 * e sem auditar de novo. Depois do estorno o mês e a moeda ficam livres para um
 * novo lançamento (a chave única é parcial em `estornado_em is null`).
 */
export async function estornarRepasse(
  admin: SupabaseClient,
  pedido: { id: string; estornadoPor: string; agora?: Date },
): Promise<ResultadoDoEstorno> {
  const estornadoEm = (pedido.agora ?? new Date()).toISOString();
  const { data: estornado, error } = await admin
    .from("indicacao_repasses")
    .update({ estornado_em: estornadoEm, estornado_por: pedido.estornadoPor })
    .eq("id", pedido.id)
    .is("estornado_em", null)
    .select(COLUNAS_DO_REPASSE)
    .maybeSingle();
  if (error) return { ok: false, motivo: "falha_de_escrita" };
  if (estornado) {
    const repasse = repasseDaLinha(estornado as RepasseCru);
    if (!repasse) return { ok: false, motivo: "falha_de_leitura" };
    return { ok: true, repasse, jaEstornado: false };
  }

  const { data: existente, error: erroDeLeitura } = await admin
    .from("indicacao_repasses")
    .select(COLUNAS_DO_REPASSE)
    .eq("id", pedido.id)
    .maybeSingle();
  if (erroDeLeitura) return { ok: false, motivo: "falha_de_leitura" };
  if (!existente) return { ok: false, motivo: "repasse_inexistente" };
  const repasse = repasseDaLinha(existente as RepasseCru);
  if (!repasse) return { ok: false, motivo: "falha_de_leitura" };
  return { ok: true, repasse, jaEstornado: true };
}

export interface ResumoDoRepasse {
  moeda: string;
  valorCents: number;
}

/** Um repasse conta como pago só enquanto não foi estornado. */
export function repasseVigente(repasse: RepasseDaIndicacao): boolean {
  return repasse.estornadoEm === null;
}

/** Total já repassado, POR MOEDA: dólar não se soma com real. Estornos não contam. */
export function totalPagoPorMoeda(repasses: readonly RepasseDaIndicacao[]): ResumoDoRepasse[] {
  const porMoeda = new Map<string, number>();
  for (const repasse of repasses) {
    if (!repasseVigente(repasse)) continue;
    porMoeda.set(repasse.moeda, (porMoeda.get(repasse.moeda) ?? 0) + repasse.valorCents);
  }
  return [...porMoeda.entries()]
    .map(([moeda, valorCents]) => ({ moeda, valorCents }))
    .sort((a, b) => a.moeda.localeCompare(b.moeda));
}

export interface RepassesDaIndicadora {
  indicadora: IndicadaDoRelatorio;
  linhas: IndicacaoDaLista[];
  /** A comissão que o retrato de agora diz a pagar neste mês, por moeda. */
  aPagar: ResumoDaComissao[];
  /** Os repasses já registrados (inclusive estornados), do mês mais recente para o mais antigo. */
  repasses: RepasseDaIndicacao[];
  totalPago: ResumoDoRepasse[];
  /** `false` quando a empresa indicadora já foi excluída: o grupo vive só pelo histórico. */
  indicadoraCadastrada: boolean;
}

/**
 * Agrupa a lista da aba Indicações por indicadora, com o "a pagar neste mês"
 * (retrato das assinaturas pagas de agora) e o histórico do que já foi
 * repassado. A conta é PURA: quem lê o banco é a página.
 *
 * O histórico não depende da empresa existir: repasse de uma indicadora que
 * saiu da lista de indicações (empresa excluída, `organization_id` null) ganha
 * um grupo próprio com o nome guardado na linha (`indicadora_nome`), sem
 * "a pagar" e sem formulário. A indicação que ela deixou continua na tabela,
 * mas não abre grupo: não há mais a quem pagar.
 */
export function agruparPorIndicadora(
  indicacoes: readonly IndicacaoDaLista[],
  repasses: readonly RepasseDaIndicacao[],
): RepassesDaIndicadora[] {
  const grupos = new Map<string, IndicacaoDaLista[]>();
  for (const linha of indicacoes) {
    if (linha.indicadoraExcluida) continue;
    const atuais = grupos.get(linha.indicadora.id) ?? [];
    atuais.push(linha);
    grupos.set(linha.indicadora.id, atuais);
  }
  const resultado: RepassesDaIndicadora[] = [...grupos.entries()].map(([id, linhas]) => {
    const comissoes = linhas
      .map((linha) => linha.comissao)
      .filter((comissao): comissao is LinhaDaComissao => comissao !== null);
    const doIndicador = repasses
      .filter((repasse) => repasse.indicadorOrganizationId === id)
      .sort((a, b) => b.competencia.localeCompare(a.competencia) || b.createdAt.localeCompare(a.createdAt));
    return {
      indicadora: linhas[0]!.indicadora,
      linhas,
      aPagar: resumoDaComissao(comissoes),
      repasses: doIndicador,
      totalPago: totalPagoPorMoeda(doIndicador),
      indicadoraCadastrada: true,
    };
  });

  const comIndicacoes = new Set(grupos.keys());
  const orfaos = new Map<string, RepasseDaIndicacao[]>();
  for (const repasse of repasses) {
    if (repasse.indicadorOrganizationId !== null && comIndicacoes.has(repasse.indicadorOrganizationId)) continue;
    const chave = repasse.indicadorOrganizationId ?? `excluida:${repasse.indicadoraNome}`;
    const atuais = orfaos.get(chave) ?? [];
    atuais.push(repasse);
    orfaos.set(chave, atuais);
  }
  for (const doIndicador of orfaos.values()) {
    const ordenados = [...doIndicador].sort(
      (a, b) => b.competencia.localeCompare(a.competencia) || b.createdAt.localeCompare(a.createdAt),
    );
    resultado.push({
      indicadora: {
        id: doIndicador[0]!.indicadorOrganizationId ?? "",
        nome: doIndicador[0]!.indicadoraNome,
        dono: { id: null, email: null },
      },
      linhas: [],
      aPagar: [],
      repasses: ordenados,
      totalPago: totalPagoPorMoeda(ordenados),
      // Sem linha de indicação não quer dizer excluída: a lista pode ter falhado, ou as indicadas
      // é que saíram. Quem diz que a indicadora saiu é o id nulo (on delete set null).
      indicadoraCadastrada: doIndicador[0]!.indicadorOrganizationId !== null,
    });
  }
  return resultado;
}
