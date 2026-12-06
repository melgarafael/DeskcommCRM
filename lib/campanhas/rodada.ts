/**
 * Uma RODADA de campanha: no máximo um envio por NÚMERO, e só se o ritmo
 * permitir.
 *
 * ═══ Por que um por número, e não um lote ═══
 *
 * O ritmo é o produto. Quem dispara 500 de uma vez queima o número, e número
 * queimado não volta em dias — volta em semanas de warm-up, com o cliente sem
 * canal. A rodada pergunta ao motor de pacing (o MESMO do agente, não um espelho)
 * se pode enviar AGORA, envia um, registra no `pacing_ledger`, e acabou. A
 * cadência real é a do cron × a do throttle, o que for mais lento.
 *
 * Um por NÚMERO e não um por instalação: duas conexões diferentes não disputam
 * ritmo entre si — o `pacing_ledger` é por `channel_session_id` —, e serializar
 * tudo faria a campanha de um cliente esperar a do outro.
 *
 * ═══ Por que o motor de pacing do AGENTE ═══
 *
 * `lib/automation/throttle.ts` espaça por um `Map` de módulo (não sobrevive a
 * restart nem a dois processos) e o cap diário dele lê `channel_session_warmup`,
 * tabela sem escritor — o ramo nunca dispara (medido; está escrito no cabeçalho
 * de lá). Campanha é exatamente o caso que estoura número: precisa do contador
 * real (`pacing_ledger`) e do mesmo lock por número que a cadeia de envio usa,
 * para campanha e agente não furarem o ritmo um do outro.
 *
 * ═══ Por que a rodada vazia não audita ═══
 *
 * Regra do `CLAUDE.md`: rodada de cron que não fez nada NÃO é mutação. Numa
 * instalação sem campanha rodando, auditar cada tique encheria o audit log — foi
 * o achado 17 do mapa de jornadas (95% do audit log de uma VPS era batida de
 * cron vazia).
 *
 * Nunca lança para o cron: uma campanha quebrada não pode derrubar a rodada.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { decidePacing, dayStartInTz } from "@/lib/agent-engine/pacing/engine";
import { loadChannelKnobs, loadPacingState, recordSend } from "@/lib/agent-engine/pacing/store";
import { beginServiceAtOrigin } from "@/lib/atendimento/origem";
import { canalTemRiscoDeBanimento } from "@/lib/channels/capabilities";
import {
  codigoDaPlataforma,
  ehLimiteDeVelocidade,
  falhaDoEnvioInteiro,
  fraseDaFalha,
} from "@/lib/channels/erro-da-plataforma";
import { logger } from "@/lib/logger";
import { OrgNaoOperanteError, STATUS_OPERANTE, ehOperante, statusDaOrgEmbutida } from "@/lib/organizacao/operante";

import { baloesDaCampanha, enviarEmBaloes, pausaEntreBaloes } from "./baloes";
import { motivoParaExcluir, recusouMarketing, statusDaSaida } from "./elegibilidade";
import { estadoDeEnvio } from "./estado-de-envio";
import { hashDoEndereco } from "./exclusoes";
import {
  conteudoDeEnvioDaCampanha,
  lerMidiaDaCampanha,
  prepararMidiaDaCampanha,
} from "./midia";
import type { ConteudoDoEnvio } from "./modelo";
import { renderizar } from "./renderizador";
import { RAJADA, rodarEmRajada } from "./rajada";
import { rodarCampanhaEmTransmissao } from "./transmissao";
import { escolherNumero, poolDaCampanha, type NumeroDisponivel } from "./rodizio";
import { podeMandarAgora, proximaTentativa, type RitmoDaCampanha } from "./ritmo";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { getWahaClient } from "@/lib/waha/client";
import { numeroTemWhatsapp, resolveCanonicalCusChatId } from "@/lib/waha/resolve-contact-whatsapp-id";
import { numeroDevePausar, tempoDigitando, variarAbertura } from "./anti-ban";
import { decidirInbox, intervaloSorteado, lerMetas, resolverSpintax } from "./multi-inbox";
import { TEXTO_DA_EXCLUSAO } from "./tipos";

export interface ResultadoDaRodada {
  /** Mensagens que saíram de fato. */
  enviadas: number;
  /** Destinatários marcados como excluídos nesta rodada (veto revalidado). */
  pulados: number;
  /** Campanhas que terminaram. */
  concluidas: number;
  /** Campanhas agendadas que viraram `running` porque a hora chegou. */
  promovidas: number;
  detalhe: string;
}

const VAZIA: ResultadoDaRodada = {
  enviadas: 0,
  pulados: 0,
  concluidas: 0,
  promovidas: 0,
  detalhe: "nada_a_fazer",
};

/** Teto de números atendidos por rodada — a rodada é de um minuto, não de um dia. */
export const NUMEROS_POR_RODADA = 10;

/**
 * Campanhas por PÁGINA da varredura — o mesmo 3× o teto de números que a janela
 * única lia de uma vez. O que muda (#4495) é que a página deixou de ser a
 * varredura inteira: quem não ocupa número não pode consumir a vez de quem vem
 * depois.
 */
export const CAMPANHAS_POR_PAGINA = NUMEROS_POR_RODADA * 3;

/**
 * Orçamento de varredura: páginas lidas por rodada, no máximo, quando as
 * anteriores não preenchem o teto de números. Cada campanha lida custa as
 * leituras dela (ritmo, fila) — sem este teto, uma instalação com centenas de
 * campanhas paradas no próprio ritmo transformaria o tique de um minuto numa
 * varredura sem fim, e o custo cairia justamente em quem tem fila grande.
 *
 * 10 × 30 = 300 campanhas por tique. Saúde normal nem chega à segunda página
 * (a primeira preenche os 10 números e a rodada sai); quem chega ao teto ganha
 * `varredura:orcamento` no detalhe, para o operador saber que a fila foi lida
 * até o limite — e não que acabou.
 */
export const PAGINAS_POR_RODADA = 10;

/**
 * O CURSOR ENTRE TIQUES (#4495, a segunda metade).
 *
 * O orçamento de páginas é o custo máximo de UM tique; sem memória, ele também
 * é o fim da fila para quem está depois dele: a varredura recomeçava sempre na
 * campanha mais antiga, então a 301ª (com 300 paradas no próprio ritmo) não era
 * lida em tique nenhum — o mesmo defeito da janela de 30, só 10× mais longe.
 *
 * Quem para no orçamento grava aqui o cursor `(started_at, id)` da última linha
 * lida, e o tique seguinte continua dali. Quem para por qualquer outro motivo —
 * fim da lista (página vazia), teto de números preenchido — APAGA o cursor, e o
 * tique seguinte volta a começar pela mais antiga: a antiguidade manda sempre
 * que há número para atender, e a rotação só existe enquanto a janela inteira
 * está parada no ritmo dela. A volta completa em `ceil(campanhas / 300)` tiques.
 *
 * A tabela é a `watchdog_cursors` — cursor durável de plataforma, par
 * (`timestamptz`, `uuid`), RLS sem policy (só service role), que este repo já
 * tem e nenhum TS consumia. Duas colunas de cursor não pagam uma tabela nova; a
 * chave `consumer` é que separa quem escreve. Falha de leitura ou de escrita é
 * ABERTA: a varredura recomeça pela mais antiga (o comportamento anterior) em
 * vez de a rodada inteira cair.
 */
const CONSUMIDOR_DO_CURSOR = "campanha:rodada";
/** `epoch` + uuid zero = "começa do início": é o default da tabela e o que se grava ao fechar a volta. */
const CURSOR_DO_COMECO = "1970-01-01T00:00:00.000Z";
const ID_DO_COMECO = "00000000-0000-0000-0000-000000000000";

interface CursorDaVarredura {
  startedAt: string;
  id: string;
}

/** Teto de agendadas promovidas por rodada: a sobra vira `running` no minuto seguinte. */
const PROMOVIDAS_POR_RODADA = 100;

