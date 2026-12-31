/**
 * OS MODELOS QUE O DONO DA INSTALAÇÃO PAGA (cobrança do revendedor).
 *
 * O dono vende o plano e paga a IA. Um cliente que troca o modelo do atendente por um seis vezes
 * mais caro esgota o teto de IA do plano no meio do mês, e as conversas vão para a equipe. Esta
 * lista diz quais modelos podem
 * rodar com a chave da INSTALAÇÃO; com chave própria a empresa usa qualquer um.
 *
 * O dono libera modelos a mais por empresa (`organizations.settings.modelos_extras`); o gasto deles
 * conta no teto de IA do plano da empresa como qualquer outro.
 *
 * Vale na TROCA (publicar, testar, escolher no painel) e na HORA DE RESPONDER
 * (`modeloDoPlanoNaExecucao`, chamada pelo gate de toda chamada paga pela chave da
 * instalação). O que já atendia antes de `CORTE_DO_HISTORICO` segue no ar, com aviso, até
 * `RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE`; depois disso, só com a chave da empresa,
 * com o modelo incluído no plano ou liberado nos extras dela.
 * Lista vazia, cobrança desligada ou empresa isenta (sem assinatura) = sem limite.
 *
 * Mora no núcleo, e não em `lib/cobranca`: quem pergunta é a publicação do agente, que existe com ou
 * sem a cobrança instalada. Lê a assinatura direto da tabela.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { prazoLegivel } from "@/lib/agent-engine/edge/llm/prazo-do-endereco-proprio";
import { escolherModeloNoCatalogo } from "@/lib/ai/agents/escolher-modelo";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { OrigemDaEscolha } from "@/lib/ai/pontos/resolver";
import { lerAmbiente } from "@/lib/instalacao/ambiente";
import { valorDaInstalacao } from "@/lib/instalacao/config";
import { moduloLigado, moduloLigadoComMemo } from "@/lib/instalacao/modulos";

import { idDoModelo, type ModeloOferecido } from "./vocabulario";

export function lerListaDeModelos(bruto: string | null): string[] {
  return [...new Set((bruto ?? "").split(",").map((m) => m.trim()).filter(Boolean))];
}

export async function modelosLiberados(): Promise<string[]> {
  // Só o que a tela gravou: a chave não existe no `.env`.
  const v = await valorDaInstalacao("COBRANCA_MODELOS_DE_IA");
  return lerListaDeModelos(v.fonte === "banco" ? v.valor : null);
}

/** Os modelos a mais desta empresa, liberados pelo dono da instalação. */
export function modelosExtras(settings: unknown): string[] {
  const extras = (settings as { modelos_extras?: unknown } | null)?.modelos_extras;
  return Array.isArray(extras) ? extras.filter((m): m is string => typeof m === "string") : [];
}

/** Os modelos que a chave da instalação alcança, do mais barato ao mais caro. */
export async function catalogoDaInstalacao(admin: SupabaseClient): Promise<ModeloOferecido[]> {
  const comChave = Object.entries(lerAmbiente().chavesDeProvedor).filter(([, tem]) => tem).map(([provedor]) => provedor);
  const { data, error } = await admin
    .from("ai_models")
    .select("provider, model_id, display_name, input_price_per_million_cents, output_price_per_million_cents")
    .in("provider", comChave)
    .eq("supports_tools", true)
    .is("deprecated_at", null)
    .order("input_price_per_million_cents", { ascending: true });
  if (error) throw new Error(`catálogo de modelos ilegível: ${error.code ?? "sem_sqlstate"}`);
  return (data ?? []).map((m) => ({
    id: idDoModelo(m.provider, m.model_id),
    nome: m.display_name,
    entrada: m.input_price_per_million_cents,
    saida: m.output_price_per_million_cents,
  }));
}

