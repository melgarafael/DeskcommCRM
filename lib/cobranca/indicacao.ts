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
 *
 * 4. O PAGAMENTO DA COMISSÃO FICA FORA DO SISTEMA (decisão da issue): aqui se
 *    calcula e se mostra o "a receber", nunca se paga.
 *
 * Sem efeito colateral em quem não usa: sem código no cadastro, nada acontece.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { PERCENTUAL_PADRAO_BPS } from "@/lib/cobranca/faixa-da-comissao";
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
  precoCents: number;
  moeda: string;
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

/** A comissão de UMA assinatura, arredondada no centavo. */
export function comissaoCents(precoCents: number, bps: number = PERCENTUAL_PADRAO_BPS): number {
  if (!Number.isFinite(precoCents) || precoCents <= 0) return 0;
  // `0` é um percentual válido (comissão de 0%); só ausência/negativo/lixo cai
  // no padrão de 20%. Antes `bps > 0` fazia o 0% da tela virar 20%.
  const pontos = Number.isFinite(bps) && bps >= 0 ? bps : PERCENTUAL_PADRAO_BPS;
  return Math.round((precoCents * pontos) / 10_000);
}

/** As linhas do relatório: toda empresa indicada aparece, só a paga rende. */
export function linhasDaComissao(
  assinaturas: readonly AssinaturaIndicada[],
  bps: number = PERCENTUAL_PADRAO_BPS,
): LinhaDaComissao[] {
  return assinaturas.map((a) => {
    const paga = a.estado === "ativa" && a.periodoPagoDesde !== null;
    return { ...a, paga, comissaoCents: paga ? comissaoCents(a.precoCents, bps) : 0 };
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
  "cobranca_assinaturas(estado, periodo_pago_desde, cobranca_planos!cobranca_assinaturas_plano_id_fkey(nome, preco_cents, moeda))";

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
      indicada: doNome(linha.id, linha.display_name, linha.created_by),
      comissao: linhasDaComissao(
        [assinaturaDaCrua(linha)].filter((a): a is AssinaturaIndicada => a !== null),
        opcoes.bps,
      )[0] ?? null,
    };
  });
}