interface CampanhaRow {
  id: string;
  organization_id: string;
  /** O número PRINCIPAL. O pool efetivo inclui os vinculados (migration 0377). */
  channel_session_id: string;
  name: string;
  message_body: string | null;
  content_version: number;
  intervalo_segundos: number | null;
  janela_inicio_hora: number | null;
  janela_fim_hora: number | null;
  teto_diario: number | null;
  teto_horario: number | null;
  /** Migration 0710: `template` = modelo aprovado pelo número oficial. */
  message_mode: string;
  provider_template_name: string | null;
  provider_template_language: string | null;
  /** Migration 0711: `rapida` = rajada na rodada (só com modelo); `gradual` = uma por rodada. */
  velocidade: string;
  /** Migration 0712: com `velocidade = transmissao`, as origens das variáveis e o id no provedor. */
  provider_template_variables: unknown;
  provider_broadcast_id: string | null;
  /** Migration 0765: texto sai em balões, um por parágrafo. Modelo nunca se divide. */
  split_messages: boolean;
  /** #5310: a mídia da campanha por QR — referência no Storage, nunca o arquivo. */
  midia_storage_path: string | null;
  midia_media_mime: string | null;
  midia_media_size_bytes: number | null;
  /** Multi-inbox (migration 9658): meta por número, intervalo sorteado, sem janela. */
  metas_por_inbox: unknown;
  intervalo_min_segundos: number | null;
  intervalo_max_segundos: number | null;
  sem_janela: boolean;
  started_at: string | null;
  paused_at: string | null;
}

const COLUNAS_DA_CAMPANHA =
  "id, organization_id, channel_session_id, name, message_body, content_version, " +
  "intervalo_segundos, janela_inicio_hora, janela_fim_hora, teto_diario, teto_horario, " +
  "message_mode, provider_template_name, provider_template_language, velocidade, started_at, paused_at, " +
  "provider_template_variables, provider_broadcast_id, split_messages, " +
  "midia_storage_path, midia_media_mime, midia_media_size_bytes, " +
  "metas_por_inbox, intervalo_min_segundos, intervalo_max_segundos, sem_janela";

/**
 * O status da organização embutido com `!inner` no `select`, e filtrado na
 * própria consulta (`organizations.status`): o corte sai no banco, ANTES do
 * `limit`. Filtrar só em memória deixaria a campanha da org parada ocupar a
 * janela — ela nunca conclui, e a ordem por `started_at` a mantém no topo. Nunca
 * se trafega a lista de ids das paradas numa `in (...)` da URL: ela cresce sem
 * teto e corta em `max_rows` sem aviso (issue #2015).
 */
const COLUNAS_DA_CAMPANHA_COM_EMBED = `${COLUNAS_DA_CAMPANHA}, organizations:organization_id!inner(status)`;

/** De onde a varredura deste tique começa. `null` = da campanha mais antiga. */
async function lerCursorDaVarredura(admin: SupabaseClient): Promise<CursorDaVarredura | null> {
  const { data, error } = await admin
    .from("watchdog_cursors")
    .select("last_created_at, last_event_id")
    .eq("consumer", CONSUMIDOR_DO_CURSOR)
    .maybeSingle();
  if (error) {
    logger.warn("[campanha] cursor da varredura não pôde ser lido; varrendo desde a mais antiga", {
      motivo: error.message,
    });
    return null;
  }
  const linha = data as { last_created_at?: string | null; last_event_id?: string | null } | null;
  if (!linha?.last_created_at || !linha.last_event_id) return null;
  // `epoch` é o "começa do início": default da coluna e o que se grava ao fechar
  // a volta. Comparar por data, e não por string: o PostgREST devolve o fuso
  // como `+00:00` e o default do schema pode vir sem o `.000`.
  if (new Date(linha.last_created_at).getTime() <= 0) return null;
  return { startedAt: linha.last_created_at, id: linha.last_event_id };
}

/** Grava (ou apaga, com `null`) o cursor entre tiques. Nunca lança: é memória, não efeito. */
async function gravarCursorDaVarredura(
  admin: SupabaseClient,
  cursor: CursorDaVarredura | null,
): Promise<void> {
  const { error } = await admin.from("watchdog_cursors").upsert(
    {
      consumer: CONSUMIDOR_DO_CURSOR,
      last_created_at: cursor?.startedAt ?? CURSOR_DO_COMECO,
      last_event_id: cursor?.id ?? ID_DO_COMECO,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "consumer" },
  );
  if (error) {
    logger.warn("[campanha] cursor da varredura não pôde ser gravado; o próximo tique recomeça do início", {
      motivo: error.message,
    });
  }
}