/** Tem chave própria ativa e conferida deste provedor (ou esta, quando `id` vem)? O motor a prefere à da instalação. */
async function temChavePropria(admin: SupabaseClient, orgId: string, provider: string, id?: string): Promise<boolean> {
  let consulta = admin
    .from("ai_provider_credentials")
    .select("id")
    .eq("organization_id", orgId)
    .eq("provider", provider)
    .eq("is_active", true)
    .not("validated_at", "is", null);
  if (id !== undefined) consulta = consulta.eq("id", id);
  const { data, error } = await consulta.limit(1);
  if (error) throw new Error(`chave própria ilegível: ${error.code ?? "sem_sqlstate"}`);
  return (data ?? []).length > 0;
}

/**
 * Os modelos com que uma empresa NASCE neste provedor: só o que o PRODUTO escreve, nunca o padrão
 * atual da empresa (esse se troca por ela, e não pode virar "do plano" por ter sido salvo com uma
 * chave própria que depois deixou de valer).
 *
 * É o que o gatilho de criação grava quando não há molde (`fn_seed_org_llm_defaults`: o
 * `is_default_for_provider` do catálogo, o literal do produto) e a régua do onboarding
 * (`escolherModeloNoCatalogo`). O molde de IA fica de fora de propósito: ele é uma empresa da
 * instalação, que pode ter quem administre e grave as próprias funções, e o estado vivo dela não
 * pode decidir o que a chave da instalação paga para todas as outras. Quem nasceu de um molde com
 * modelo fora do plano: o dono inclui o modelo no plano ou nos extras da empresa. Erro de banco LANÇA.
 */
async function modelosDeNascimento(admin: SupabaseClient, provider: string): Promise<string[]> {
  const ids: string[] = provider === "anthropic" ? [MODELO_DE_NASCIMENTO_DO_PRODUTO] : [];
  const escolha = await escolherModeloNoCatalogo(admin, provider);
  if (escolha?.escolhido) ids.push(escolha.modelId);
  const { data: padroes, error } = await admin
    .from("ai_models").select("model_id").eq("provider", provider).eq("is_default_for_provider", true);
  if (error) throw new Error(`catálogo de modelos ilegível: ${error.code ?? "sem_sqlstate"}`);
  ids.push(...(padroes ?? []).map((m) => String(m.model_id)));
  return ids.map((m) => idDoModelo(provider, m));
}

/** O último degrau do gatilho de criação (`fn_seed_org_llm_defaults`), quando o catálogo não tem padrão. */
const MODELO_DE_NASCIMENTO_DO_PRODUTO = "claude-sonnet-4-6";

/** Lista do dono ∪ extras da empresa ∪ nascimento; `null` = empresa isenta (sem assinatura). */
async function conjuntoDoPlano(admin: SupabaseClient, orgId: string, provider: string, lista: string[]): Promise<ReadonlySet<string> | null> {
  if (!(await temAssinatura(admin, orgId))) return null;
  return conjuntoDaEmpresa(admin, orgId, provider, lista);
}

/** Sem assinatura, a empresa é isenta. */
async function temAssinatura(admin: SupabaseClient, orgId: string): Promise<boolean> {
  const { data: assinatura, error } = await admin
    .from("cobranca_assinaturas")
    .select("organization_id")
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) throw new Error(`assinatura ilegível: ${error.code ?? "sem_sqlstate"}`);
  return assinatura !== null && assinatura !== undefined;
}

async function conjuntoDaEmpresa(admin: SupabaseClient, orgId: string, provider: string, lista: string[]): Promise<ReadonlySet<string>> {
  const { data: org, error: erroDaOrg } = await admin.from("organizations").select("settings").eq("id", orgId).maybeSingle();
  if (erroDaOrg) throw new Error(`empresa ilegível: ${erroDaOrg.code ?? "sem_sqlstate"}`);
  return new Set([...lista, ...modelosExtras(org?.settings), ...(await modelosDeNascimento(admin, provider))]);
}

/**
 * Os modelos que esta empresa pode ESCOLHER deste provedor sem chave própria. `null` = qualquer um.
 * O padrão atual da empresa não entra sozinho: entra o de nascimento (`modelosDeNascimento`).
 * Erro de banco LANÇA: é uma troca, e quem chama devolve a falha em vez de deixar passar.
 */
