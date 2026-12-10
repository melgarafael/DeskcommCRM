/**
 * O AVISO NA CENTRAL QUANDO A BUSCA DE FERRAMENTAS VOLTA VAZIA (#484, caminho 3).
 *
 * ─── O que já existia, e o que faltava ──────────────────────────────────────
 *
 * Caminho 1 (PR #1182): o vazio DECLARADO por uma tool parou de ser auditado
 * como sucesso (`success: false`, `desfecho: "sem_resultado"`), e o painel
 * deixou de dizer "0 falhas" enquanto o agente respondia "não temos" a todo
 * cliente. Caminho 2 (PR #2875): o termo buscado subiu para `metadata.termo` e
 * a leitura `fn_agent_tool_usage_por_termo` passou a agrupar por termo.
 *
 * Faltava o laço FECHAR: os dois caminhos gravam em `api_audit_log`, e quem
 * opera o agente não lê audit log. Sem aviso, "procurou e não achou" continua
 * indistinguível de "não houve uso" para quem não abre o painel — e o defeito
 * que a issue mediu (o dono da loja sem saber que falta cadastrar produto)
 * seguia de pé.
 *
 * ─── As escolhas ────────────────────────────────────────────────────────────
 *
 * `kind = 'other'` + `ref_kind = 'ai_agent'`: os dois JÁ existem no CHECK de
 * `agent_inbox_items` e nas políticas de destino da Central
 * (`POLITICAS_DE_AVISO.other`, `REFERENCIAS_DE_AVISO.ai_agent`) — sem migration,
 * sem tabela nova, e o botão do aviso leva à tela do agente, onde mora o painel
 * com os termos e o cadastro que resolve.
 *
 * O TÍTULO carrega o termo e é a CHAVE DA DEDUP: a mesma busca repetida não
 * empilha aviso (o agente busca de novo a cada cliente que pergunta), e termos
 * diferentes são decisões diferentes — cadastrar UM produto, não "revisar a
 * busca".
 *
 * ─── O PISO (revisão do mantenedor, 08/12) ──────────────────────────────────
 *
 * A primeira versão abria o aviso na PRIMEIRA busca vazia de cada termo, e o
 * resultado no dia a dia é ruído: numa loja movimentada a Central enche de
 * avisos que não pedem ação — o próprio corpo do aviso admite que, se a loja
 * não vende o item, "não há o que corrigir". A #484 pede o aviso quando a taxa
 * de "não achei" passa de um PISO. O piso aqui é por termo, na janela:
 *
 *   - o termo é NORMALIZADO antes de virar chave (`normalizarTermoDaBusca`:
 *     minúsculas e espaços colapsados). "Pizza", "pizza" e "  PIZZA " são a
 *     MESMA pergunta do cliente, e o antigo `trim()` fazia três avisos;
 *   - o aviso só abre quando o mesmo termo voltou vazio `LIMIAR_DE_BUSCAS_VAZIAS`
 *     vezes em `JANELA_DO_LIMIAR_EM_DIAS` dias. A contagem é UMA consulta em
 *     `api_audit_log` pelo `metadata.termo` que o caminho 2 já grava, e só roda
 *     no caminho vazio — busca que achou não paga nada;
 *   - a chamada ATUAL entra na conta à parte: `auditMcpToolCall` é `void` e
 *     roda logo antes, então a linha dela pode ainda não existir no banco.
 *     Contar só o que está gravado perderia a busca que dispara o aviso;
 *     somar sem olhar o `requestId` contaria duas vezes quando a linha já
 *     chegou (e o aviso abriria uma busca cedo);
 *   - aviso RESOLVIDO do mesmo termo não reabre dentro da janela: o assunto já
 *     foi atendido (o produto foi cadastrado, ou o dono decidiu que não vende).
 *
 * O agente sai do `requestId` do turno: é o MESMO elo que a leitura de uso usa
 * (`api_audit_log.request_id = ai_agent_runs.id`). Quando o ingresso não é de um
 * run (MCP externo, rota HTTP), não há agente — e o aviso vai sem referência,
 * nunca com a de outra empresa.
 *
 * NUNCA LANÇA: o turno do cliente não pode morrer por causa do aviso que pede
 * atenção. A mesma regra de `aviso-de-destino-recusado.ts` e
 * `aviso-de-etapa.handler.ts`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { AVISO_DE_BUSCA_VAZIA, TEXTOS_BUSCA_DE_FERRAMENTAS } from "@/lib/i18n/busca-de-ferramentas";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import type { Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";

export { AVISO_DE_BUSCA_VAZIA, TEXTOS_BUSCA_DE_FERRAMENTAS };

/**
 * O `requestId` só vira consulta quando tem cara de uuid: `ai_agent_runs.id` é
 * uuid, e um id de outra origem estouraria a consulta (22P02) — o aviso se
 * perderia inteiro por causa do botão.
 */
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Teto do termo no título/corpo do aviso — busca colada não vira parágrafo. */
const TETO_DO_TERMO = 120;