export async function rodarUmaRodadaDeCampanha(
  admin: SupabaseClient,
  agora: Date = new Date(),
): Promise<ResultadoDaRodada> {
  // Organização que não OPERA (suspensa, redigida ou arquivada) não dispara
  // campanha: disparo em massa custa ao dono da instalação e sai para fora. A
  // régua é a única do produto, `lib/organizacao/operante.ts`. O comentário que
  // morava aqui dizia que `= 'suspended'` era "a mesma decisão da fila do
  // agente"; a fila nunca filtrou status (o `CLAIM_SQL` de
  // `lib/agent-engine/queue/queue.ts` não olha `organizations`), e quem fecha a
  // fila é `fn_suspender_organizacao`, que falha os jobs pendentes.
  const promovidas = await promoverAgendadas(admin, agora);

  // ─── A varredura: PÁGINAS, e não uma janela única (#4495) ───
  //
  // A leitura era `order(started_at asc).limit(30)`, e a decisão `ocupaONumero`
  // vinha DEPOIS do corte. Trinta campanhas paradas no próprio ritmo (teto
  // diário, janela, intervalo) não ocupam número nenhum — mas consumiam a janela
  // inteira, e a 31ª não era lida em tique nenhum: nem para despachar, nem para
  // revalidar o contato que pediu bloqueio.
  //
  // A paginação é por CURSOR `(started_at, id)`, não por `range()`: campanha que
  // conclui ou é pausada sai do conjunto DURANTE a varredura, e um deslocamento
  // numérico deslizaria e pularia a seguinte. A varredura para em três lugares:
  // no teto de números (o anti-ban de sempre), na página VAZIA (fim provado) e
  // no orçamento de páginas, que é o custo máximo por tique.
  //
  // O cursor atravessa o TIQUE (ver `CONSUMIDOR_DO_CURSOR`): quem para no
  // orçamento deixa gravado onde parou, e o tique seguinte continua dali em vez
  // de reler as mesmas 300 e nunca chegar à 301ª. Quem para no teto de números
  // ou no fim da lista apaga o cursor, e a próxima rodada volta a começar pela
  // campanha mais antiga.
  const principaisOcupados = new Set<string>();
  const numerosQueFalaram = new Set<string>();
  const total: ResultadoDaRodada = { ...VAZIA, promovidas, detalhe: "" };
  const detalhes: string[] = [];

  const cursorLido = await lerCursorDaVarredura(admin);
  let cursor: CursorDaVarredura | null = cursorLido;
  let paginas = 0;
  let ultimaPaginaCheia = false;

  while (paginas < PAGINAS_POR_RODADA) {
    let consulta = admin
      .from("campaigns")
      .select(COLUNAS_DA_CAMPANHA_COM_EMBED)
      .eq("status", "running")
      .eq("organizations.status", STATUS_OPERANTE)
      .order("started_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(CAMPANHAS_POR_PAGINA);
    if (cursor) {
      consulta = consulta.or(
        `started_at.gt.${cursor.startedAt},and(started_at.eq.${cursor.startedAt},id.gt.${cursor.id})`,
      );
    }
    const { data: campanhas, error: falhaDaBusca } = await consulta;
    if (falhaDaBusca) {
      // Sem isto a falha virava "nada_a_fazer": indistinguível de rodada vazia.
      logger.warn("[campanha] busca das campanhas em andamento falhou", { motivo: falhaDaBusca.message });
      return { ...VAZIA, promovidas, detalhe: "busca_falhou" };
    }
    // `as unknown as`: a lista de colunas é montada por concatenação, e o tipo
    // gerado do PostgREST só sabe inferir literal — o mesmo caminho que
    // `lib/asaas/*` já usa para tabela que ainda não está em `database.types.ts`.
    const linhas = (campanhas ?? []) as unknown as Array<
      CampanhaRow & { organizations?: { status?: string | null } | Array<{ status?: string | null }> | null }
    >;
    if (linhas.length === 0) {
      // Fim provado por página VAZIA — o mesmo critério de `lib/supabase/pagina.ts`.
      // Página curta não serve: se `max_rows` for menor que a página, ela vem
      // curta sem que a tabela tenha acabado.
      ultimaPaginaCheia = false;
      break;
    }
    paginas += 1;
    ultimaPaginaCheia = linhas.length === CAMPANHAS_POR_PAGINA;
    const ultimaDaLinha = linhas[linhas.length - 1];
    cursor = ultimaDaLinha?.started_at ? { startedAt: ultimaDaLinha.started_at, id: ultimaDaLinha.id } : null;

    // ponytail: o `ehOperante` aqui é cinto — o banco já cortou; ele só segura o
    // dia em que alguém tirar o filtro da consulta.
    const emExecucao = linhas.filter((campanha) => ehOperante(statusDaOrgEmbutida(campanha.organizations)));

    for (const campanha of emExecucao) {
      // Um número, uma mensagem por rodada. A campanha mais antiga do número ganha
      // a vez: sem isso, a última criada poderia monopolizar a fila para sempre.
      if (principaisOcupados.has(campanha.channel_session_id)) continue;
      // O teto conta os principais, não a união com `numerosQueFalaram`: toda
      // campanha que fala ocupa o principal dela (e eles são distintos), então
      // |numerosQueFalaram| <= |principaisOcupados|. A união contava 2 por campanha
      // que sai pelo vinculado e matava de fome a 6ª em diante.
      if (principaisOcupados.size >= NUMEROS_POR_RODADA) break;

      try {
        const r = emTransmissao(campanha)
          ? await rodarCampanhaEmTransmissao(admin, campanha, agora)
          : emRajada(campanha)
            ? await rodarCampanhaEmRajada(admin, campanha, numerosQueFalaram)
            : await rodarUmaCampanha(admin, campanha, agora, numerosQueFalaram);
        total.enviadas += r.enviadas;
        total.pulados += r.pulados;
        total.concluidas += r.concluidas;
        detalhes.push(`${campanha.id.slice(0, 8)}:${r.detalhe}`);
        if (ocupaONumero(r)) principaisOcupados.add(campanha.channel_session_id);
        // O número que FALOU nesta rodada, que no rodízio pode não ser o principal
        // (#3112): sem isto, outra campanha que divide o vinculado mandava por ele
        // de novo no mesmo tique. A rajada fala em vários envios, e pode ter saído
        // por mais de um número: entram todos.
        for (const numero of numerosQueAFalaUsou(r)) numerosQueFalaram.add(numero);
      } catch (err) {
        const motivo = err instanceof Error ? err.message : String(err);
        logger.warn("[campanha] rodada falhou", { campanha: campanha.id, motivo });
        detalhes.push(`${campanha.id.slice(0, 8)}:erro`);
        principaisOcupados.add(campanha.channel_session_id);
      }
    }

    if (principaisOcupados.size >= NUMEROS_POR_RODADA) break;
    // Sem `started_at` não há chave para a página seguinte: o cursor não anda, e
    // insistir devolveria as mesmas linhas.
    if (!cursor) break;
  }

  const parouNoOrcamento =
    paginas >= PAGINAS_POR_RODADA && ultimaPaginaCheia && principaisOcupados.size < NUMEROS_POR_RODADA;

  if (parouNoOrcamento) {
    // A fila foi lida até o limite do tique, e não até o fim. Dizer isso é o que
    // impede o operador de concluir que não havia mais campanha.
    logger.warn("[campanha] varredura parou no orçamento de páginas", { paginas, campanhas: detalhes.length });
    detalhes.push("varredura:orcamento");
  }

  // Quem continua de onde parou: só quem parou no orçamento E tem chave para a
  // próxima página. Qualquer outro desfecho (teto de números, fim da lista,
  // última linha sem `started_at`) devolve a varredura à campanha mais antiga no
  // tique seguinte — é assim que a antiguidade volta a mandar.
  const proximoCursor = parouNoOrcamento && cursor ? cursor : null;
  if (proximoCursor?.startedAt !== cursorLido?.startedAt || proximoCursor?.id !== cursorLido?.id) {
    await gravarCursorDaVarredura(admin, proximoCursor);
  }

  total.detalhe = detalhes.join(" ") || (promovidas > 0 ? "promovidas" : "nada_a_fazer");
  return total;
}

/**
 * `scheduled` cuja hora chegou vira `running` — só de org operante, em dois
 * passos limitados. O PostgREST filtra por recurso EMBUTIDO, e um `update` não
 * embute: `organizations.status` ali ou dá erro ou não corta nada. Por isso:
 * (a) escolhe os ids no banco, com o embed `!inner` e o corte antes do
 * `limit`; (b) promove só esses ids, e só se ainda estão `scheduled` (outra
 * rodada concorrente não promove duas vezes). A lista que vai na URL é a das
 * campanhas a promover, com teto — nunca a das orgs paradas, que não tem teto.
 */
async function promoverAgendadas(
  admin: SupabaseClient,
  agora: Date,
): Promise<number> {
  const { data: vencidas, error: falhaDaEscolha } = await admin
    .from("campaigns")
    .select("id, organizations:organization_id!inner(status)")
    .eq("status", "scheduled")
    .lte("scheduled_at", agora.toISOString())
    .eq("organizations.status", STATUS_OPERANTE)
    .order("scheduled_at", { ascending: true })
    .limit(PROMOVIDAS_POR_RODADA);
  if (falhaDaEscolha) {
    logger.warn("[campanha] promoção de agendadas falhou", { motivo: falhaDaEscolha.message });
    return 0;
  }
  const ids = ((vencidas ?? []) as Array<{ id: string }>).map((c) => c.id);
  if (ids.length === 0) return 0;
  const { data, error } = await admin
    .from("campaigns")
    .update({ status: "running", started_at: agora.toISOString() })
    .in("id", ids)
    .eq("status", "scheduled")
    .select("id");
  if (error) {
    logger.warn("[campanha] promoção de agendadas falhou", { motivo: error.message });
    return 0;
  }
  return (data ?? []).length;
}

interface DestinatarioRow {
  id: string;
  contact_id: string;
  recipient_address: string | null;
  rendered_body: string | null;
  /** `{ nome, modelo? }` — com modelo, os valores congelados na preparação. */
  variables: unknown;
  contacts: {
    id: string;
    name: string | null;
    display_name: string | null;
    phone_number: string | null;
    is_blocked: boolean;
    is_personal: boolean;
    is_anonymized: boolean;
    consent: unknown;
  } | null;
}

/**
 * A campanha avaliada nesta rodada ocupa o número para as seguintes?
 *
 * Só ocupa quem usou o número (enviou, ou pulou um destinatário no caminho) ou
 * foi vetado pelo CANAL: a seguinte do mesmo número receberia o mesmo veto, e
 * ocupar economiza a consulta. NÃO ocupa quem parou pelo ritmo DELA (`ritmo:*`
 * — teto diário/horário, intervalo, janela da campanha), quem só está
 * esperando `next_attempt_at` (`aguardando`) nem quem concluiu: nesses casos o
 * número segue livre, e a campanha seguinte tem o próprio ritmo.
 *
 * Até a #3102 a regra era `concluidas === 0`, e o comentário já dizia isto:
 * a campanha mais antiga batia o teto do dia às 9h37 e a seguinte do mesmo
 * número não mandava nada até a primeira terminar — dias depois.
 */
export function ocupaONumero(r: { concluidas: number; detalhe: string }): boolean {
  if (r.concluidas > 0) return false;
  if (r.detalhe.startsWith("ritmo:")) return false;
  if (r.detalhe === "aguardando" || r.detalhe === "ja_concluida") return false;
  return true;
}

/** Por onde a campanha falou na rodada: o envio de sempre devolve um número; a rajada, todos os dela. */
function numerosQueAFalaUsou(r: { detalhe: string; numero?: string; numeros?: readonly string[] }): readonly string[] {
  return r.numeros ?? (r.numero ? [r.numero] : []);
}

/** Os próximos pendentes da campanha cuja vez chegou, na ordem da fila. */
async function pendentesDaCampanha(
  admin: SupabaseClient,
  campanhaId: string,
  agora: Date,
  quantos: number,
): Promise<DestinatarioRow[]> {
  const { data } = await admin
    .from("campaign_recipients")
    .select(
      "id, contact_id, recipient_address, rendered_body, variables, " +
        "contacts(id, name, display_name, phone_number, is_blocked, is_personal, is_anonymized, consent)",
    )
    .eq("campaign_id", campanhaId)
    .eq("status", "pending")
    .or(`next_attempt_at.is.null,next_attempt_at.lte.${agora.toISOString()}`)
    .order("created_at", { ascending: true })
    .limit(quantos);
  return (data ?? []) as unknown as DestinatarioRow[];
}

/** Velocidade rápida só com modelo: o CHECK da 0711 garante, e o despacho confere de novo. */
function emRajada(campanha: CampanhaRow): boolean {
  return campanha.velocidade === "rapida" && campanha.message_mode === "template";
}

/**
 * Transmissão só com modelo, como a rápida. Quem manda é o provedor; a rodada
 * entrega a lista e depois acompanha o relatório (`transmissao.ts`).
 */
function emTransmissao(campanha: CampanhaRow): boolean {
  return campanha.velocidade === "transmissao" && campanha.message_mode === "template";
}

/**
 * A rodada de uma campanha RÁPIDA: o envio de sempre, repetido em rajada no
 * prazo da rodada. As regras (ritmo, lotes, quando parar) estão em `rajada.ts`.
 *
 * `numerosJaUsados` são os números por onde OUTRAS campanhas já falaram nesta
 * rodada (#3112): saem do rodízio de cada envio da rajada. Os que a própria
 * rajada usa não entram ali durante ela — senão ela parava no segundo envio —, e
 * voltam no desfecho (`numeros`), para as campanhas seguintes da rodada.
 */
async function rodarCampanhaEmRajada(
  admin: SupabaseClient,
  campanha: CampanhaRow,
  numerosJaUsados: ReadonlySet<string>,
): Promise<{ enviadas: number; pulados: number; concluidas: number; detalhe: string; numeros: string[] }> {
  return rodarEmRajada<DestinatarioRow>(
    {
      buscarLote: (quantos) => pendentesDaCampanha(admin, campanha.id, new Date(), quantos),
      enviarUm: (alvo) => rodarUmaCampanha(admin, campanha, new Date(), numerosJaUsados, alvo),
      aindaEmAndamento: async () => {
        const { data } = await admin.from("campaigns").select("status").eq("id", campanha.id).maybeSingle();
        return (data as { status?: string } | null)?.status === "running";
      },
      concluirSeAcabou: () => rodarUmaCampanha(admin, campanha, new Date(), numerosJaUsados),
      agora: () => Date.now(),
      esperar: (ms) => new Promise((ok) => setTimeout(ok, ms)),
    },
    RAJADA,
  );
}

async function rodarUmaCampanha(
  admin: SupabaseClient,
  campanha: CampanhaRow,
  agora: Date,
  numerosJaUsados: ReadonlySet<string>,
  /** A rajada escolhe o destinatário do lote; sem ele, o primeiro da fila. */
  escolhido?: DestinatarioRow,
): Promise<{ enviadas: number; pulados: number; concluidas: number; detalhe: string; numero?: string }> {
  // Campanha com modelo: uma falha que vale para o ENVIO INTEIRO (modelo
  // pausado, número restringido, pagamento) chega pelo webhook, depois do envio.
  // Cada envio seguinte seria a mesma falha, e o número perde qualidade a cada
  // uma — a campanha para aqui, com o motivo, antes do próximo.
  if (campanha.message_mode === "template") {
    const parada = await falhaQueParaACampanha(admin, campanha);
    if (parada) {
      await pausarPorFalha(admin, campanha.id, parada, agora);
      return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: `pausada:${parada.codigo}` };
    }
  }

  const alvo = escolhido ?? (await pendentesDaCampanha(admin, campanha.id, agora, 1))[0];

  if (!alvo) {
    // Nada pendente AGORA não é o mesmo que nada pendente: pode haver gente
    // esperando `next_attempt_at`. Só conclui quem não tem mais nenhum em voo.
    const { count } = await admin
      .from("campaign_recipients")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campanha.id)
      .in("status", ["pending", "queued", "sending"]);
    if ((count ?? 0) > 0) return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: "aguardando" };

    const { data } = await admin
      .from("campaigns")
      .update({ status: "completed", completed_at: agora.toISOString() })
      .eq("id", campanha.id)
      .eq("status", "running")
      .select("id");
    return {
      enviadas: 0,
      pulados: 0,
      concluidas: (data ?? []).length,
      detalhe: (data ?? []).length > 0 ? "concluida" : "ja_concluida",
    };
  }

  // ─── Os vetos por PESSOA, revalidados ───
  // Vêm ANTES do ritmo de propósito: pular não gasta janela de envio, e uma fila
  // cheia de bloqueados não pode consumir o teto diário do número. E são
  // revalidados porque entre a preparação e agora a pessoa pode ter pedido para
  // parar — honrar o pedido com um dia de atraso é o mesmo que não honrar.
  const contato = alvo.contacts;
  const motivo = motivoParaExcluir({
    contactId: alvo.contact_id,
    telefone: contato?.phone_number ?? alvo.recipient_address,
    bloqueado: !!contato?.is_blocked,
    pessoal: !!contato?.is_personal,
    anonimizado: !!contato?.is_anonymized,
    recusouMarketing: recusouMarketing(contato?.consent),
  });
  if (motivo) {
    await admin
      .from("campaign_recipients")
      .update({
        status: statusDaSaida(motivo),
        eligibility_status: "excluded",
        exclusion_reason: motivo,
        opted_out_at: motivo === "opt_out" ? agora.toISOString() : null,
      })
      .eq("id", alvo.id)
      .eq("status", "pending");
    return { enviadas: 0, pulados: 1, concluidas: 0, detalhe: `pulado:${motivo}` };
  }

  // A lista de exclusão da operação, revalidada AQUI e não só na preparação:
  // ela pode ter crescido depois do snapshot, e o ponto dela é impedir o envio.
  const enderecoAtual = (contato?.phone_number ?? alvo.recipient_address ?? "").trim();
  if (enderecoAtual !== "") {
    const { data: suprimido } = await admin
      .from("campaign_suppressions")
      .select("id")
      .eq("organization_id", campanha.organization_id)
      .eq("recipient_address_hash", hashDoEndereco(enderecoAtual))
      .maybeSingle();
    if (suprimido) {
      await admin
        .from("campaign_recipients")
        .update({
          status: "skipped",
          eligibility_status: "excluded",
          exclusion_reason: "suprimido",
        })
        .eq("id", alvo.id)
        .eq("status", "pending");
      return { enviadas: 0, pulados: 1, concluidas: 0, detalhe: "pulado:suprimido" };
    }
  }

  // ─── O ritmo da CAMPANHA, que vale para ela inteira ───
  //
  // Antes do rodízio de propósito: o intervalo e o teto da campanha somam TODOS
  // os números dela. Quem quer que o rodízio aumente o volume deixa o ritmo da
  // campanha em branco e herda o de cada número; quem põe 60s aqui manda uma a
  // cada 60s no total, com um número ou com cinco.
  const pool = getRequestPool();
  const ritmo: RitmoDaCampanha = {
    // Na rápida o intervalo não vale: a rajada tem o próprio espaçamento, e um
    // intervalo de campanha a reduziria a uma mensagem por rodada.
    intervaloSegundos: emRajada(campanha) ? null : (campanha.intervalo_min_segundos ?? campanha.intervalo_segundos),
    janelaInicioHora: campanha.janela_inicio_hora,
    janelaFimHora: campanha.janela_fim_hora,
    tetoDiario: campanha.teto_diario,
    tetoHorario: campanha.teto_horario,
  };
  const numeros = await numerosDaCampanha(admin, campanha);
  // O fuso da janela da campanha é o do número PRINCIPAL: ela é uma decisão da
  // campanha, e precisa de um relógio só — três números em fusos diferentes
  // fariam a mesma campanha abrir e fechar a janela três vezes.
  const knobsDoPrincipal = await loadChannelKnobs(pool, campanha.organization_id, campanha.channel_session_id);
  // ⚠️ O estado do ritmo é lido DEPOIS dos knobs porque precisa do MESMO fuso
  // que a janela usa. Com `setUTCHours`, o "dia" virava 21h no horário de
  // Brasília — DENTRO da janela de envio —, e uma campanha que já tinha batido
  // o teto diário voltava a enviar com uma hora de janela pela frente.
  // Sem intervalo nem teto, o estado não decide nada — e na rajada lê-lo seria
  // reler todos os enviados do dia a cada mensagem.
  const usaEstado = ritmo.intervaloSegundos !== null || ritmo.tetoDiario !== null || ritmo.tetoHorario !== null;
  const estado = usaEstado
    ? await estadoDeEnvio(admin, campanha.id, agora, knobsDoPrincipal.knobs.timezone)
    : { ultimoEnvio: null, enviadasHoje: 0, enviadasNaUltimaHora: 0 };
  // Multi-inbox: o intervalo é sorteado a cada mensagem, na faixa escolhida.
  if (campanha.intervalo_min_segundos !== null && campanha.intervalo_max_segundos !== null) {
    ritmo.intervaloSegundos = intervaloSorteado(
      campanha.intervalo_min_segundos,
      campanha.intervalo_max_segundos,
      estado.ultimoEnvio?.getTime() ?? 0,
    );
  }
  const doRitmo = podeMandarAgora(ritmo, estado, agora, knobsDoPrincipal.knobs.timezone);
  if (!doRitmo.pode) {
    // Espera não é falha: grava QUANDO tentar de novo para a fila não ser varrida
    // a cada tique por uma campanha que só volta amanhã.
    const proxima = proximaTentativa(doRitmo, agora);
    if (proxima) {
      await admin
        .from("campaign_recipients")
        .update({ next_attempt_at: proxima.toISOString() })
        .eq("id", alvo.id)
        .eq("status", "pending");
    }
    return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: `ritmo:${doRitmo.motivo}` };
  }

  // Quantos balões esta pessoa vai receber, medido no texto congelado (a
  // saudação do render não cria parágrafo). O teto do número é conferido para
  // TODOS eles antes de começar: parar no meio por teto entregaria meia mensagem.
  const comModelo = campanha.message_mode === "template";
  const dividir = !comModelo && campanha.split_messages === true;
  const congelado = alvo.rendered_body ?? campanha.message_body ?? "";
  const baloesPrevistos = baloesDaCampanha(congelado, dividir).length;

  // ─── O RODÍZIO: qual número fala com esta pessoa ───
  const disponiveis: NumeroDisponivel[] = [];
  const knobsPorNumero = new Map<string, Awaited<ReturnType<typeof loadChannelKnobs>>>();
  let numeroDaMeta: string | null = null;
  const metasDoInbox = lerMetas(campanha.metas_por_inbox);
  const sessaoWahaDoNumero = new Map<string, string>();
  for (const sessionId of numeros) {
    const k =
      sessionId === campanha.channel_session_id
        ? knobsDoPrincipal
        : await loadChannelKnobs(pool, campanha.organization_id, sessionId);
    knobsPorNumero.set(sessionId, k);

    const { data: canal } = await admin
      .from("channel_sessions")
      .select("daily_message_limit, status, provider, waha_session_name, created_at")
      .eq("organization_id", campanha.organization_id)
      .eq("id", sessionId)
      .maybeSingle();
    const linha = canal as {
      daily_message_limit: number | null;
      status: string;
      provider: string | null;
      waha_session_name: string | null;
      created_at: string | null;
    } | null;
    // Número fora do ar não entra no rodízio: mandar por ele seria fabricar uma
    // mensagem presa em `sending` que o recovery depois marca como falha.
    if (!linha || linha.status !== "WORKING") continue;
    if (linha.waha_session_name) sessaoWahaDoNumero.set(sessionId, linha.waha_session_name);
    // Multi-inbox: número que começou a falhar a entrega (restrição do WhatsApp)
    // sai do rodízio até amanhã — insistir vira banimento.
    if (
      metasDoInbox &&
      (await numeroFalhandoHoje(admin, campanha.organization_id, sessionId, agora, k.knobs.timezone))
    ) {
      continue;
    }

    const estadoDoNumero = await loadPacingState(pool, campanha.organization_id, sessionId, {
      now: agora,
      timezone: k.knobs.timezone,
      // Multi-inbox sem data de ativação cadastrada: a idade do número é a de
      // quando ele foi conectado ao CRM (senão seria idade 0 para sempre).
      numberActivatedAt:
        k.numberActivatedAt ?? (metasDoInbox && linha.created_at ? new Date(linha.created_at) : null),
    });
    const decisao = decidePacing({
      now: agora,
      // Multi-inbox: a meta escolhida na tela vale DENTRO do aquecimento do
      // número (número novo começa devagar). A janela só sai se a campanha pediu.
      knobs: {
        ...k.knobs,
        ...(campanha.sem_janela ? { windowStartHour: 0, windowEndHour: 24, allowSunday: true } : {}),
      },
      // O último balão tem de caber no teto: conferir como se os anteriores já
      // tivessem saído. Com um balão só, é o estado de sempre.
      //
      // A mesma conta vale para `abordagensToday`: a campanha é disparo de
      // abordagem (o motor lê `abordagem` omitido como "conta"), e com a opção
      // `tetoSoAbordagem` ligada é ESSA contagem que decide — somar só em
      // `sentToday` deixaria os balões anteriores de fora e a rodada passaria do
      // teto de abordagem por (balões - 1).
      state: {
        ...estadoDoNumero,
        sentToday: estadoDoNumero.sentToday + baloesPrevistos - 1,
        abordagensToday:
          (estadoDoNumero.abordagensToday ?? estadoDoNumero.sentToday) + baloesPrevistos - 1,
      },
      // Multi-inbox: a meta por número substitui o limite diário do cadastro.
      crmDailyLimit: metasDoInbox ? null : (linha.daily_message_limit ?? null),
      // Aquecimento e teto anti-ban são do número por QR. O oficial não é banido
      // por volume — quem limita ali é a plataforma (nível de mensagens) —, e o
      // ritmo próprio da campanha (intervalo, janela, tetos) continua valendo.
      banRisk: canalTemRiscoDeBanimento(linha.provider),
    });
    disponiveis.push({
      sessionId,
      folgaDoDia:
        linha.daily_message_limit === null
          ? null
          : Math.max(0, linha.daily_message_limit - estadoDoNumero.sentToday),
      // `allow` com `waitMs > 0` é "ainda não": falta o intervalo do número.
      // A rodada não espera dentro do tique (o `before-send` do agente espera;
      // a prospecção reagenda) — o número fica de fora e volta no próximo. E o
      // número que já falou nesta rodada, por outra campanha, também (#3112).
      podeAgora: decisao.allow && decisao.waitMs === 0 && !numerosJaUsados.has(sessionId),
      ultimoEnvio: estadoDoNumero.lastSentAt,
    });
  }

  if (metasDoInbox) {
    const fuso = knobsDoPrincipal.knobs.timezone;
    const decisao = decidirInbox({
      metas: metasDoInbox,
      enviadosHoje: await enviadosHojePorInbox(admin, campanha, agora, fuso),
      tentativasHoje: await tentativasHojePorInbox(admin, campanha, agora, fuso),
      disponiveis,
      dono: await inboxDoLead(admin, campanha, alvo.contact_id),
    });
    if (decisao.tipo === "pular") {
      // O lead já conversa por outro número que não está nesta campanha: dois
      // números falando com a mesma pessoa é o que o WhatsApp marca.
      await admin
        .from("campaign_recipients")
        .update({ status: "skipped", eligibility_status: "excluded", exclusion_reason: "em_outro_inbox" })
        .eq("id", alvo.id)
        .eq("status", "pending");
      return { enviadas: 0, pulados: 1, concluidas: 0, detalhe: "pulado:em_outro_inbox" };
    }
    if (decisao.tipo === "dono_cheio" || decisao.tipo === "todas_cheias") {
      // Amanhã, sem varrer a fila a cada rodada. Todas cheias: a fila inteira espera junto.
      const amanha = new Date(
        dayStartInTz(new Date(agora.getTime() + 86_400_000), fuso).getTime() + 60_000,
      ).toISOString();
      let q = admin.from("campaign_recipients").update({ next_attempt_at: amanha }).eq("status", "pending");
      q = decisao.tipo === "dono_cheio" ? q.eq("id", alvo.id) : q.eq("campaign_id", campanha.id);
      await q;
      return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: `meta_do_dia:${decisao.tipo}` };
    }
    if (decisao.tipo === "esperar") {
      return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: "canal:aguardando_inbox" };
    }
    numeroDaMeta = decisao.sessionId;
  }
  const escolha = numeroDaMeta
    ? { sessionId: numeroDaMeta, motivo: "folga" as const }
    : escolherNumero(disponiveis, await numeroDoHistorico(admin, campanha, alvo.contact_id));
  if (!escolha) {
    // Nenhum número pode agora. Não é falha do destinatário: é o ritmo dos
    // números. Volta para a fila e tenta no próximo tique.
    return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: "canal:sem_numero_livre" };
  }
  const sessionEscolhida = escolha.sessionId;
  const knobs = knobsPorNumero.get(sessionEscolhida)!.knobs;

  // ─── Tem WhatsApp? ───
  // O multi-inbox fala com desconhecidos: mandar para telefone sem WhatsApp volta
  // `ack_error` e é sinal forte de disparo em massa. Pergunta ao WhatsApp antes;
  // "não tem" sai da fila sem envio. Consulta que falha ("incerto") segue, para
  // não travar a fila.
  const clienteWaha = metasDoInbox ? getWahaClient() : null;
  const sessaoWaha = sessaoWahaDoNumero.get(sessionEscolhida) ?? null;
  if (clienteWaha && sessaoWaha && enderecoAtual) {
    const tem = await numeroTemWhatsapp(clienteWaha, sessaoWaha, enderecoAtual);
    if (tem === "nao") {
      await admin
        .from("campaign_recipients")
        .update({ status: "failed", last_error_code: "sem_whatsapp", last_attempt_at: agora.toISOString() })
        .eq("id", alvo.id)
        .eq("status", "pending");
      return { enviadas: 0, pulados: 1, concluidas: 0, detalhe: "pulado:sem_whatsapp" };
    }
  }

  // ─── O envio ───
  // O id da mensagem nasce AQUI, e não do insert: com ele, o destinatário já
  // aponta para a mensagem antes de ela existir, e o trigger de ack sempre
  // encontra a linha. É também a chave de idempotência do `sendMessageHandler` —
  // uma repetição depois de queda relê a linha em vez de mandar de novo.
  const messageId = randomUUID();
  const reserva = await reservarDestinatario(admin, alvo.id, agora);
  if (!reserva.reservado) {
    return {
      enviadas: 0,
      pulados: 0,
      concluidas: 0,
      detalhe: reserva.erro ? `erro_na_reserva:${reserva.erro.slice(0, 40)}` : "ja_reservado",
    };
  }

  // O corpo é montado DEPOIS do ritmo: a saudação ("bom dia" × "boa tarde") tem
  // de ser a do instante em que a mensagem SAI, no fuso do canal. Montá-la na
  // preparação produziria "bom dia" numa mensagem enviada à tarde — foi o
  // defeito do primeiro piloto.
  //
  // Com modelo não há saudação: o texto é o do modelo aprovado com os valores
  // congelados na preparação, e é ele que fica na conversa para o agente ler.
  const valoresDoModelo = comModelo ? valoresCongelados(alvo.variables) : null;
  if (comModelo && valoresDoModelo === null) {
    await admin
      .from("campaign_recipients")
      .update({ status: "failed", last_error_code: "modelo_sem_valores", sending_at: null })
      .eq("id", alvo.id)
      .eq("status", "sending");
    return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: "falha:modelo_sem_valores" };
  }
  const corpo = comModelo
    ? congelado
    : renderizar(
        // Multi-inbox: a abertura curta ("Boa tarde, tudo bem?") varia a cada lead —
        // o mesmo texto idêntico para centenas de desconhecidos é o que o WhatsApp marca.
        metasDoInbox
          ? variarAbertura(resolverSpintax(congelado), {
              nome: nomeDoContato(contato),
              agora,
              fuso: knobs.timezone,
            })
          : congelado,
        { nome: nomeDoContato(contato) },
        { agora, fuso: knobs.timezone },
      ).texto;
  // ─── A mídia da campanha por QR (#5310) ───
  // A URL é assinada por destinatário (validade de 24 h), o arquivo é o mesmo
  // para a lista inteira. Falha de preparo FALHA o destinatário: entregar a
  // mensagem "só com texto" seria mandar algo diferente do que foi configurado.
  const midiaDaCampanha = comModelo ? null : lerMidiaDaCampanha(campanha);
  const midia = await prepararMidiaDaCampanha(admin, campanha.organization_id, midiaDaCampanha);
  if (midia && !midia.ok) {
    await admin
      .from("campaign_recipients")
      .update({
        status: "failed",
        last_error_code: "midia_indisponivel",
        last_error_detail: midia.motivo.slice(0, 300),
        sending_at: null,
      })
      .eq("id", alvo.id)
      .eq("status", "sending");
    return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: "falha:midia_indisponivel" };
  }

  const conteudo: ConteudoDoEnvio = comModelo
    ? {
        type: "template",
        template_name: campanha.provider_template_name ?? "",
        template_language: campanha.provider_template_language ?? "",
        template_values: valoresDoModelo ?? {},
        body: corpo,
      }
    : conteudoDeEnvioDaCampanha({
        corpo,
        midia: midia && midia.ok ? { tipo: midia.tipo, mime: midia.mime, url: midia.url } : null,
      });

  try {
    const boundary = await beginServiceAtOrigin(
      admin,
      campanha.organization_id,
      alvo.contact_id,
      sessionEscolhida,
    );
    await admin
      .from("campaign_recipients")
      .update({ conversation_id: boundary.conversation_id, channel_session_id: sessionEscolhida })
      .eq("id", alvo.id);

    // O 1º balão leva as chaves de sempre (id da mensagem, requestId,
    // idempotência): com a divisão desligada o envio é byte a byte o de antes.
    // Os seguintes ganham o índice nas chaves, para uma repetição não os fundir.
    // `maxBaloes = baloesPrevistos`: o teto foi conferido para esse número.
    // Com mídia a mensagem é UMA: o texto vai como legenda dela. Dividir em
    // balões repetiria o arquivo em cada um (e o provider só aceita mídia com
    // legenda no primeiro envio).
    const baloes =
      comModelo || midia ? [corpo] : baloesDaCampanha(corpo, dividir, baloesPrevistos);
    // Multi-inbox: "digitando…" antes do primeiro contato, como uma pessoa faria.
    // Falhar aqui nunca impede o envio (nem todo engine acende o indicador).
    if (clienteWaha && sessaoWaha && enderecoAtual) {
      try {
        const digitos = enderecoAtual.replace(/\D/g, "");
        const chat = await resolveCanonicalCusChatId(clienteWaha, sessaoWaha, `${digitos}@c.us`);
        await clienteWaha.setPresence(sessaoWaha, chat, "typing");
        await new Promise((ok) => setTimeout(ok, tempoDigitando(baloes[0] ?? corpo)));
        await clienteWaha.setPresence(sessaoWaha, chat, "paused").catch(() => undefined);
      } catch {
        // sem "digitando" neste envio
      }
    }
    const relogioDosBaloes = Date.now();
    const { primeira, desfecho: mensagem, indiceDoDesfecho } = await enviarEmBaloes(baloes, {
      enviar: (texto, i) =>
        sendMessageHandler(
          admin,
          {
            organization_id: campanha.organization_id,
            serviceBoundary: boundary,
            proactiveContext: { organizationId: campanha.organization_id, contactId: alvo.contact_id },
            actor: { type: "webhook_source", id: `campaign:${campanha.id}` },
            requestId: i === 0 ? `campaign:${campanha.id}:${alvo.id}` : `campaign:${campanha.id}:${alvo.id}:${i}`,
            internalMessageId: i === 0 ? messageId : randomUUID(),
          } as Parameters<typeof sendMessageHandler>[1],
          {
            conversation_id: boundary.conversation_id,
            ...conteudo,
            ...(conteudo.type === "text" ? { body: texto } : {}),
            metadata: {
              source: "campaign",
              campaign_id: campanha.id,
              campaign_recipient_id: alvo.id,
              campaign_content_version: campanha.content_version,
              idempotency_key: i === 0 ? `campaign:${alvo.id}` : `campaign:${alvo.id}:${i}`,
            },
          } as Parameters<typeof sendMessageHandler>[2],
        ),
      // Cada balão entra no ledger no instante em que SAIU: o throttle do próximo
      // envio do número conta a partir do último registro, e gravar todos com o
      // `agora` da rodada deixava o destinatário seguinte sair a menos de
      // `throttleMs` do último balão (medido na prova de tela: 941 ms). O 1º
      // balão segue com `agora`, como o envio único de antes.
      registrar: (i) =>
        recordSend(
          pool,
          campanha.organization_id,
          sessionEscolhida,
          i === 0 ? agora : new Date(agora.getTime() + (Date.now() - relogioDosBaloes)),
        ),
      // Pausa curta e fixa no ritmo anti-ban do número, nunca o intervalo da
      // campanha: este laço é dividido por todas as campanhas da instalação.
      esperar: () => new Promise((ok) => setTimeout(ok, pausaEntreBaloes(knobs))),
    });

    // O desfecho vem do ESTADO da mensagem, nunca da ausência de exceção — o
    // handler marca `failed` e devolve normalmente. Com balões, o desfecho é o
    // do primeiro que falhou (ou o do último, se todos saíram).
    const status = mensagem.status;
    const falhou = status === "failed";
    const erro = mensagem;
    const codigoDaFalha = falhou ? codigoDaPlataforma(erro.error_code, erro.error_message) : null;

    // O provedor ou a plataforma pediram para DESACELERAR (429 do parceiro,
    // 130429 da plataforma). A mensagem não saiu e não tem nada de errado: o
    // destinatário volta para a fila e sai na próxima rodada. Falhá-lo tiraria
    // a pessoa da campanha por pressa nossa — o risco que a rajada cria.
    // Só no 1º balão: se um balão seguinte foi o barrado, a pessoa já recebeu o
    // começo, e voltar à fila reenviaria esse começo.
    if (falhou && indiceDoDesfecho === 0 && ehLimiteDeVelocidade(codigoDaFalha, erro.error_message)) {
      await admin
        .from("campaign_recipients")
        .update({
          status: "pending",
          sending_at: null,
          next_attempt_at: new Date(agora.getTime() + 60_000).toISOString(),
          last_error_code: "limite_de_velocidade",
          last_error_detail: (erro.error_message ?? "").slice(0, 300) || null,
        })
        .eq("id", alvo.id)
        .eq("status", "sending");
      return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: `limite:${codigoDaFalha ?? "429"}` };
    }
    // `.eq("status","sending")` porque o ack pode ter chegado ANTES desta linha:
    // o trigger já teria avançado o destinatário para `sent`/`delivered`, e
    // escrever por cima o rebaixaria.
    await admin
      .from("campaign_recipients")
      .update({
        status: falhou ? "failed" : "sent",
        sent_at: falhou ? null : agora.toISOString(),
        // O código da PLATAFORMA quando há (131050, 132015…): é ele que a tela
        // traduz em motivo e que decide se a campanha para.
        last_error_code: falhou ? (codigoDaFalha ?? "send_failed") : null,
        last_error_detail: falhou ? (erro.error_message ?? null) : null,
        // O `message_id` só pode ser gravado AQUI: a coluna tem FK para
        // `messages`, e a linha da mensagem só existe depois do envio. Gravá-lo
        // antes — que era o desenho original, para o trigger de ack sempre achar
        // o destinatário — viola a FK e a reserva falha inteira.
        message_id: primeira.id ?? messageId,
      })
      .eq("id", alvo.id)
      .eq("status", "sending");

    if (falhou && falhaDoEnvioInteiro(codigoDaFalha)) {
      await pausarPorFalha(
        admin,
        campanha.id,
        { codigo: codigoDaFalha!, detalhe: fraseDaFalha(codigoDaFalha, erro.error_message) },
        agora,
      );
      return { enviadas: 0, pulados: 0, concluidas: 0, detalhe: `pausada:${codigoDaFalha}` };
    }

    return {
      enviadas: falhou ? 0 : 1,
      pulados: 0,
      concluidas: 0,
      detalhe: `enviado:${status ?? "?"}:${escolha.motivo}`,
      numero: sessionEscolhida,
    };
  } catch (err) {
    logger.warn("[campanha] envio falhou", { campanha: campanha.id, destinatario: alvo.id });
    // A exceção pode ter vindo depois de a mensagem sair: o número conta como usado.
    return {
      enviadas: 0,
      pulados: 0,
      concluidas: 0,
      detalhe: await registrarExcecaoDoEnvio(admin, alvo.id, err),
      numero: sessionEscolhida,
    };
  }
}