export async function modelosDoPlano(admin: SupabaseClient, orgId: string, provider: string): Promise<ReadonlySet<string> | null> {
  // A ordem é a do custo: sem lista ou com a cobrança desligada (quase toda instalação), nenhuma
  // consulta da empresa; depois a assinatura; só então a chave própria.
  const lista = await listaEmVigor(admin);
  if (lista === null || !(await temAssinatura(admin, orgId))) return null;
  if (await temChavePropria(admin, orgId, provider)) return null;
  return conjuntoDaEmpresa(admin, orgId, provider, lista);
}

/** A lista do dono, quando há lista E a cobrança está ligada; `null` = sem limite. */
async function listaEmVigor(admin: SupabaseClient): Promise<string[] | null> {
  const lista = await modelosLiberados();
  return lista.length === 0 || !(await moduloLigado(admin, "cobranca")) ? null : lista;
}

// ─── Na hora de responder ────────────────────────────────────────────────────

/**
 * Quem tinha resposta com o modelo antes deste dia já atendia com ele: segue até o prazo, com aviso.
 * Data FIXA (a do conserto): uma linha de `llm_calls` anterior a ela não se fabrica depois, porque a
 * tabela só é escrita pelo servidor. Mover esta data para frente reabre a porta que ela fecha.
 */
export const CORTE_DO_HISTORICO = "2026-12-30T00:00:00.000Z";

/** Até este dia, quem já atendia com o modelo segue atendendo; depois dele, a resposta é recusada. */
export const RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE = "2027-02-01T00:00:00.000Z";

/**
 * As escolhas que são do PRODUTO ou do dono da instalação, nunca da empresa: o modelo fixo de um
 * ponto e o knob do `.env` (este só quando quem chamou marcou que leu o knob, ver
 * `RunModelCallInput.modeloDoAmbiente`). LISTA FECHADA: toda outra origem, conhecida ou nova, é
 * cobrada.
 *
 * `economico_do_provedor` NÃO entra: o produto escolhe o mais barato, mas entre os modelos que a
 * empresa habilitou, e uma lista de habilitados estreita o bastante faz o "econômico" ser caro.
 * Ele passa quando não custa mais que o modelo mais caro que o plano já paga naquele provedor.
 */
export const ORIGENS_ESCOLHIDAS_PELO_PRODUTO = [
  "fixo_do_produto",
  "variavel_de_ambiente",
] as const satisfies readonly OrigemDaEscolha[];
const ESCOLHIDAS_PELO_PRODUTO: ReadonlySet<string> = new Set(ORIGENS_ESCOLHIDAS_PELO_PRODUTO);

export type ModeloNaExecucao =
  | { acao: "seguir"; indisponivel?: string }
  | { acao: "avisar" | "recusar"; modelo: string };

// ponytail: memo em processo — a troca da lista pelo dono leva até 60 s para valer.
const MEMO_DO_PLANO_MS = 60_000;
interface PlanoNaExecucao {
  conjunto: ReadonlySet<string> | null;
  /** Preços de entrada e de saída (centavos por milhão) de cada modelo do provedor no catálogo. */
  precos: ReadonlyMap<string, { entrada: number; saida: number }>;
}
const memoDoPlano = new Map<string, PlanoNaExecucao & { ate: number }>();
// O histórico é anterior ao corte: um fato que não muda, guardado a vida do processo.
const memoDoHistorico = new Map<string, boolean>();

const memoDaChavePropria = new Map<string, { teve: boolean; ate: number }>();

/** Só para teste. */
export function esquecerMemoDoPlanoNaExecucao(): void {
  memoDoPlano.clear();
  memoDoHistorico.clear();
  memoDaChavePropria.clear();
}

/**
 * A empresa tem ou já teve chave própria deste provedor? `llm_calls` não guarda de quem era a chave,
 * então uma resposta antiga pode ter sido paga pela própria empresa, e essa não dá prazo à
 * instalação. Conta a credencial em qualquer estado (ativa, inativa, não conferida) e o rastro
 * da criada e da apagada na auditoria (o delete da credencial é físico; a auditoria fica).
 * A fonte primária é `ai_provider_credentials` (todos os estados: `is_active` é o único "apagar
 * sem apagar" que ela tem). A auditoria é complemento, e ela pode ser escrita por quem administra a
 * empresa. Mesmo assim é segura AQUI porque só RESTRINGE: uma linha forjada só tira o prazo de quem a
 * forjou, e nenhum papel tem UPDATE/DELETE em `api_audit_log`, então o rastro de quem teve chave não
 * se apaga. Não use esta leitura para LIBERAR nada.
 *
 * Erro de banco LANÇA (quem chama segue, como em toda leitura desta régua).
 */
