/**
 * Dublê de banco das rotas de FUNIL e de ETAPA (`app/api/v1/pipelines/**`).
 *
 * Ele APLICA os filtros `eq`/`neq`, a projeção do `select()`, o `order()` e o
 * `count`/`head` de verdade. Um stub de linha fixa deixaria "etapa de outra
 * organização → 404" passar mesmo com o `eq("organization_id", …)` apagado da
 * rota: mediria o dublê, não o handler.
 *
 * Ele também registra CADA escrita (update e insert) com seus filtros e com
 * marcas de início/fim, porque três garantias desta task são sobre a emissão em
 * si: "nenhuma escrita quando é 404", "desmarcar antes de marcar" e "mover os
 * negócios antes de arquivar a etapa".
 */
import { expect, vi } from "vitest";

import { createClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import type { EspecieDeAutor } from "@/lib/operacao/autoria";

export const ORG_ID = "22222222-2222-4222-8222-222222222222";
export const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
export const USER_ID = "11111111-1111-4111-8111-111111111111";
export const PIPE = "44444444-4444-4444-8444-444444444444";

export interface StageRow {
  id: string;
  name: string;
  slug: string;
  position: number;
  is_won: boolean;
  is_lost: boolean;
  is_archived: boolean;
  agent_stage_hint: string | null;
  pipeline_id: string;
  organization_id: string;
  /**
   * Janela de "esfriando" em horas (issue #1532). `null` = etapa anterior à
   * configuração, o estado que o radar trata como padrão de 24 h.
   */
  expected_duration_hours: number | null;
  /**
   * Chance de fechamento calibrada pela tela de Funis (#2999) e o aviso de
   * equipe da etapa. Opcionais no dublê porque a etapa anterior a essas colunas
   * (migration 0426/0440) é `null`/desligada — e é o estado que o caso de
   * "campo vazio depois de salvar" precisa distinguir de "coluna não lida".
   */
  win_probability?: number | null;
  avisar_na_central?: boolean;
  agent_id?: string | null;
  /**
   * O CRITÉRIO da etapa (#4836), a coluna que o agente lê por
   * `crm_list_stages`. Declarada aqui porque os testes do caminho
   * (PATCH → banco → leitura do agente) conferem a LINHA, e um campo fora do
   * tipo obrigaria um `as` que esconderia justamente o valor medido.
   */
  description?: string | null;
}

/**
 * Grafo publicável de follow-up (#3603) — o mínimo que passa no `flowGraphSchema`.
 * `gatilho: false` tira o nó de gatilho (o motor não arma); `pedeIA: true` põe uma
 * mensagem de IA (o motor só arma se algum agente publicado com follow-up ligado
 * tiver o fluxo).
 */
export function grafoDeFluxo({ gatilho = true, pedeIA = false }: { gatilho?: boolean; pedeIA?: boolean } = {}) {
  const pos = { x: 0, y: 0 };
  const nodes: Array<Record<string, unknown>> = [];
  if (gatilho) nodes.push({ id: "inicio", type: "trigger", label: "Início", position: pos, config: {} });
  nodes.push(
    pedeIA
      ? { id: "toque", type: "action", label: "Toque", position: pos, config: { mode: "ai_message", prompt_hint: "Retome a proposta" } }
      : { id: "toque", type: "action", label: "Toque", position: pos, config: { mode: "text", body: "Oi!" } },
  );
  nodes.push({ id: "fim", type: "end", label: "Fim", position: pos, config: { outcome: "converted" } });
  return { nodes, edges: [] };
}

export function etapa(over: Partial<StageRow> & { id: string; name: string }): StageRow {
  return {
    slug: over.id,
    position: 1,
    is_won: false,
    is_lost: false,
    is_archived: false,
    agent_stage_hint: null,
    pipeline_id: PIPE,
    organization_id: ORG_ID,
    expected_duration_hours: null,
    ...over,
  };
}

export interface LeadRow {
  id: string;
  stage_id: string;
  pipeline_id: string;
  organization_id: string;
  contact_id: string | null;
  /**
   * #6473 — campo calculado `contato_pessoal(crm_leads)` (migration 9765). O
   * dublê não exige que o fixture declare: `valorDaColuna` deriva `false` salvo
   * marcação explícita `true` (coalesce do banco para negócio sem contato ou
   * contato normal). Caso de negócio pessoal passa `contato_pessoal: true`.
   */
  contato_pessoal?: boolean;
  /**
   * #2032 — a rota `win-rates` lê estes DOIS para medir a etapa ATUAL:
   * `stage_changed_at` é o carimbo da 0071 e `created_at` é a reserva dele.
   * Opcional aqui porque a maioria dos testes não mede tempo de etapa.
   */
  stage_changed_at?: string | null;
  created_at?: string;
  /**
   * #2995 — as três colunas do RECORTE DE ENCERRADOS ANTIGOS do quadro, que a
   * rota do board lê de uma vez com o `select("*")`: `status` e `closed_at`
   * decidem o recorte e `position_in_stage` é a ordem da leitura. Opcionais
   * porque a maioria dos testes não fala de negócio encerrado — e declaradas
   * aqui, e não num `as` no arquivo de teste, para o caso que monta um ganho
   * velho continuar medindo o handler em vez do dublê.
   */
  status?: "open" | "won" | "lost" | "archived";
  closed_at?: string | null;
  position_in_stage?: number;
  /**
   * #2995 — as duas colunas de ATIVIDADE, que o recorte NÃO pode usar: o corte é
   * por data de encerramento. O caso do ganho de dois dias com atividade de
   * meses atrás só mede o corte certo se as duas existirem para serem
   * ignoradas — por isso moram aqui, e não num `as` no teste.
   */
  last_activity_at?: string | null;
  updated_at?: string | null;
  /**
   * As colunas que o PREENCHIMENTO de modelo de mensagem lê (#3605):
   * `custom_fields` é de onde sai o valor de `{{campo}}`, e `pipeline_id` é o
   * que diz QUAL lista traduz o código gravado em rótulo. `title`/valor/moeda
   * entram junto porque é o mesmo `select` do negócio. Opcionais: a maioria dos
   * testes do quadro não fala de mensagem.
   */
  title?: string;
  value_cents?: number;
  currency?: string;
  custom_fields?: Record<string, unknown> | null;
  /**
   * Fatia 1 do #3945 — as colunas do DONO e da recorrência, que o card desenha e
   * a rota do quadro entrega no `select("*")`. Declaradas aqui (e não num `as`
   * no teste) para o caso do payload medir o handler: sem elas, o dublê apagaria
   * justamente os campos cuja entrega o teste prova.
   */
  owner_kind?: "user" | "ai" | null;
  owner_user_id?: string | null;
  owner_agent_id?: string | null;
  recurring_value_cents?: number | null;
  recurring_period?: string | null;
  tags?: string[];
  /**
   * #4191 — a classificação comercial, que o contrato do quadro passou a
   * entregar para a ficha desenhar o bloco sem uma segunda consulta. Opcionais:
   * a maioria dos casos do quadro não fala de negócio classificado.
   */
  nao_comercial_em?: string | null;
  nao_comercial_motivo?: string | null;
  nao_comercial_por?: string | null;
}

export function negocio(id: string, stageId: string, over: Partial<LeadRow> = {}): LeadRow {
  return {
    id,
    stage_id: stageId,
    pipeline_id: PIPE,
    organization_id: ORG_ID,
    contact_id: null,
    ...over,
  };
}

export interface PipelineRow {
  id: string;
  name: string;
  /** settings do funil — é dele que `settingsDoFunil` lê (issue #1536). */
  settings?: Record<string, unknown> | null;
  slug: string;
  description: string | null;
  position: number;
  is_default: boolean;
  /**
   * Marca de funil de clientes (migration 0262). Opcional: sem ela a linha é
   * "não marcado", que é o estado de fábrica — e é o que a #2559 usa para provar
   * que ARQUIVAR o funil marcado é recusado.
   */
  is_client_pipeline?: boolean;
  is_archived: boolean;
  organization_id: string;
}

export function funilRow(over: Partial<PipelineRow> & { id: string; name: string }): PipelineRow {
  return {
    slug: over.id,
    description: null,
    position: 1000,
    is_default: false,
    is_archived: false,
    organization_id: ORG_ID,
    ...over,
  };
}

export interface Escrita {
  tipo: "update" | "insert" | "delete";
  table: string;
  /** O corpo como a rota o mandou: linha no update/insert simples, ARRAY no insert multi-linha. */
  patch: Record<string, unknown> | Record<string, unknown>[];
  filtros: Array<[string, unknown]>;
  /** Cabeçalhos da requisição (`setHeader`) — o gatilho do banco os lê em `request.headers`. */
  cabecalhos?: Record<string, string>;
}

export interface DbOpts {
  /** Org dona do pipeline — troque para simular funil de outro tenant. */
  pipelineOrg?: string;
  stages?: StageRow[];
  leads?: LeadRow[];
  /** Os funis da org. Sem isto, uma linha só (`PIPE`), que é o que as rotas de etapa precisam. */
  pipelines?: PipelineRow[];
  /** Fontes de webhook — o `default_pipeline_id` delas é FK CASCADE para o funil. */
  webhookSources?: Array<Record<string, unknown>>;
  /** Automações — `actions` é jsonb cru, sem FK para o funil. */
  automationRules?: Array<Record<string, unknown>>;
  /**
   * Contatos — `createLeadHandler`/`updateLeadHandler` recusam com 404 o
   * `contact_id` que não for da organização, então quem cria lead com contato
   * precisa declarar que ele existe e de quem é.
   */
  contacts?: Array<Record<string, unknown>>;
  /**
   * Conversas — a última mensagem do card sai delas (fatia 1 do #3945): a rota
   * do quadro lê `last_message_preview`/`last_message_at` por contato. Sem esta
   * fonte, o caso do card mediria um quadro em que ninguém nunca escreveu.
   */
  conversations?: Array<Record<string, unknown>>;
  /** Empresas (B2B) — o nome que o card mostra sob o título quando o módulo Empresas e pessoas está ligado. */
  companies?: Array<Record<string, unknown>>;
  /** Vínculos pessoa ↔ empresa (`company_people`) — a empresa do contato que tem `person_id`. */
  companyPeople?: Array<Record<string, unknown>>;
  /** Erro do banco na n-ésima escrita (1-based), como o PostgREST devolveria. */
  writeError?: (n: number, table: string) => { code: string; message: string } | null;
  /** Erro do banco numa LEITURA, decidido pela tabela e pelos filtros `eq` dela. */
  readError?: (table: string, filtros: Array<[string, unknown]>) => { code: string; message: string } | null;
  /**
   * Resposta de uma RPC por nome — o que o PostgREST devolveria de `data`/`error`.
   *
   * Sem entrada, a RPC responde `{data: null, error: null}`, que é o caso de uma
   * função que não devolve linha. Quem precisa do RETORNO de uma RPC (o
   * `fn_conversation_assign` do menu de atendimento devolve a conversa atribuída,
   * #4594) declara aqui em vez de injetar um segundo dublê de banco.
   */
  rpcResult?: (nome: string, args: unknown) => { data: unknown; error: { message: string } | null } | null;
  /**
   * Fluxos de follow-up da org (issue #3603) — é deles que sai a lista read-only
   * de «quais fluxos disparam ao entrar nesta etapa». O `trigger_config` vai
   * cru, como no banco: quem decide se ele arma alguma coisa é o código da rota,
   * não o dublê.
   */
  pointers?: Array<Record<string, unknown>>;
  /** `followup_flow_versions` — o grafo da versão ativa decide se há nó de gatilho e se o fluxo pede IA. */
  flowVersions?: Array<Record<string, unknown>>;
  /** `ai_agent_versions` — o `followup` da versão publicada diz quais fluxos o agente arma. */
  agentVersions?: Array<Record<string, unknown>>;
  /**
   * O `max_rows` do PostgREST (1000 em `supabase/config.toml`): corta TODA
   * leitura nesse tamanho, sem erro, por maior que seja o `.limit`/`.range`.
   * Ausente = sem corte, que é o que os testes que não falam de volume querem.
   */
  maxRows?: number;
  /**
   * A sessão do cookie (#2995). Ausente = a sessão de sempre (`USER_ID`);
   * `null` = sem sessão, que é o 401 do quadro.
   */
  user?: { id: string } | null;
  /**
   * As manifestações da ouvidoria (#3611) e o `settings` jsonb de cada
   * organização. Tabelas de fora do funil entram por aqui para os testes do
   * módulo medirem o próprio código sem um segundo dublê — dois dublês da mesma
   * tabela divergem no primeiro ajuste.
   */
  manifestacoes?: Linha[];
  organizationSettings?: Record<string, unknown> | null;
  /**
   * As CONVERSAS (#3611, fatia 2): `channel` decide se o canal é o do fluxo e
   * `metadata` é onde o rascunho da manifestação mora. Sem elas, o dublê devolve
   * conversa inexistente — que é o caso de "a ingestão não sabe de quem é a
   * mensagem", e não o caso comum.
   */
  conversas?: Linha[];
  /**
   * `crm_tasks` — o selo de tarefas do card do quadro (#4321). É a tabela que
   * cresce COM O FILHO (uma dúzia de tarefas por negócio), então é ela que
   * mede se a leitura por lote prova o próprio fim em vez de aceitar o corte
   * de `max_rows`.
   */
  tasks?: Linha[];
  /**
   * `crm_lead_attachments` — o anexo dos campos `file` do funil (#2829), lido
   * pelo mesmo caminho das tarefas e pelo mesmo motivo.
   */
  attachments?: Linha[];
}

type Linha = Record<string, unknown>;

export interface Registro {
  /**
   * O MESMO dublê que `createClient` devolve, exposto para injeção direta.
   *
   * As operações de `lib/operacao/` e `lib/leads/stage-operations.ts` recebem o
   * cliente por parâmetro (é o que permite a rota usar o client do usuário e a
   * tool usar o service-role). Sem esta saída, testá-las exigiria um segundo
   * dublê — e dois dublês da mesma tabela divergem no primeiro ajuste, que é
   * exatamente o defeito que a extração da regra existe para evitar.
   */
  client: {
    from: (table: string) => unknown;
    rpc: (nome: string, args: unknown) => Promise<unknown>;
    /**
     * Sessão do cookie (#2995): a rota do QUADRO confere `supabase.auth.getUser()`
     * antes de ler qualquer coisa. Sem este ramo, o teste do quadro morreria num
     * TypeError do dublê (`auth` não existe) e mediria o dublê, não o handler.
     */
    auth: { getUser: () => Promise<{ data: { user: { id: string } | null }; error: null }> };
  };
  escritas: Escrita[];
  eventos: string[];
  rpcs: Array<{ nome: string; args: unknown }>;
  /**
   * As tabelas LIDAS, na ordem — uma entrada por consulta emitida.
   *
   * Existe para medir N+1: a lista de fluxos por etapa (#3603) tem de custar UMA
   * consulta por requisição, não uma por etapa. Contar `createClient().from`
   * fora daqui mediria o dublê, não o handler.
   */
  leituras: string[];
  /** As tabelas DEPOIS das escritas — é aqui que se confere que os negócios andaram. */
  tabelas: {
    crm_pipelines: Linha[];
    crm_tasks: Linha[];
    crm_lead_attachments: Linha[];
    crm_stages: Linha[];
    crm_leads: Linha[];
    crm_lead_activities: Linha[];
    webhook_sources: Linha[];
    automation_rules: Linha[];
    contacts: Linha[];
    conversations: Linha[];
    companies: Linha[];
    company_people: Linha[];
    followup_flow_pointers: Linha[];
    followup_flow_versions: Linha[];
    ai_agent_versions: Linha[];
    organizations: Linha[];
    ouvidoria_manifestacoes: Linha[];
  };
}

/**
 * Uma cláusula de `.or(...)` — o OU do PostgREST (`owner_user_id.is.null,
 * owner_user_id.eq.<uuid>`, `position_in_stage.gt.<n>`).
 *
 * `gt`/`lt`/`gte`/`lte` entraram com o keyset do quadro (#4321, passo 2): o
 * cursor é `position_in_stage.gt.X,and(position_in_stage.eq.X,id.gt.Y)`, e sem
 * eles o dublê LANÇAVA — o teste mediria o dublê, não a paginação.
 */
interface Clausula {
  coluna: string;
  op: "is" | "eq" | "neq" | "gt" | "lt" | "gte" | "lte";
  valor: string | null;
}

/** Um termo do OU: a cláusula, ou um grupo `and(a,b)` (que é E entre as duas). */
type Termo = Clausula | { todas: Clausula[] };

const OPS_DO_OU = new Set(["is", "eq", "neq", "gt", "lt", "gte", "lte"]);

/**
 * Quebra a expressão nas VÍRGULAS DE FORA.
 *
 * O `split(",")` de antes partia `and(a.eq.1,b.eq.2)` no meio e estourava. A
 * profundidade de parênteses é o que separa o separador do grupo do separador
 * do OU.
 */
function dividirNoNivel(expressao: string): string[] {
  const partes: string[] = [];
  let profundidade = 0;
  let inicio = 0;
  for (let i = 0; i < expressao.length; i++) {
    const c = expressao[i];
    if (c === "(") profundidade++;
    else if (c === ")") profundidade--;
    else if (c === "," && profundidade === 0) {
      partes.push(expressao.slice(inicio, i));
      inicio = i + 1;
    }
  }
  partes.push(expressao.slice(inicio));
  return partes;
}

/**
 * Lê a expressão do `.or()`, ou LANÇA.
 *
 * ⚠️ LANÇAR É O PONTO. Um dublê que engole a cláusula que não entende devolve a
 * linha que o filtro existia para excluir e o teste mede o dublê, não o código:
 * foi assim que um vazamento de tenant passaria verde.
 */
function clausulasDoOu(expressao: string): Termo[] {
  return dividirNoNivel(expressao).map(termoDoOu);
}

function termoDoOu(bruto: string): Termo {
  const termo = bruto.trim();

  if (termo.startsWith("and(") && termo.endsWith(")")) {
    const internos = dividirNoNivel(termo.slice(4, -1)).map(termoDoOu);
    // `and()` dentro de `and()` não existe no repo: recusar alto é melhor do
    // que achatar em silêncio uma árvore booleana que ninguém mediu.
    if (internos.some((t) => !("coluna" in t))) {
      throw new Error(`dublê: grupo aninhado em .or() não suportado: "${bruto}"`);
    }
    return { todas: internos as Clausula[] };
  }

  const [coluna, op, ...resto] = termo.split(".");
  if (!coluna || !op || resto.length === 0 || !OPS_DO_OU.has(op)) {
    throw new Error(`dublê: cláusula de .or() não suportada: "${bruto}"`);
  }
  const cru = resto.join(".");
  if (op === "is" && cru !== "null") {
    throw new Error(`dublê: .is("${coluna}", ...) só é suportado com null (veio "${cru}")`);
  }
  return { coluna, op: op as Clausula["op"], valor: op === "is" ? null : cru };
}

/**
 * Compara a coluna da linha com o literal do filtro, como o Postgres faria com
 * a coluna NUMÉRICA: número com número (o literal do PostgREST chega string) e
 * texto com texto no resto. `null`/ausente não casa com comparação nenhuma —
 * `col > v` não é verdadeiro para NULL.
 */
function comparacao(valor: unknown, alvo: string | null): number | null {
  if (valor === null || valor === undefined || alvo === null) return null;
  const a = typeof valor === "number" ? valor : Number(valor);
  const b = Number(alvo);
  if (Number.isFinite(a) && Number.isFinite(b)) return a < b ? -1 : a > b ? 1 : 0;
  const sa = String(valor);
  return sa < alvo ? -1 : sa > alvo ? 1 : 0;
}

/** A cláusula casa a linha? `is null` inclui o `undefined` (coluna ausente é nula). */
function casa(linha: Linha, termo: Termo): boolean {
  if ("todas" in termo) return termo.todas.every((c) => casa(linha, c));

  const valor = linha[termo.coluna];
  if (termo.op === "is") return valor === null || valor === undefined;
  if (termo.op === "neq") {
    return valor !== null && valor !== undefined && valor !== termo.valor;
  }
  const ordem = comparacao(valor, termo.valor);
  if (ordem === null) return false;
  switch (termo.op) {
    case "gt":
      return ordem > 0;
    case "lt":
      return ordem < 0;
    case "gte":
      return ordem >= 0;
    case "lte":
      return ordem <= 0;
    default:
      // `eq`: igualdade NUMÉRICA quando a coluna é número (`position_in_stage`
      // é `numeric`; o literal chega string e `===` nunca casaria).
      return ordem === 0 && (typeof valor === "number" ? true : valor === termo.valor);
  }
}

export function makeDb(opts: DbOpts = {}): Registro {
  const registro: Registro = {
    // preenchido no fim, quando `builder` e `rpc` já existem
    client: null as unknown as Registro["client"],
    escritas: [],
    eventos: [],
    rpcs: [],
    leituras: [],
    tabelas: {
      crm_pipelines: (opts.pipelines ?? [
        { id: PIPE, name: "Pedidos", organization_id: opts.pipelineOrg ?? ORG_ID },
      ]) as unknown as Linha[],
      crm_stages: (opts.stages ?? []) as unknown as Linha[],
      crm_tasks: (opts.tasks ?? []) as unknown as Linha[],
      crm_lead_attachments: (opts.attachments ?? []) as unknown as Linha[],
      crm_leads: (opts.leads ?? []) as unknown as Linha[],
      crm_lead_activities: [],
      webhook_sources: (opts.webhookSources ?? []) as Linha[],
      automation_rules: (opts.automationRules ?? []) as Linha[],
      contacts: (opts.contacts ?? []) as Linha[],
      // UMA tabela, duas portas de entrada: `conversations` (a última mensagem
      // do card, #3945) e `conversas` (o canal e o `metadata` da ouvidoria,
      // #3611, fatia 2). Cada PR declarou a sua chave e o merge deixou duas
      // propriedades com o mesmo nome — a segunda apagava a primeira.
      conversations: [...(opts.conversations ?? []), ...(opts.conversas ?? [])] as Linha[],
      companies: (opts.companies ?? []) as Linha[],
      company_people: (opts.companyPeople ?? []) as Linha[],
      followup_flow_pointers: (opts.pointers ?? []) as Linha[],
      followup_flow_versions: (opts.flowVersions ?? []) as Linha[],
      ai_agent_versions: (opts.agentVersions ?? []) as Linha[],
      // O `settings` jsonb por organização (#3611): a leitura da ativação da
      // ouvidoria é `.from("organizations").select("settings").eq("id", org)`.
      organizations: [
        { id: ORG_ID, settings: opts.organizationSettings ?? null },
        { id: OUTRA_ORG, settings: opts.organizationSettings ?? null },
      ],
      ouvidoria_manifestacoes: (opts.manifestacoes ?? []) as Linha[],
    },
  };
  const tables = registro.tabelas as unknown as Record<string, Linha[] | undefined>;
  let nEscrita = 0;

  function builder(table: string) {
    const filtros: Array<[string, unknown]> = [];
    /**
     * `.gte(col, valor)` / `.lte(col, valor)` — recorte por DATA, o que a taxa
     * histórica por etapa (#1753) usa para dizer de QUAL período é o número.
     * Sem estes dois, a rota cairia num TypeError do dublê e o teste mediria o
     * dublê em vez do handler. A comparação é de string: o `performed_at` do
     * Postgres é ISO-8601 em UTC, e ISO ordena lexicograficamente.
     */
    const intervalos: Array<{ coluna: string; op: "gte" | "lte"; valor: string }> = [];
    /**
     * Os `.not(...)` encadeados — o caso real é o `next_action IS NOT NULL` da
     * leitura de `lead_state` no quadro. Ausente do dublê até a fatia 1 do
     * #3945: sem ela, medir o payload com lead que TEM contato estourava no
     * dublê antes de chegar ao card.
     */
    const exclusoes: Array<{ coluna: string; op: "is" | "eq"; valor: unknown }> = [];
    const pertinencias: Array<[string, unknown[]]> = [];
    const negacoes: Array<[string, unknown]> = [];
    const disjuncoes: Termo[][] = [];
    /**
     * As colunas de `.is(col, null)` — `IS NULL` de verdade, e não igualdade
     * estrita.
     *
     * Até a #5137 o `.is(c, null)` caía no `filtros` e casava por `=== null`:
     * uma coluna AUSENTE da linha (`undefined`) não casava, embora no banco ela
     * seja NULL. Isso era invisível enquanto o único uso era uma coluna que
     * sempre existia na linha; a posse do menu filtra uma chave de jsonb que
     * NÃO existe na conversa nova, e o dublê recusaria a posse justamente no
     * caso em que o banco a concede. Aqui a semântica é a do SQL.
     *
     * E, ao contrário do `eq`, aceita caminho jsonb (`metadata->chave`), pelo
     * mesmo `valorDaColuna`.
     */
    const nulos: string[] = [];
    /**
     * Os `.lt(col, valor)` — `<` de verdade, e aceita caminho jsonb como o `.is`.
     *
     * A #5327 precisou dele: a posse do menu casa com o estado VENCIDO pela
     * comparação do carimbo com o corte da validade. A comparação é de texto,
     * porque `atualizado_em` é ISO-8601 em UTC e ISO ordena
     * lexicograficamente — a mesma régua que o `gte`/`lte` da taxa por etapa já
     * declara acima. Sem este operador a posse estourava no dublê e o caso
     * media o dublê, não a leitura concordando com a gravação.
     */
    const anteriores: Array<{ coluna: string; valor: string }> = [];
    let patch: Record<string, unknown> | null = null;
    let nova: Record<string, unknown> | Record<string, unknown>[] | null = null;
    let colunas: string[] | null = null;
    /**
     * Os `.order()` encadeados, na ordem em que a rota os emitiu.
     *
     * ACUMULA, não sobrescreve: é o comportamento do PostgREST, e é o que o
     * desempate `.order("position_in_stage").order("id")` da lista do funil
     * (#3172) significa. Guardando só o último, o dublê mediria uma consulta
     * que ordena apenas por `id` — e o teste do desempate mediria o dublê.
     */
    const ordens: Array<{ coluna: string; desc: boolean }> = [];
    let contar = false;
    let head = false;
    let apagar = false;
    const cabecalhos: Record<string, string> = {};
    let teto: number | null = null;
    let desde = 0;

    // `a->b->>c` é caminho jsonb do PostgREST: desce o objeto como o banco desceria.
    const valorDaColuna = (r: Linha, c: string): unknown => {
      // #6473: `contato_pessoal` é função calculada no banco com coalesce false.
      // O fixture do quadro em geral não declara a chave; deriva false salvo
      // marcação explícita, sem adicionar campo à linha (quebraria os snapshots
      // de igualdade exata que comparam o negócio montado ao respondido).
      if (c === "contato_pessoal") return r.contato_pessoal === true;
      return c.split(/->>?/).reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Linha)[k] : undefined), r);
    };
    const casam = () =>
      (tables[table] ?? [])
        .filter((r) => filtros.every(([c, v]) => valorDaColuna(r, c) === v))
        .filter((r) => nulos.every((c) => valorDaColuna(r, c) === null || valorDaColuna(r, c) === undefined))
        // `col < v` em SQL não é verdadeiro para NULL: chave ausente não casa.
        .filter((r) =>
          anteriores.every(({ coluna, valor }) => {
            const v = valorDaColuna(r, coluna);
            return v !== null && v !== undefined && String(v) < valor;
          }),
        )
        .filter((r) => pertinencias.every(([c, vs]) => vs.includes(r[c])))
        // `neq` em SQL exclui NULL (`NULL <> v` nao e verdadeiro) — o duble
        // segue o banco, nao o JavaScript.
        .filter((r) => negacoes.every(([c, v]) => r[c] !== null && r[c] !== undefined && r[c] !== v))
        // `.or()` é OU entre as cláusulas da MESMA chamada e E com os outros
        // filtros — a mesma combinação do PostgREST.
        .filter((r) =>
          disjuncoes.every((clausulas) => clausulas.some((clausula) => casa(r, clausula))),
        )
        // `NOT (col IS NULL)` mantém só quem tem valor; `NOT (col = v)` segue o
        // SQL e NÃO inclui o NULL (comparação com NULL não é verdadeira).
        .filter((r) =>
          exclusoes.every(({ coluna, op, valor }) => {
            const v = valorDaColuna(r, coluna);
            if (op === "is") {
              return valor === null ? v !== null && v !== undefined : v !== valor;
            }
            return v !== null && v !== undefined && v !== valor;
          }),
        )
        .filter((r) =>
          intervalos.every(({ coluna, op, valor }) => {
            const texto = typeof r[coluna] === "string" ? r[coluna] : String(r[coluna]);
            return op === "gte" ? texto >= valor : texto <= valor;
          }),
        );

    /**
     * Compara uma coluna de duas linhas como o Postgres compararia.
     *
     * Número com número compara como número (é a ordem do quadro, e a de
     * `position`); o resto compara como texto — é assim que `id` (uuid/texto)
     * ordena, e é o que o desempate `.order("id")` da lista do funil precisa
     * para a página ser determinística. `null`/`undefined` viram string vazia,
     * que é "primeiro" como o `NULLS FIRST` do PostgREST sem `ascending: false`.
     */
    const compararColuna = (a: Linha, b: Linha, coluna: string): number => {
      const va = a[coluna];
      const vb = b[coluna];
      if (typeof va === "number" && typeof vb === "number") return va - vb;
      const sa = va === null || va === undefined ? "" : String(va);
      const sb = vb === null || vb === undefined ? "" : String(vb);
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    };

    /**
     * Ordena, corta e projeta como o PostgREST faria.
     *
     * `tabela(coluna)` no select é um EMBED: o PostgREST devolve a chave
     * `tabela`, não a string inteira. Projetar pelo literal deixaria o join
     * sempre `undefined` — e um teste sobre o nome da regra mediria o dublê.
     */
    const lidos = () => {
      let rows = [...casam()];
      if (ordens.length > 0) {
        rows.sort((a, b) => {
          for (const { coluna, desc } of ordens) {
            const d = compararColuna(a, b, coluna);
            if (d !== 0) return desc ? -d : d;
          }
          return 0;
        });
      }
      if (teto !== null) rows = rows.slice(desde, desde + teto);
      if (opts.maxRows !== undefined) rows = rows.slice(0, opts.maxRows);
      // `select("*")` (usado por `app/api/v1/leads/_handler.ts`) é o CURINGA do
      // PostgREST — a linha inteira, não uma coluna literal chamada "*". Sem
      // este ramo, o projetor abaixo tratava "*" como nome de coluna e devolvia
      // `{"*": undefined}`: toda leitura virava linha vazia, e quem chama
      // (`moveLeadHandler`) lia `lead.organization_id === undefined` e
      // respondia 404 "Lead não encontrado" mesmo com o lead presente na
      // tabela — media o dublê, não o handler.
      if (!colunas || colunas.length === 1 && colunas[0] === "*") return rows;
      const chaves = colunas.map((c) => /^(\w+)\(/.exec(c)?.[1] ?? c);
      return rows.map((r) => Object.fromEntries(chaves.map((c) => [c, r[c]])));
    };

    async function escreve(
      tipo: Escrita["tipo"],
      corpo: Record<string, unknown> | Record<string, unknown>[],
      aplica: () => void,
    ): Promise<{ data: unknown; error: unknown; count: number | null }> {
      const i = nEscrita++;
      registro.escritas.push({
        tipo,
        table,
        patch: corpo,
        // O `.is(col, null)` entra no registro como filtro: a escrita foi pedida
        // com ele, e um teste que confere a consulta precisa vê-lo.
        filtros: [...filtros, ...nulos.map((c) => [c, null] as [string, unknown])],
        ...(Object.keys(cabecalhos).length ? { cabecalhos: { ...cabecalhos } } : {}),
      });
      registro.eventos.push(`start:${table}:${i}`);
      // Folga real: sem ela, escritas disparadas em paralelo teriam o mesmo
      // intercalamento de um laço sequencial e o teste de ordem não mediria nada.
      await new Promise((r) => setTimeout(r, 0));
      registro.eventos.push(`end:${table}:${i}`);
      const err = opts.writeError?.(i + 1, table) ?? null;
      if (err) return { data: null, error: err, count: null };
      aplica();
      return { data: null, error: null, count: null };
    }

    async function run(): Promise<{ data: unknown; error: unknown; count: number | null }> {
      // ⚠️ O DELETE NÃO CASCATEIA AQUI, e é deliberado. No banco,
      // `webhook_sources.default_pipeline_id` é `ON DELETE CASCADE` — simular
      // isso faria o dublê provar o Postgres em vez da rota. O que a rota deve
      // garantir é NUNCA chegar ao delete com dependente vivo, e é isso que os
      // testes medem: a escrita que não sai.
      if (apagar) {
        // ⚠️ O ALVO É RESOLVIDO NA HORA DE APLICAR, DEPOIS da folga — e não
        // antes dela. No banco, o filtro e a escrita são a MESMA instrução, sob
        // o lock da linha: é isso que faz um UPDATE condicional servir de trava
        // para dois chamadores concorrentes (#5137). Resolvendo o alvo antes do
        // `await`, os dois liam a linha ANTES de qualquer escrita e os dois
        // "venciam" — o dublê provava o contrário do banco. Resolvido aqui, o
        // primeiro que aplica muda a linha e o segundo já não casa o filtro.
        let alvos: Linha[] = [];
        const r = await escreve("delete", {}, () => {
          alvos = casam();
          const restantes = (tables[table] ?? []).filter((l) => !alvos.includes(l));
          tables[table] = restantes;
          registro.tabelas[table as keyof Registro["tabelas"]] = restantes;
        });
        return r.error ? r : { ...r, data: alvos.map((l) => ({ ...l })) };
      }
      if (patch) {
        let alvos: Linha[] = [];
        const r = await escreve("update", patch, () => {
          alvos = casam();
          for (const linha of alvos) Object.assign(linha, patch);
        });
        return r.error ? r : { ...r, data: alvos.map((l) => ({ ...l })) };
      }
      if (nova) {
        // `insert` aceita linha OU array — a rota de arquivamento grava as
        // atividades num ÚNICO insert multi-linha, e um dublê que só entende
        // linha solta esconderia justamente isso.
        const linhas = (Array.isArray(nova) ? nova : [nova]).map((l, k) => ({
          id: `novo-${nEscrita + 1}-${k}`,
          ...l,
          // O PostgREST devolve a linha COMO O BANCO a guardou: `created_at` tem
          // `default now()` em toda tabela do repo e quem lê a linha recém-inserida
          // espera o campo. Sem este default o teste da manifestação (#3611)
          // receberia `created_at: undefined` e mediria o dublê, não o serviço.
          created_at: l.created_at ?? new Date().toISOString(),
        }));
        const r = await escreve("insert", nova, () => {
          (tables[table] ??= []).push(...linhas);
        });
        return r.error ? r : { ...r, data: linhas };
      }
      // `head: true` NÃO traz linhas; `count` sozinho traz linhas E contagem —
      // é assim que o PostgREST responde, e a diferença não é acadêmica: o dublê
      // devolvendo `data: null` para `select(..., { count })` fez a emissão de
      // atividades do arquivamento sumir com a suíte verde.
      const erroDeLeitura = opts.readError?.(table, filtros) ?? null;
      if (erroDeLeitura) return { data: null, error: erroDeLeitura, count: null };
      registro.leituras.push(table);
      if (head) return { data: null, error: null, count: casam().length };
      if (contar) return { data: lidos(), error: null, count: casam().length };
      return { data: lidos(), error: null, count: null };
    }

    const b = {
      select: (cols?: string, o?: { count?: string; head?: boolean }) => {
        colunas = cols ? cols.split(",").map((c) => c.trim()) : null;
        if (o?.count) contar = true;
        if (o?.head) head = true;
        return b;
      },
      insert: (r: Record<string, unknown> | Record<string, unknown>[]) => {
        nova = r;
        return b;
      },
      update: (p: Record<string, unknown>) => {
        patch = p;
        return b;
      },
      delete: () => {
        apagar = true;
        return b;
      },
      setHeader: (nome: string, valor: string) => {
        cabecalhos[nome] = valor;
        return b;
      },
      eq: (c: string, v: unknown) => {
        filtros.push([c, v]);
        return b;
      },
      /**
       * `.is(col, null)` — `col IS NULL` (inclui coluna/chave AUSENTE, como no
       * SQL) e aceita caminho jsonb. `.is(col, outro)` continua igualdade.
       */
      is: (c: string, v: unknown) => {
        if (v === null) nulos.push(c);
        else filtros.push([c, v]);
        return b;
      },
      /** `.lt(col, v)` — estritamente menor, comparando texto (ver `anteriores`). */
      lt: (c: string, v: string) => {
        anteriores.push({ coluna: c, valor: v });
        return b;
      },
      /** `.in(col, [...])` vira um filtro de pertinência, não de igualdade. */
      in: (c: string, vs: unknown[]) => {
        pertinencias.push([c, vs]);
        return b;
      },
      /**
       * `.or(expr)` — o caso real do repo é o "compartilhado OU próprio" da
       * leitura de modelos de mensagem (`owner_user_id.is.null,owner_user_id.eq.<id>`),
       * que é a policy da tabela repetida em SQL. Um `.or()` ignorado devolveria
       * a linha pessoal de OUTRA pessoa e o teste do vazamento mediria o dublê.
       */
      or: (expressao: string) => {
        disjuncoes.push(clausulasDoOu(expressao));
        return b;
      },
      /**
       * `.neq(col, v)` — filtro de DESIGUALDADE.
       *
       * O dublê nasceu aplicando só `eq`. A #992 trouxe o primeiro uso real de
       * `neq` (a busca pelo negócio aberto do contato em OUTRO funil): sem este
       * ramo, a chamada estourava e a ação devolvia `failed` — o teste media o
       * dublê, não o código.
       */
      neq: (c: string, v: unknown) => {
        negacoes.push([c, v]);
        return b;
      },
      /** `.not(col, "is"|"eq", v)` — a negação do `.is`/`.eq`, como no PostgREST. */
      not: (c: string, op: string, v: unknown) => {
        if (op !== "is" && op !== "eq") {
          throw new Error(`dublê: .not(${c}, "${op}", ...) não suportado`);
        }
        exclusoes.push({ coluna: c, op, valor: v });
        return b;
      },
      limit: (n: number) => {
        teto = n;
        return b;
      },
      gte: (c: string, v: string) => {
        intervalos.push({ coluna: c, op: "gte", valor: v });
        return b;
      },
      lte: (c: string, v: string) => {
        intervalos.push({ coluna: c, op: "lte", valor: v });
        return b;
      },
      /** `.range(de, ate)` — inclusivo nas duas pontas, como o PostgREST. */
      range: (de: number, ate: number) => {
        desde = de;
        teto = ate - de + 1;
        return b;
      },
      order: (col: string, o?: { ascending?: boolean }) => {
        ordens.push({ coluna: col, desc: o?.ascending === false });
        return b;
      },
      maybeSingle: async () => {
        const r = await run();
        return { data: (r.data as unknown[] | null)?.[0] ?? null, error: r.error };
      },
      single: async () => {
        const r = await run();
        const linha = (r.data as unknown[] | null)?.[0] ?? null;
        if (!r.error && !linha) {
          return { data: null, error: { code: "PGRST116", message: "no rows" } };
        }
        return { data: linha, error: r.error };
      },
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej),
    };
    return b;
  }

  // `rpc` cobre o aviso de atividade perdida (`emit_event`) e, desde a #4802
  // (item 3), `fn_mover_leads_em_lote`: a transferência em massa de negócios entre
  // funis passa por ESTA função, e um dublê que devolvesse `null` deixaria a rota
  // responder "movi 0" justamente no caminho que se quer medir. Ele aplica a
  // escrita como o banco aplica — `stage_id` E `pipeline_id` da etapa de destino —
  // para a contagem de depois ser a do "banco", não a do otimismo da rota.
  //
  // E APLICA O GATILHO: `fn_crm_lead_close_on_stage` é quem escreve `status` e
  // `closed_at` no Postgres, e sem espelhá-lo aqui o teste do negócio encerrado
  // mediria um banco que não existe — o dublê diria "ficou encerrado" qualquer que
  // fosse o código da rota. A regra espelhada é a P-02, sem exceção: etapa de
  // ganho/perda encerra; etapa aberta reabre o encerrado (por isso a
  // transferência só leva negócio em andamento — doc 400, opção B).
  const rpc = async (nome: string, args: unknown) => {
    registro.rpcs.push({ nome, args });
    const declarada = opts.rpcResult?.(nome, args);
    // Quem declara a resposta pelo dublê manda: é o gancho genérico da main.
    if (declarada !== undefined) return declarada;
    if (nome === "fn_mover_leads_em_lote") {
      const a = args as { p_organization_id: string; p_lead_ids: string[]; p_stage_id: string };
      const etapa = registro.tabelas.crm_stages.find((s) => s.id === a.p_stage_id) as
        | { pipeline_id?: string; is_won?: boolean; is_lost?: boolean }
        | undefined;
      const movidos: Array<{ lead_id: string; from_stage_id: string; pipeline_id: string }> = [];
      for (const linha of registro.tabelas.crm_leads) {
        if (linha.organization_id !== a.p_organization_id) continue;
        if (!a.p_lead_ids.includes(linha.id as string)) continue;
        const funilAntes = linha.pipeline_id as string;
        const statusAntes = linha.status as string | undefined;
        movidos.push({
          lead_id: linha.id as string,
          from_stage_id: linha.stage_id as string,
          pipeline_id: funilAntes,
        });
        linha.stage_id = a.p_stage_id;
        if (etapa?.pipeline_id) linha.pipeline_id = etapa.pipeline_id;

        // ── `fn_crm_lead_close_on_stage` (P-02) ──────────────────────────────
        if (etapa?.is_won) {
          linha.status = "won";
          linha.closed_at = linha.closed_at ?? new Date().toISOString();
        } else if (etapa?.is_lost) {
          linha.status = "lost";
          linha.closed_at = linha.closed_at ?? new Date().toISOString();
        } else if (statusAntes === "won" || statusAntes === "lost") {
          // Etapa aberta: é a reabertura de sempre.
          linha.status = "open";
          linha.closed_at = null;
        }
      }
      return { data: movidos, error: null };
    }
    // `fn_criar_lead_com_anexos` (#4544): o card e as linhas dos anexos numa
    // transação só. O dublê aplica como o banco aplica — as duas escritas, na
    // mesma chamada —, e é isso que os testes de "falhou, não nasceu card"
    // medem do lado do código; a atomicidade em si é do Postgres e está em
    // `tests/invariants/card-e-anexos-na-mesma-transacao.test.ts`.
    if (nome === "fn_criar_lead_com_anexos") {
      const a = args as {
        p_org: string;
        p_linha: Record<string, unknown>;
        p_anexos?: Array<Record<string, unknown>>;
      };
      const lead: Linha = {
        status: "open",
        source_metadata: {},
        tags: [],
        custom_fields: {},
        created_at: new Date().toISOString(),
        ...a.p_linha,
        organization_id: a.p_org,
      };
      lead.id ??= `lead-clonado-${registro.tabelas.crm_leads.length + 1}`;
      // A escrita ENTRA no registro antes de a recusa ser perguntada, como no
      // INSERT direto: é o `writeError` (#5281) que simula o índice único do
      // banco a partir do que foi pedido, e ele lê `db.escritas.at(-1)`.
      const i = nEscrita++;
      registro.escritas.push({
        tipo: "insert",
        table: "crm_leads",
        patch: lead,
        filtros: [],
      });
      await new Promise((r) => setTimeout(r, 0));
      const recusa = opts.writeError?.(i + 1, "crm_leads") ?? null;
      if (recusa) return { data: null, error: recusa };
      registro.tabelas.crm_leads.push(lead as never);
      for (const [indice, anexo] of (a.p_anexos ?? []).entries()) {
        registro.tabelas.crm_lead_attachments.push({
          id: `anexo-clonado-${registro.tabelas.crm_lead_attachments.length + indice + 1}`,
          organization_id: a.p_org,
          lead_id: lead.id,
          file_size: 0,
          mime_type: "application/octet-stream",
          created_by: null,
          ...anexo,
        } as never);
      }
      return { data: lead, error: null };
    }
    return { data: null, error: null };
  };

  // A sessão do cookie (#2995): `getUser()` é a primeira coisa que a rota do
  // quadro faz, e o dublê responde a sessão declarada — ou nenhuma.
  const sessao = opts.user === undefined ? { id: USER_ID } : opts.user;
  const auth = {
    getUser: async () => ({ data: { user: sessao }, error: null }),
  };

  registro.client = { from: builder, rpc, auth } as unknown as Registro["client"];
  vi.mocked(createClient).mockResolvedValue(registro.client as never);
  return registro;
}