/**
 * O que a exceção do envio faz com o destinatário já reservado (`sending`).
 * Exportada para o teste: o caminho inteiro da rodada precisa de ritmo, canal
 * e pool.
 *
 * Organização parada entre a leitura da rodada e o envio (`OrgNaoOperanteError`
 * da porta de saída) NÃO é falha do destinatário: ele volta a `pending` e sai
 * na reativação, no ritmo da campanha. Marcar `send_exception` o tiraria da
 * campanha para sempre por algo que não é dele.
 */
export async function registrarExcecaoDoEnvio(
  admin: SupabaseClient,
  destinatarioId: string,
  err: unknown,
): Promise<string> {
  if (err instanceof OrgNaoOperanteError) {
    await admin
      .from("campaign_recipients")
      .update({ status: "pending", sending_at: null })
      .eq("id", destinatarioId)
      .eq("status", "sending");
    return "org_nao_operante";
  }
  const motivoErro = err instanceof Error ? err.message : String(err);
  await admin
    .from("campaign_recipients")
    .update({
      status: "failed",
      last_error_code: "send_exception",
      last_error_detail: motivoErro.slice(0, 300),
    })
    .eq("id", destinatarioId)
    .eq("status", "sending");
  return "falhou";
}

/**
 * Reserva o destinatário para ESTA rodada: `pending` → `sending`, em
 * compare-and-set.
 *
 * ═══ Por que o erro é devolvido, e não engolido ═══
 *
 * A primeira versão lia só o `data` do update. Qualquer falha dura — e houve
 * uma, a FK de `message_id` — virava "zero linhas", que o chamador lia como
 * "outro worker ganhou a corrida". Resultado medido em produção: a campanha
 * ficava `running` para sempre, o destinatário `pending` com zero tentativas, e
 * o cron respondia `ja_reservado` a cada minuto. Um erro disfarçado de
 * concorrência é a pior espécie: ele descreve um sistema saudável.
 */