async function teveChavePropria(admin: SupabaseClient, orgId: string, provider: string, agora: number): Promise<boolean> {
  const chave = `${orgId}|${provider}`;
  const guardado = memoDaChavePropria.get(chave);
  if (guardado && guardado.ate > agora) return guardado.teve;
  const [{ data: credenciais, error: e1 }, { data: rastro, error: e2 }] = await Promise.all([
    admin.from("ai_provider_credentials").select("id").eq("organization_id", orgId).eq("provider", provider).limit(1),
    admin
      .from("api_audit_log")
      .select("id")
      .eq("organization_id", orgId)
      .in("action", ["ai.credential_created", "ai.credential_deleted"])
      .eq("metadata->>provider", provider)
      .limit(1),
  ]);
  if (e1) throw new Error(`chave própria ilegível: ${e1.code ?? "sem_sqlstate"}`);
  if (e2) throw new Error(`auditoria ilegível: ${e2.code ?? "sem_sqlstate"}`);
  const teve = (credenciais ?? []).length > 0 || (rastro ?? []).length > 0;
  memoDaChavePropria.set(chave, { teve, ate: agora + MEMO_DO_PLANO_MS });
  return teve;
}

async function modelosPagosPelaInstalacao(admin: SupabaseClient, orgId: string, provider: string, agora: number) {
  const chave = `${orgId}|${provider}`;
  const guardado = memoDoPlano.get(chave);
  if (guardado && guardado.ate > agora) return guardado;
  const lista = await modelosLiberados();
  const conjunto = lista.length === 0 ? null : await conjuntoDoPlano(admin, orgId, provider, lista);
  const precos = new Map<string, { entrada: number; saida: number }>();
  if (conjunto !== null) {
    const { data, error } = await admin
      .from("ai_models")
      .select("model_id, input_price_per_million_cents, output_price_per_million_cents")
      .eq("provider", provider);
    if (error) throw new Error(`catálogo de modelos ilegível: ${error.code ?? "sem_sqlstate"}`);
    for (const m of data ?? []) {
      if (m.input_price_per_million_cents === null || m.output_price_per_million_cents === null) continue;
      const entrada = Number(m.input_price_per_million_cents);
      const saida = Number(m.output_price_per_million_cents);
      if (Number.isFinite(entrada) && Number.isFinite(saida)) precos.set(idDoModelo(provider, String(m.model_id)), { entrada, saida });
    }
  }
  const plano = { conjunto, precos };
  memoDoPlano.set(chave, { ...plano, ate: agora + MEMO_DO_PLANO_MS });
  return plano;
}

/**
 * O econômico não custa mais que o modelo mais caro que o plano já paga neste provedor, NA ENTRADA
 * E NA SAÍDA? Só a entrada deixaria passar modelo de entrada barata e saída cara. Sem os dois
 * preços no catálogo, não cabe.
 */
function economicoCabeNoPlano(plano: PlanoNaExecucao, modelo: string): boolean {
  const preco = plano.precos.get(modelo);
  if (preco === undefined || plano.conjunto === null) return false;
  let tetoDeEntrada = -1;
  let tetoDeSaida = -1;
  for (const m of plano.conjunto) {
    const p = plano.precos.get(m);
    if (p === undefined) continue;
    tetoDeEntrada = Math.max(tetoDeEntrada, p.entrada);
    tetoDeSaida = Math.max(tetoDeSaida, p.saida);
  }
  return preco.entrada <= tetoDeEntrada && preco.saida <= tetoDeSaida;
}