/**
 * O patch esperado, mais a autoria que TODA escrita em `crm_stages` carrega.
 *
 * ⚠️ EXISTE PARA O `toEqual` CONTINUAR EXATO. Trocar os `toEqual` por
 * `objectContaining` seria a saída fácil e mataria a garantia que estes testes
 * dão desde o começo: nenhum campo A MAIS na escrita. Aqui a autoria é declarada
 * — some do patch e o teste reprova, aparece uma coluna nova sem ninguém pedir e
 * o teste reprova também.
 *
 * `last_change_at` é `any(String)` porque é o relógio: fixá-lo mediria o
 * `Date.now()`, não a operação.
 */
export function comAutoria(
  patch: Record<string, unknown>,
  quem: EspecieDeAutor = "user",
): Record<string, unknown> {
  return { ...patch, last_change_actor_kind: quem, last_change_at: expect.any(String) };
}

export function authOk(role: "manager" | "admin" = "manager"): void {
  const user: AuthUser = {
    id: USER_ID,
    email: "a@example.com",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR" as const,
    organizations: [{ organization_id: ORG_ID, organization_name: "Org", role }],
  };
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user,
    org: { orgId: ORG_ID, name: "Org", role },
  });
}

/**
 * Funil de trabalho: duas etapas comuns, uma de ganho e uma de perda.
 *
 * DE PROPÓSITO fora da ordem de `position` — se a tabela já viesse ordenada, o
 * `.order("position")` da rota poderia sumir com a suíte verde enquanto a tela
 * mostra as etapas embaralhadas (e a etapa nova nasceria no meio do funil).
 */
export function funil(): StageRow[] {
  return [
    etapa({ id: "e3", name: "Pago", slug: "pago", position: 3000, is_won: true }),
    etapa({ id: "e1", name: "Novo", slug: "novo", position: 1000 }),
    etapa({ id: "e4", name: "Cancelado", slug: "cancelado", position: 4000, is_lost: true }),
    etapa({ id: "e2", name: "Proposta", slug: "proposta", position: 2000 }),
  ];
}