export async function reservarDestinatario(
  admin: SupabaseClient,
  destinatarioId: string,
  agora: Date,
): Promise<{ reservado: boolean; erro?: string }> {
  const { data, error } = await admin
    .from("campaign_recipients")
    .update({
      status: "sending",
      sending_at: agora.toISOString(),
      last_attempt_at: agora.toISOString(),
      attempt_count: 1,
    })
    .eq("id", destinatarioId)
    .eq("status", "pending")
    .select("id");
  if (error) {
    logger.warn("[campanha] reserva do destinatário falhou", {
      destinatario: destinatarioId,
      motivo: error.message,
    });
    return { reservado: false, erro: error.message };
  }
  return { reservado: (data ?? []).length > 0 };
}

/**
 * Os números que esta campanha pode usar: o principal mais os vinculados.
 *
 * Falha ABERTA no principal: se a consulta dos vinculados quebrar, a campanha
 * segue falando pelo número principal em vez de parar. Rodízio é otimização;
 * parar de enviar por causa dela seria o remédio pior que a doença.
 */
async function numerosDaCampanha(admin: SupabaseClient, campanha: CampanhaRow): Promise<string[]> {
  const { data, error } = await admin
    .from("campaign_channel_sessions")
    .select("channel_session_id")
    .eq("organization_id", campanha.organization_id)
    .eq("campaign_id", campanha.id);
  if (error) {
    logger.warn("[campanha] pool de números falhou; seguindo pelo principal", {
      campanha: campanha.id,
      motivo: error.message,
    });
    return [campanha.channel_session_id];
  }
  return poolDaCampanha(
    campanha.channel_session_id,
    (data ?? []).map((l) => (l as { channel_session_id: string }).channel_session_id),
  );
}