async function atendiaAntesDoCorte(admin: SupabaseClient, orgId: string, provider: string, model: string): Promise<boolean> {
  const chave = `${orgId}|${provider}|${model}`;
  const guardado = memoDoHistorico.get(chave);
  if (guardado !== undefined) return guardado;
  const { data, error } = await admin
    .from("llm_calls")
    .select("id")
    .eq("organization_id", orgId)
    .eq("provider", provider)
    .eq("model", model)
    .eq("status", "ok")
    .lt("created_at", CORTE_DO_HISTORICO)
    // Só a linha que o próprio servidor gravou ao chamar: a cópia de registros antigos de outra
    // tabela traz a data de lá, e essa data não é prova de nada.
    .is("legacy_invocation_id", null)
    .limit(1);
  if (error) throw new Error(`histórico de chamadas ilegível: ${error.code ?? "sem_sqlstate"}`);
  const atendia = (data ?? []).length > 0;
  memoDoHistorico.set(chave, atendia);
  return atendia;
}

/**
 * A chamada vai sair com a chave da INSTALAÇÃO (quem chama já sabe disso, e que a cobrança está
 * ligada): o modelo é do plano desta empresa?
 *
 * `seguir`: origem do produto, empresa isenta, lista vazia ou modelo incluído. `avisar`: fora do
 * plano, mas a empresa já atendia com ele antes do corte e o prazo não venceu (a chamada segue).
 * `recusar`: todo o resto. A chave da empresa nem chega aqui: com ela, quem paga é a empresa.
 *
 * NUNCA LANÇA. Erro de leitura devolve `seguir` com a causa, para quem chama logar: derrubar o
 * atendimento de todas as empresas por uma leitura falha é o pior desfecho, o mesmo lado que o
 * teto do plano escolheu.
 */
export async function modeloDoPlanoNaExecucao(
  admin: SupabaseClient,
  e: {
    orgId: string;
    provider: string;
    model: string;
    origem: string;
    agora: Date;
    /**
     * A empresa ESCOLHEU a própria chave para esta chamada, e a carregada foi a da instalação (a
     * escolhida não serve). Recusa já, sem olhar histórico: com chave escolhida, o combinado sempre
     * foi a empresa pagar (decisão de 30/12).
     */
    credencialPedida?: boolean;
  },
): Promise<ModeloNaExecucao> {
  if (ESCOLHIDAS_PELO_PRODUTO.has(e.origem)) return { acao: "seguir" };
  const modelo = idDoModelo(e.provider, e.model);
  try {
    const plano = await modelosPagosPelaInstalacao(admin, e.orgId, e.provider, e.agora.getTime());
    if (plano.conjunto === null || plano.conjunto.has(modelo)) return { acao: "seguir" };
    if (e.origem === "economico_do_provedor" && economicoCabeNoPlano(plano, modelo)) return { acao: "seguir" };
    if (e.credencialPedida === true) return { acao: "recusar", modelo };
    if (e.agora.getTime() >= Date.parse(RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE)) return { acao: "recusar", modelo };
    const atendia =
      (await atendiaAntesDoCorte(admin, e.orgId, e.provider, e.model)) &&
      !(await teveChavePropria(admin, e.orgId, e.provider, e.agora.getTime()));
    return { acao: atendia ? "avisar" : "recusar", modelo };
  } catch (erro) {
    return { acao: "seguir", indisponivel: erro instanceof Error ? erro.message : String(erro) };
  }
}

export interface ModelosDaVersao {
  provider: string;
  model: string;
  credential_id: string | null;
  operator_enabled?: boolean | null;
  operator_model?: string | null;
}

/** Os dois modelos que uma versão gasta: o que conversa e o do operador, quando ligado e diferente. */
function modelosGastos(v: ModelosDaVersao): string[] {
  return [v.model, ...(v.operator_enabled && v.operator_model ? [v.operator_model] : [])].map((m) => idDoModelo(v.provider, m));
}