/**
 * O PISO: quantas buscas vazias do MESMO termo, dentro da janela, pedem aviso.
 *
 * Três porque uma é o cliente perguntando e não achando (acontece toda hora,
 * não pede ação) e duas ainda pode ser o mesmo cliente insistindo. O número é
 * constante nomeada de propósito: quem quiser ajustar a régua mexe aqui e no
 * teste, não no meio da função.
 */
export const LIMIAR_DE_BUSCAS_VAZIAS = 3;

/**
 * A JANELA do piso, em dias: "não achei" de semana passada não fala do cadastro
 * de hoje, e um aviso antigo não deve contaminar a decisão de agora.
 */
export const JANELA_DO_LIMIAR_EM_DIAS = 7;

const DIA_EM_MS = 24 * 60 * 60 * 1000;

/**
 * A CHAVE ÚNICA do termo: título do aviso, contagem e dedup comparam SEMPRE por
 * aqui. Minúsculas porque "Pizza" e "pizza" são a mesma pergunta do cliente;
 * espaços colapsados porque "pizza  grande" e "pizza grande" também.
 *
 * Não dobra acento de propósito: a régua do repo para busca sem acento é a
 * coluna do banco (`contacts.busca_sem_acento`), e trazer meia-régua para cá
 * faria duas verdades sobre o mesmo termo.
 */
export function normalizarTermoDaBusca(termo: string): string {
  return termo.trim().toLowerCase().replace(/\s+/g, " ");
}

export interface BuscaVaziaAVisar {
  termo: string;
}

/**
 * A régua do aviso, separada do I/O: vazio DECLARADO e COM termo.
 *
 * - `motivoDoVazio === null` é vazio que é RESPOSTA (contato sem pedidos, agenda
 *   vazia na janela): não é defeito e não vira aviso.
 * - Sem termo não há o que nomear: "a busca não achou" sem assunto não pede
 *   decisão nenhuma, e o painel já conta a falha por capacidade.
 */
export function buscaVaziaAVisar(entrada: {
  motivoDoVazio: string | null;
  termo: string | null | undefined;
}): BuscaVaziaAVisar | null {
  if (entrada.motivoDoVazio === null) return null;
  const termo = normalizarTermoDaBusca(entrada.termo ?? "");
  return termo.length > 0 ? { termo } : null;
}

/** Título do aviso — é ele que a dedup compara, já traduzido. */
export function tituloDoAvisoDeBuscaVazia(termo: string, idioma: Idioma): string {
  return preencher(traduzir(AVISO_DE_BUSCA_VAZIA.titulo, idioma), { termo });
}

/** Corpo do aviso: o termo, a capacidade e o que fazer a seguir. */
export function corpoDoAvisoDeBuscaVazia(entrada: {
  termo: string;
  capacidade?: string | null;
  idioma: Idioma;
}): string {
  const capacidade =
    entrada.capacidade?.trim() ||
    traduzir(AVISO_DE_BUSCA_VAZIA.capacidadeDesconhecida, entrada.idioma);
  return preencher(traduzir(AVISO_DE_BUSCA_VAZIA.corpo, entrada.idioma), {
    termo: entrada.termo,
    capacidade,
  });
}