/**
 * O número em que esta pessoa JÁ conversa, se houver.
 *
 * A conversa mais recente ganha: se ela falou com dois números da empresa, o
 * último é o que ela tem na cabeça.
 */
async function numeroDoHistorico(
  admin: SupabaseClient,
  campanha: CampanhaRow,
  contactId: string,
): Promise<string | null> {
  const { data } = await admin
    .from("conversations")
    .select("channel_session_id, last_message_at")
    .eq("organization_id", campanha.organization_id)
    .eq("contact_id", contactId)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(1);
  const linha = (data ?? [])[0] as { channel_session_id: string } | undefined;
  return linha?.channel_session_id ?? null;
}

/** O número do lead: o da conversa mais recente num número ativo. Número arquivado não é dono de ninguém. */
async function inboxDoLead(admin: SupabaseClient, campanha: CampanhaRow, contactId: string): Promise<string | null> {
  const { data } = await admin
    .from("conversations")
    .select("channel_session_id, channel_sessions:channel_session_id(archived_at)")
    .eq("organization_id", campanha.organization_id)
    .eq("contact_id", contactId)
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(10);
  for (const c of (data ?? []) as unknown as {
    channel_session_id: string;
    channel_sessions: { archived_at: string | null } | null;
  }[]) {
    if (c.channel_sessions && !c.channel_sessions.archived_at) return c.channel_session_id;
  }
  return null;
}