/** Publicar ou testar esta versão põe a chave da instalação para pagar um modelo fora do plano? */
export async function versaoForaDoPlano(admin: SupabaseClient, orgId: string, agentId: string, versao: ModelosDaVersao): Promise<boolean> {
  // Sem limite só quando a chave que vai ser CARREGADA é da empresa: uma escolhida que não serve
  // (desativada, não conferida, de outro provedor) não paga nada, e a conta cairia na instalação.
  // E com a escolhida quebrada o motor vai direto à chave da instalação, sem tentar outra da empresa.
  // Sem lista ou com a cobrança desligada, nada mais é lido (o custo de antes, quase toda instalação).
  const lista = await listaEmVigor(admin);
  if (lista === null) return false;
  if (versao.credential_id !== null && (await temChavePropria(admin, orgId, versao.provider, versao.credential_id))) return false;
  const liberados =
    versao.credential_id !== null
      ? (await temAssinatura(admin, orgId)) ? await conjuntoDaEmpresa(admin, orgId, versao.provider, lista) : null
      : await modelosDoPlano(admin, orgId, versao.provider);
  if (liberados === null) return false;
  const fora = modelosGastos(versao).filter((m) => !liberados.has(m));
  if (fora.length === 0) return false;
  // Quem já atende com o modelo continua podendo mudar as instruções.
  const { data: agente } = await admin
    .from("ai_agents").select("published_version_id").eq("organization_id", orgId).eq("id", agentId).maybeSingle();
  if (!agente?.published_version_id) return true;
  const { data: noAr } = await admin
    .from("ai_agent_versions")
    .select("provider,model,credential_id,operator_enabled,operator_model")
    .eq("organization_id", orgId)
    .eq("id", agente.published_version_id)
    .maybeSingle();
  const atuais = noAr && noAr.credential_id === null ? modelosGastos(noAr as ModelosDaVersao) : [];
  return fora.some((m) => !atuais.includes(m));
}

/** Os dois títulos, no idioma da organização: a dedup é pelo título aberto. */
export function tituloDoModeloForaDoPlano(degrau: "avisar" | "recusar", modelo: string, idioma: Idioma): string {
  return degrau === "recusar"
    ? preencher(traduzir("A IA não respondeu com o modelo {modelo}: ele não está incluído no plano desta empresa", idioma), { modelo })
    : preencher(traduzir("A IA vai deixar de usar o modelo {modelo} pela chave da instalação em {data}", idioma), {
        modelo,
        data: prazoLegivel(RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE),
      });
}

/** O corpo: o ponto, o modelo e as três saídas. Nunca cita chave nem por onde a chave veio. */
export function corpoDoModeloForaDoPlano(d: { provider: string; modelo: string; degrau: "avisar" | "recusar"; idioma: Idioma }): string {
  const corpo = preencher(
    traduzir(
      "O agente de IA desta empresa está configurado com o modelo {modelo}, que não faz parte do plano dela. Fora do plano, um modelo só roda com a chave da própria empresa. Para voltar a responder, escolha um dos modelos incluídos em Agente de IA › Provedores, ou cadastre e valide a chave de {provedor} em IA › Credenciais. Se a empresa precisa deste modelo pela instalação, peça a quem administra o servidor para liberá-lo no plano dela.",
      d.idioma,
    ),
    // Sem o nome do ponto: a primeira chamada recusada costuma ser uma checagem interna do turno
    // (estágio, manipulação), e quem lê precisa ajustar o AGENTE e o modelo, não a checagem.
    { modelo: d.modelo, provedor: d.provider },
  );
  if (d.degrau === "recusar") return corpo;
  const ate = preencher(traduzir("Até {data} ele segue respondendo.", d.idioma), {
    data: prazoLegivel(RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE),
  });
  return `${ate} ${corpo}`;
}

/**
 * O aviso na Central, para quem administra a empresa. `kind='other'` sem referência, como o do
 * endereço próprio: `budget_exceeded` tem índice único por (org, kind), e este aviso calaria o do
 * orçamento (ou seria calado por ele). Dedup pelo título aberto: uma rajada de conversas vira UM
 * aviso por modelo. NUNCA LANÇA: o aviso não pode mudar a decisão.
 */