export interface EntradaDoAvisoDeBuscaVazia {
  organizationId: string;
  /** O id do run do turno — o mesmo elo do audit e da leitura de uso. */
  requestId: string;
  toolName: string;
  /** Rótulo humano da capacidade (`catalogEntry(name)?.rotulo`), quando houver. */
  capacidade?: string | null;
  termo: string;
}

/**
 * Abre o aviso quando o termo já repetiu o vazio até o piso, e diz se gravou.
 *
 * Custo: UMA consulta em `api_audit_log` no caminho vazio — e é a única quando a
 * busca ainda não repetiu o bastante. Idioma, dedup e agente só são lidos quando
 * o aviso vai mesmo ser decidido. Falha de banco volta `false` e vira
 * `logger.warn` — nunca exceção.
 */
export async function abreAvisoDeBuscaVazia(
  admin: SupabaseClient,
  entrada: EntradaDoAvisoDeBuscaVazia,
): Promise<boolean> {
  try {
    // O termo é texto do cliente: o título tem teto para não virar um parágrafo
    // colado na busca (e para a dedup comparar sempre a mesma chave). Ele já é
    // gravado por inteiro em `api_audit_log.metadata.termo` (caminho 2).
    const termo = normalizarTermoDaBusca(entrada.termo).slice(0, TETO_DO_TERMO);
    if (termo.length === 0) return false;

    const desde = new Date(Date.now() - JANELA_DO_LIMIAR_EM_DIAS * DIA_EM_MS);

    // O PISO, antes de qualquer outra leitura: abaixo dele não há aviso a abrir,
    // e o caminho comum (a primeira busca de um termo) custa uma consulta só.
    const buscasVazias = await buscasVaziasNaJanela(admin, {
      organizationId: entrada.organizationId,
      requestId: entrada.requestId,
      termo,
      desde,
    });
    if (buscasVazias < LIMIAR_DE_BUSCAS_VAZIAS) return false;

    const idioma = await idiomaDoAviso(admin, entrada.organizationId);
    const titulo = tituloDoAvisoDeBuscaVazia(termo, idioma);

    // Uma consulta responde as duas perguntas da dedup: já está aberto? já foi
    // resolvido dentro da janela? `ack` (alguém viu e não resolveu) não bloqueia.
    const { data: existentes, error: erroDaBusca } = await admin
      .from("agent_inbox_items")
      .select("id, status, created_at")
      .eq("organization_id", entrada.organizationId)
      .eq("kind", "other")
      .eq("title", titulo)
      .in("status", ["open", "resolved"]);
    if (erroDaBusca) throw new Error(`busca de aviso existente: ${erroDaBusca.message}`);

    const avisos = (existentes ?? []) as Array<{
      status?: string | null;
      created_at?: string | null;
    }>;
    // Aberto para o mesmo termo: o aviso já está lá, quem opera decide.
    if (avisos.some((aviso) => aviso.status === "open")) return false;
    // Resolvido dentro da janela: o assunto já foi atendido (o produto entrou no
    // cadastro, ou o dono decidiu que não vende). Reabrir seria devolver ao
    // operador o que ele já fechou.
    if (
      avisos.some((aviso) => aviso.status === "resolved" && dentroDaJanela(aviso.created_at, desde))
    ) {
      return false;
    }

    const agenteId = await agenteDoRun(admin, entrada);

    const { error: erroDoInsert } = await admin.from("agent_inbox_items").insert({
      organization_id: entrada.organizationId,
      kind: "other",
      severity: "warn",
      title: titulo,
      body: corpoDoAvisoDeBuscaVazia({
        termo,
        capacidade: entrada.capacidade ?? null,
        idioma,
      }),
      ...(agenteId === null ? {} : { ref_kind: "ai_agent", ref_id: agenteId }),
    });
    if (erroDoInsert) throw new Error(`aviso não entrou na Central: ${erroDoInsert.message}`);
    return true;
  } catch (err) {
    logger.warn("[busca-vazia] não abri o aviso na Central", {
      organizationId: entrada.organizationId,
      toolName: entrada.toolName,
      termo: entrada.termo.slice(0, 120),
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
    return false;
  }
}

/** `created_at` do aviso está dentro da janela do piso? Data ilegível conta como fora. */
function dentroDaJanela(criadoEm: string | null | undefined, desde: Date): boolean {
  if (!criadoEm) return false;
  const instante = Date.parse(criadoEm);
  return Number.isFinite(instante) && instante >= desde.getTime();
}

/** No `like`/`ilike` do PostgREST, `%` e `_` são curinga — o termo é texto do cliente. */
function escaparNoIlike(palavra: string): string {
  return palavra.replace(/[%_\\]/g, "\\$&");
}

/**
 * Quantas vezes ESTE termo voltou vazio na janela — contando a chamada atual.
 *
 * Uma consulta só, e o mais estreita possível: o banco filtra por organização,
 * desfecho declarado e pelo termo (em pedaços entre `%`, para o `ilike` pegar
 * variação de caixa e de espaço), e a IGUALDADE é decidida aqui, sobre o termo
 * normalizado. O `ilike` sozinho é peneira larga — "pizza" casaria "pizza
 * grande" —, e contar por ele somaria termos diferentes no mesmo piso.
 *
 * A chamada ATUAL entra à parte por dois motivos opostos: `auditMcpToolCall` é
 * `void` e roda logo antes, então a linha dela pode ainda não existir (contar só
 * o gravado perderia a busca que dispara o aviso); e, quando ela já chegou, o
 * `requestId` a descarta da contagem do banco para não somar duas vezes.
 */
async function buscasVaziasNaJanela(
  admin: SupabaseClient,
  entrada: { organizationId: string; requestId: string; termo: string; desde: Date },
): Promise<number> {
  const padrao = `%${entrada.termo.split(" ").map(escaparNoIlike).join("%")}%`;

  const { data, error } = await admin
    .from("api_audit_log")
    .select("request_id, termo:metadata->>termo")
    .eq("organization_id", entrada.organizationId)
    .eq("action", "mcp.tool_called")
    .eq("metadata->>desfecho", "sem_resultado")
    .gte("created_at", entrada.desde.toISOString())
    .ilike("metadata->>termo", padrao);
  if (error) throw new Error(`contagem de buscas vazias: ${error.message}`);

  const linhas = (data ?? []) as Array<{ request_id?: string | null; termo?: string | null }>;
  const anteriores = linhas.filter(
    (linha) =>
      linha.request_id !== entrada.requestId &&
      normalizarTermoDaBusca(linha.termo ?? "") === entrada.termo,
  ).length;

  return anteriores + 1;
}

/**
 * O agente do run que fez a busca — escopado pela organização do turno.
 *
 * Leitura que falha não derruba o aviso: sem agente ele nasce sem botão, e o
 * corpo continua dizendo o que fazer. O que NÃO se faz é herdar referência de
 * outra empresa por causa de um id repetido entre tenants.
 */
async function agenteDoRun(
  admin: SupabaseClient,
  entrada: EntradaDoAvisoDeBuscaVazia,
): Promise<string | null> {
  if (!UUID_RX.test(entrada.requestId)) return null;
  try {
    const { data } = await admin
      .from("ai_agent_runs")
      .select("agent_id")
      .eq("id", entrada.requestId)
      .eq("organization_id", entrada.organizationId)
      .maybeSingle();
    const agente = (data as { agent_id?: string | null } | null)?.agent_id;
    return typeof agente === "string" && UUID_RX.test(agente) ? agente : null;
  } catch {
    return null;
  }
}