/**
 * Quantos leads já saíram hoje por cada número (a meta conta leads, não balões).
 *
 * Conta TODAS as campanhas do dia, não só esta: a meta é do NÚMERO. Contar por
 * campanha deixava cada campanha nova recomeçar do zero — medido na operação de
 * origem: seis campanhas no mesmo dia, e um número com meta 5 mandou 11 numa hora.
 */
async function enviadosHojePorInbox(
  admin: SupabaseClient,
  campanha: CampanhaRow,
  agora: Date,
  fuso: string,
): Promise<Map<string, number>> {
  const inicio = dayStartInTz(agora, fuso).toISOString();
  const { data } = await admin
    .from("campaign_recipients")
    .select("channel_session_id, status, sent_at")
    .eq("organization_id", campanha.organization_id)
    .not("channel_session_id", "is", null)
    .or(`status.eq.sending,sent_at.gte.${inicio}`)
    .limit(20000);
  const contagem = new Map<string, number>();
  for (const r of (data ?? []) as { channel_session_id: string; status: string }[]) {
    if (r.status === "failed") continue;
    contagem.set(r.channel_session_id, (contagem.get(r.channel_session_id) ?? 0) + 1);
  }
  return contagem;
}

/** Tentativas de hoje por número, de todas as campanhas (ver `enviadosHojePorInbox`). */
async function tentativasHojePorInbox(
  admin: SupabaseClient,
  campanha: CampanhaRow,
  agora: Date,
  fuso: string,
): Promise<Map<string, number>> {
  const inicio = dayStartInTz(agora, fuso).toISOString();
  const { data } = await admin
    .from("campaign_recipients")
    .select("channel_session_id, last_attempt_at, sent_at")
    .eq("organization_id", campanha.organization_id)
    .not("channel_session_id", "is", null)
    .or(`last_attempt_at.gte.${inicio},sent_at.gte.${inicio}`)
    .limit(20000);
  const contagem = new Map<string, number>();
  for (const r of (data ?? []) as { channel_session_id: string; last_attempt_at: string | null; sent_at: string | null }[]) {
    if (r.last_attempt_at || r.sent_at) contagem.set(r.channel_session_id, (contagem.get(r.channel_session_id) ?? 0) + 1);
  }
  return contagem;
}