export async function avisarModeloForaDoPlano(
  admin: SupabaseClient,
  d: {
    orgId: string;
    purpose: string;
    provider: string;
    modelo: string;
    degrau: "avisar" | "recusar";
    log?: { warn: (msg: string, campos?: Record<string, unknown>) => void };
  },
): Promise<void> {
  try {
    const idioma = await idiomaDoAviso(admin, d.orgId);
    const title = tituloDoModeloForaDoPlano(d.degrau, d.modelo, idioma);
    const { data: aberto, error } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", d.orgId)
      .eq("kind", "other")
      .eq("title", title)
      .eq("status", "open")
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.code ?? "sem_sqlstate");
    if (aberto) return;
    const { error: erroDoInsert } = await admin.from("agent_inbox_items").insert({
      organization_id: d.orgId,
      kind: "other",
      severity: "critical",
      title,
      body: corpoDoModeloForaDoPlano({ ...d, idioma }),
    });
    if (erroDoInsert) throw new Error(erroDoInsert.code ?? "sem_sqlstate");
  } catch (erro) {
    d.log?.warn("ia: o aviso do modelo fora do plano não abriu — a decisão segue", {
      organization_id: d.orgId,
      purpose: d.purpose,
      causa: erro instanceof Error ? erro.message : String(erro),
    });
  }
}

/**
 * Para quem fala com o provedor FORA do gate, com a chave da instalação e um modelo da empresa (a
 * sugestão de funil do onboarding, o clima pelo padrão da empresa): a mesma régua e o mesmo aviso,
 * mas sem recusa antes do prazo — são a parte menor do custo, e mudar de repente uma tela de
 * primeiro uso ou a nota de clima no dia da atualização seria pior. `true` = não chamar o modelo.
 * NUNCA LANÇA.
 */
export async function modeloForaDoPlanoForaDoGate(
  admin: SupabaseClient,
  e: { orgId: string; purpose: string; provider: string; model: string; origem: OrigemDaEscolha; agora?: Date },
  log?: { warn: (msg: string, campos?: Record<string, unknown>) => void },
): Promise<boolean> {
  try {
    if (!(await moduloLigadoComMemo(admin, "cobranca"))) return false;
  } catch {
    return false;
  }
  const agora = e.agora ?? new Date();
  const v = await modeloDoPlanoNaExecucao(admin, { ...e, agora });
  if (v.acao === "seguir") {
    if (v.indisponivel) log?.warn("ia: modelos do plano não puderam ser lidos — a chamada SEGUE sem a régua", { organization_id: e.orgId, causa: v.indisponivel });
    return false;
  }
  const venceu = agora.getTime() >= Date.parse(RECUSA_DO_MODELO_FORA_DO_PLANO_A_PARTIR_DE);
  await avisarModeloForaDoPlano(admin, { orgId: e.orgId, purpose: e.purpose, provider: e.provider, modelo: v.modelo, degrau: venceu ? "recusar" : "avisar", ...(log ? { log } : {}) });
  return venceu;
}

/**
 * O modelo do roteador de intenção (`ai_routers.config.classifier_model`) é escolha da EMPRESA,
 * com ou sem provedor (sem ele, vale o provedor padrão dela): passa pela mesma régua da troca.
 * Regravar o que já valia não é troca. Erro de banco LANÇA, como nas outras portas.
 */
export async function classificadorDoRoteadorForaDoPlano(
  admin: SupabaseClient,
  orgId: string,
  config: Readonly<Record<string, unknown>> | null | undefined,
  atual?: Readonly<Record<string, unknown>> | null,
): Promise<boolean> {
  const texto = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v : null);
  const model = texto(config?.classifier_model);
  if (model === null) return false;
  const escolhido = texto(config?.classifier_provider);
  if (atual && texto(atual.classifier_model) === model && texto(atual.classifier_provider) === escolhido) return false;
  let provider = escolhido;
  if (provider === null) {
    const { data: org, error } = await admin.from("organizations").select("settings").eq("id", orgId).maybeSingle();
    if (error) throw new Error(`empresa ilegível: ${error.code ?? "sem_sqlstate"}`);
    provider = texto((org?.settings as { llm?: { provider?: unknown } } | null)?.llm?.provider);
    if (provider === null) return false;
  }
  const liberados = await modelosDoPlano(admin, orgId, provider);
  return liberados !== null && !liberados.has(idDoModelo(provider, model));
}