/** O número teve falhas de entrega seguidas hoje? (ver `numeroDevePausar`) */
async function numeroFalhandoHoje(
  admin: SupabaseClient,
  organizacao: string,
  sessionId: string,
  agora: Date,
  fuso: string,
): Promise<boolean> {
  const inicio = dayStartInTz(agora, fuso).toISOString();
  const { data } = await admin
    .from("campaign_recipients")
    .select("status, last_error_code, last_attempt_at")
    .eq("organization_id", organizacao)
    .eq("channel_session_id", sessionId)
    .gte("last_attempt_at", inicio)
    .order("last_attempt_at", { ascending: false })
    .limit(8);
  return numeroDevePausar(
    ((data ?? []) as { status: string; last_error_code: string | null }[]).map((r) => ({
      status: r.status,
      erro: r.last_error_code,
    })),
  );
}

/** Exportado só para a tela e o teste lerem a mesma frase do motivo. */
export { TEXTO_DA_EXCLUSAO };


/** Os valores do modelo congelados em `variables.modelo`, ou `null` se não há. */
function valoresCongelados(variables: unknown): Record<string, string> | null {
  if (!variables || typeof variables !== "object") return null;
  const modelo = (variables as Record<string, unknown>).modelo;
  if (!modelo || typeof modelo !== "object" || Array.isArray(modelo)) return null;
  const saida: Record<string, string> = {};
  for (const [k, v] of Object.entries(modelo as Record<string, unknown>)) {
    if (typeof v === "string") saida[k] = v;
  }
  return saida;
}

/**
 * A falha que vale para o envio inteiro, chegada DEPOIS do envio (webhook), desde
 * que a campanha começou ou foi retomada. "Desde a retomada" importa: quem
 * corrigiu o modelo e retomou não pode ver a campanha parar de novo pela falha
 * velha que causou a primeira pausa.
 */
export async function falhaQueParaACampanha(
  admin: SupabaseClient,
  campanha: Pick<CampanhaRow, "id" | "started_at" | "paused_at">,
): Promise<{ codigo: string; detalhe: string | null } | null> {
  const desde = [campanha.started_at, campanha.paused_at]
    .filter((d): d is string => typeof d === "string")
    .sort()
    .pop();
  let consulta = admin
    .from("campaign_recipients")
    .select("last_error_code, last_error_detail")
    .eq("campaign_id", campanha.id)
    .eq("status", "failed")
    .order("updated_at", { ascending: false })
    .limit(20);
  if (desde) consulta = consulta.gt("updated_at", desde);
  const { data } = await consulta;
  for (const linha of (data ?? []) as Array<{ last_error_code: string | null; last_error_detail: string | null }>) {
    const codigo = codigoDaPlataforma(linha.last_error_code, linha.last_error_detail);
    if (falhaDoEnvioInteiro(codigo)) {
      return { codigo: codigo!, detalhe: fraseDaFalha(codigo, linha.last_error_detail) };
    }
  }
  return null;
}

/**
 * Pausa por falha do envio inteiro, com o motivo em `failure_code`/`failure_detail`
 * — a tela de detalhe mostra a frase, e retomar é decisão de quem opera, depois
 * de corrigir (o modelo, o pagamento, a qualidade do número).
 */
async function pausarPorFalha(
  admin: SupabaseClient,
  campanhaId: string,
  falha: { codigo: string; detalhe: string | null },
  agora: Date,
): Promise<void> {
  await admin
    .from("campaigns")
    .update({
      status: "paused",
      paused_at: agora.toISOString(),
      failure_code: falha.codigo,
      failure_detail: falha.detalhe,
    })
    .eq("id", campanhaId)
    .eq("status", "running");
}
