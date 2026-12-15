/**
 * A SESSÃO QUE DIZ `WORKING` E ESTÁ MUDA (#5557).
 *
 * O defeito medido em produção: a sessão reconectou "morta" — WAHA e CRM
 * mostravam `WORKING`, nenhuma mensagem de entrada chegava e os envios ficavam
 * sem ack. O CRM seguia exibindo o número como conectado, ninguém era avisado,
 * e uma sessão ficou assim por ~12 h. O que destravou foi
 * `POST /api/sessions/{nome}/restart` no WAHA: sem logout e sem QR, os envios
 * pendentes passaram para DEVICE e as entradas presas chegaram.
 *
 * Por que só `WORKING`: `STOPPED` é retomado por `session-reconciler.ts` com
 * `/start`; `FAILED` e `SCAN_QR_CODE` exigem humano com o celular — religar
 * sozinho transforma uma suspensão temporária em definitiva (a razão escrita no
 * cabeçalho do `channel-health` continua de pé). Aqui a evidência é outra: o
 * transporte AFIRMA estar conectado, há envio sem ack na janela e NÃO há
 * entrada recebida nela.
 *
 * O teto não usa schema novo: cada restart é registrado em `api_audit_log`
 * (`action = channel.session_restarted`, `resource_type = channel_session`,
 * `resource_id = <id>`), consultado pelo admin client. São 2 restarts por
 * sessão em 60 min, com 5 min de espera entre tentativas. Estourou, abre UM
 * aviso na Central; a sessão volta a receber, o MESMO aviso é resolvido.
 *
 * ─── A evidência é o SINAL compartilhado, não a consulta desta casa ────────
 *
 * Quem responde "há envio sem confirmação?" é
 * `lib/channels/sinal-do-envio-sem-ack.ts`: o mesmo sinal que o aviso de número
 * mudo do agendamento (#5405) usa, para os dois detectores da #5358 não
 * divergirem. Foi o parecer do mantenedor no #5660 que separou as duas coisas:
 * a DECISÃO (aqui) e a RÉGUA (lá).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { STATUS_SAUDAVEL } from "@/lib/channels/health";
import {
  JANELA_DO_SINAL_MS,
  PRAZO_DO_ACK_MS,
  envioSemAck,
  inicioDoEpisodio,
  medirEnvioSemAck,
  type EnvioNoSinal,
} from "@/lib/channels/sinal-do-envio-sem-ack";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { FUSO_PADRAO, fusoUtilizavel } from "@/lib/tempo/fusos";

/** O envio só é "sem ack" depois do MESMO prazo de `recover-stuck-messages`. */
export const STUCK_AFTER_MS = PRAZO_DO_ACK_MS;

/** A janela em que um envio preso ainda conta como sinal do defeito. */
export const JANELA_DOS_ENVIOS_MS = JANELA_DO_SINAL_MS;

/** Janela de silêncio: entrada mais recente que isto significa "está recebendo". */
export const JANELA_DE_SILENCIO_MS = 60 * 60_000;

/** Teto de restarts por sessão dentro de 60 min. */
export const TETO_DE_RESTARTS = 2;

/** Espaço mínimo entre duas tentativas do mesmo episódio. */
export const ESPERA_ENTRE_RESTARTS_MS = 5 * 60_000;

/**
 * A ação gravada em `api_audit_log` — é dela que sai a contagem do teto.
 *
 * Está no catálogo `lib/audit/actions.ts`: sem a entrada, a ação não aparece no
 * filtro do painel de auditoria (o filtro é derivado do catálogo, não escrito à
 * mão) e a reinicialização automática fica invisível justamente para quem
 * precisa auditá-la.
 */
export const ACAO_DE_AUDIT = "channel.session_restarted";

/**
 * O aviso usa um `kind` que JÁ existe no vocabulário fechado de
 * `agent_inbox_items`. O kind específico (`sessao_travada_working`) exigiria
 * migration + alteração do `baseline.sql`, proibidas nesta entrega; o
 * `channel_number_alert` é o "seu número precisa de atenção" e aponta para
 * Conexões. O prefixo do título é o que separa ESTE aviso dos demais do mesmo
 * kind na hora de resolver — sem ele, a volta da sessão fecharia um alerta de
 * suspensão aberto por outro caminho.
 */
export const KIND_DO_AVISO = "channel_number_alert" as const;
export const PREFIXO_DO_AVISO = "Sessão travada:" as const;

/**
 * O aviso de "aparelho desligado" também é um `channel_number_alert`, mas com
 * prefixo próprio e severidade menor: a sessão está boa; o silêncio se
 * concentra num destinatário só. Sem separar o prefixo, a volta a receber
 * fecharia o alerta errado e o operador leria "leia o QR" num número saudável.
 */
export const PREFIXO_DO_AVISO_CELULAR = "Aparelho sem confirmação:" as const;

/**
 * Piso de destinatários diferentes com envio preso: com um só, o silêncio pode
 * ser o celular do cliente desligado, não a conexão inteira muda.
 */
export const MINIMO_DE_DESTINATARIOS_SEM_ACK = 2;

export interface EvidenciasDaSessaoTravada {
  /** Status que o transporte afirma AGORA (já normalizado em maiúsculas). */
  status: string | null;
  /** Outbound `sending` > 5 min + `failed` com o motivo do recover, na janela. */
  enviosSemAckNaJanela: number;
  /**
   * Destinatários (contatos) diferentes com envio sem ack DENTRO do episódio.
   * Um só pode ser aparelho desligado; dois ou mais apontam para a conexão
   * muda. Ausente no seam antigo = mantém o comportamento anterior.
   */
  destinatariosComEnvioPreso?: number;
  /** Epoch ms da última entrada recebida, ou `null` quando não houve nenhuma. */
  ultimaEntradaEm: number | null;
  /** Epoch ms do último restart registrado no audit, ou `null`. */
  ultimoRestartEm: number | null;
  /** Quantos restarts desta sessão existem na janela de 60 min. */
  restartsNaJanela: number;
  agoraMs: number;
}

export type AcaoDaSessaoTravada = "reiniciar" | "avisar" | "nada";

export type MotivoDaSessaoTravada =
  | "fora_do_estado"
  | "recebendo"
  | "sem_envio_preso"
  | "aparelho_desligado"
  | "intervalo"
  | "devido"
  | "teto_atingido";

export interface DecisaoDaSessaoTravada {
  acao: AcaoDaSessaoTravada;
  motivo: MotivoDaSessaoTravada;
}

/**
 * A decisão para UMA sessão, num instante. A ORDEM das guardas é a regra:
 *
 *   1. fora de `WORKING` não se toca — `FAILED`/`SCAN_QR_CODE`/`STOPPED` NUNCA
 *      chegam ao restart, nem com envio preso;
 *   2. entrada recente = a sessão está recebendo; o aviso anterior se resolve e
 *      não há o que reiniciar;
 *   3. sem envio sem ack não há evidência do defeito;
 *   4. no teto, respeita a espera da última tentativa antes de avisar;
 *   5. senão, reinicia.
 */
export function avaliarSessaoTravada(entrada: EvidenciasDaSessaoTravada): DecisaoDaSessaoTravada {
  const status = (entrada.status ?? "").toUpperCase();
  if (status !== STATUS_SAUDAVEL) return { acao: "nada", motivo: "fora_do_estado" };

  const agora = entrada.agoraMs;
  const ultima = entrada.ultimaEntradaEm;
  // Carimbo no futuro (relógio torto) também conta como "recebendo": na dúvida,
  // não se reinicia uma sessão que pode estar entregando.
  const recebeu =
    typeof ultima === "number" &&
    Number.isFinite(ultima) &&
    agora - ultima <= JANELA_DE_SILENCIO_MS;
  if (recebeu) return { acao: "nada", motivo: "recebendo" };

  if (!Number.isFinite(entrada.enviosSemAckNaJanela) || entrada.enviosSemAckNaJanela <= 0) {
    return { acao: "nada", motivo: "sem_envio_preso" };
  }

  const destinatarios = entrada.destinatariosComEnvioPreso;
  if (
    typeof destinatarios === "number" &&
    Number.isFinite(destinatarios) &&
    destinatarios < MINIMO_DE_DESTINATARIOS_SEM_ACK
  ) {
    // O silêncio se concentra num destinatário só: pode ser o celular dele
    // desligado, não a sessão muda. Caminho SEPARADO — avisa, mas NÃO reinicia.
    return { acao: "avisar", motivo: "aparelho_desligado" };
  }

  const restarts = Number.isFinite(entrada.restartsNaJanela)
    ? Math.max(0, Math.trunc(entrada.restartsNaJanela))
    : 0;
  const desdeUltimo =
    typeof entrada.ultimoRestartEm === "number" && Number.isFinite(entrada.ultimoRestartEm)
      ? agora - entrada.ultimoRestartEm
      : null;
  const intervaloCumprido = desdeUltimo === null || desdeUltimo >= ESPERA_ENTRE_RESTARTS_MS;

  // No teto: só declara depois de dar à última tentativa o mesmo tempo de boot
  // que as outras ganharam. Antes disso, o aviso seria prematuro.
  if (restarts >= TETO_DE_RESTARTS) {
    return intervaloCumprido
      ? { acao: "avisar", motivo: "teto_atingido" }
      : { acao: "nada", motivo: "intervalo" };
  }

  if (!intervaloCumprido) return { acao: "nada", motivo: "intervalo" };
  return { acao: "reiniciar", motivo: "devido" };
}

export interface SessaoTravada {
  id: string;
  organization_id: string;
  /** Nome da sessão no WAHA (`waha_session_name`, vindo de `resolveSessionRef`). */
  sessionRef: string;
  status: string | null;
  apelido: string;
  /**
   * `channel_sessions.last_status_change_at` em epoch ms, quando o chamador tem
   * a linha na mão. Uma reconexão abre EPISÓDIO novo: os envios presos de antes
   * dela não são evidência do estado de agora.
   */
  mudancaDeStatusEm?: number | null;
}

/**
 * O contexto em que o aviso vai ser LIDO: idioma e fuso da organização dona da
 * conexão. Os dois saem da MESMA linha de `organizations`, numa consulta só.
 */
export interface ContextoDoAviso {
  idioma: Idioma;
  /** IANA de `organizations.timezone` — o contêiner roda em UTC. */
  fuso: string;
}

/**
 * As evidências que o executor lê. O `reiniciar` é injetado para que o teste
 * execute o caminho real com dublê — nenhum teste toca WAHA de verdade.
 */
export interface DependenciasDaSessaoTravada {
  admin: SupabaseClient;
  reiniciar: (sessionRef: string) => Promise<void>;
  agora?: Date;
  /** Seam de teste: evita banco/relógio reais e deixa o caso provar a decisão. */
  coletarEvidencias?: (
    sessao: SessaoTravada,
    agoraMs: number,
  ) => Promise<Omit<EvidenciasDaSessaoTravada, "status" | "agoraMs">>;
  /**
   * Idioma e fuso da organização dona da sessão (`organizations.locale` e
   * `organizations.timezone`). Resolvido SOB DEMANDA, e só no ramo do aviso: a
   * rodada comum (que reinicia ou não faz nada) não paga uma consulta a mais por
   * sessão. Ausente = padrão do produto.
   */
  contextoDaOrganizacao?: () => Promise<ContextoDoAviso>;
}

export type DesfechoDaSessaoTravada =
  | "reiniciada"
  | "avisada"
  | "ja_avisado"
  | "resolvido"
  | "sem_mudanca";

interface LinhaDeCarimbo {
  created_at: string | null;
}

/** A linha de `messages` que a decisão lê: o sinal + quem recebeu. */
type EnvioDaSessao = EnvioNoSinal & { contact_id?: string | null };

/**
 * Data legível, tolerante a carimbo inválido — o aviso não pode morrer por isso.
 *
 * O idioma vem de fora porque o texto é GRAVADO em `agent_inbox_items` e vai ser
 * lido depois por quem opera aquela organização. Medido: para `HH:mm`, `pt-BR`
 * e `es` devolvem a MESMA string — o locale não muda a saída HOJE. O que muda é
 * a origem: a etiqueta BCP-47 sai de `tagDeIdioma`, a camada de data, e não de
 * um literal aqui. Um idioma de 12 h que entrar depois já acha o aviso passando
 * pela camada, em vez de exigir outro passe de tradução.
 *
 * O FUSO também vem de fora, e não é detalhe: o contêiner roda em UTC. Sem
 * `timeZone`, o aviso "não recebe desde 16:50" mostraria a hora do servidor, e
 * não a do relógio de quem lê (`organizations.timezone`).
 */
function horaCurta(ms: number | null, contexto: ContextoDoAviso): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat(tagDeIdioma(contexto.idioma), {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: fusoUtilizavel(contexto.fuso),
  }).format(new Date(ms));
}

async function coletarEvidencias(
  admin: SupabaseClient,
  sessao: SessaoTravada,
  agoraMs: number,
): Promise<Omit<EvidenciasDaSessaoTravada, "status" | "agoraMs">> {
  const inicioDosEnvios = new Date(agoraMs - JANELA_DOS_ENVIOS_MS).toISOString();
  const inicioDoTeto = new Date(agoraMs - JANELA_DOS_ENVIOS_MS).toISOString();

  const { data: entrada } = await admin
    .from("messages")
    .select("created_at")
    .eq("organization_id", sessao.organization_id)
    .eq("channel_session_id", sessao.id)
    .eq("direction", "inbound")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const msDaEntrada = Date.parse((entrada as LinhaDeCarimbo | null)?.created_at ?? "");

  const { data: envios } = await admin
    .from("messages")
    .select("status, ack, created_at, error_code, contact_id")
    .eq("organization_id", sessao.organization_id)
    .eq("channel_session_id", sessao.id)
    .eq("direction", "outbound")
    // `sent` ENTRA: é o status do envio que o transporte ACEITOU e o aviso de
    // entrega nunca confirmou — o caso da #5557. Sem ele, o detector só via o
    // `sending` que nunca saiu e a consulta respondia "nenhum envio preso"
    // justamente na sessão muda.
    //
    // `delivered` e `read` TAMBÉM entram: o `handleAck` grava ack 2/3 nesses
    // status, e são a última confirmação que corta o episódio — a mesma régua
    // de `status in ('sent','delivered','read')` do #5405
    // (`lib/agendamento-mensagem/sessao-do-contato.ts`). Sem eles, o detector
    // acusava de mudo um número que acabara de entregar.
    .in("status", ["sending", "sent", "failed", "delivered", "read"])
    .gte("created_at", inicioDosEnvios)
    .limit(200);

  // A régua é compartilhada (`sinal-do-envio-sem-ack.ts`): o aviso de número
  // mudo do agendamento (#5405) usa a MESMA, com o mesmo prazo e o mesmo
  // episódio. Duas cópias divergiriam na primeira mudança.
  const linhasDoEnvio = (envios ?? []) as EnvioDaSessao[];
  const sinal = medirEnvioSemAck(linhasDoEnvio, {
    agoraMs,
    janelaMs: JANELA_DOS_ENVIOS_MS,
    mudancaDeStatusEm: sessao.mudancaDeStatusEm ?? null,
  });

  // Destinatários DISTINTOS com envio preso no episódio atual: é o que separa
  // "a conexão inteira ficou muda" (dois ou mais contatos) do "o celular de um
  // cliente está desligado" (um contato só). A conta usa a mesma régua de
  // `envioSemAck`/`inicioDoEpisodio` — não há segunda cópia do sinal aqui.
  const inicioDoEpisodioAtual = inicioDoEpisodio({
    agoraMs,
    janelaMs: JANELA_DOS_ENVIOS_MS,
    ultimaConfirmacaoEm: sinal.ultimaConfirmacaoEm,
    mudancaDeStatusEm: sessao.mudancaDeStatusEm ?? null,
  });
  const destinatarios = new Set<string>();
  linhasDoEnvio.forEach((envio, indice) => {
    if (!envioSemAck(envio, { agoraMs })) return;
    const criado = Date.parse(envio.created_at ?? "");
    if (!Number.isFinite(criado) || criado < inicioDoEpisodioAtual) return;
    // Em produção `contact_id` é NOT NULL; ausente só em dublê antigo. Nesse
    // caso cada linha conta como um destinatário (conservador: não transforma
    // dado faltante em "aparelho desligado").
    destinatarios.add(envio.contact_id ?? `sem-contato-${indice}`);
  });

  const { data: restarts } = await admin
    .from("api_audit_log")
    .select("created_at")
    .eq("action", ACAO_DE_AUDIT)
    .eq("resource_type", "channel_session")
    .eq("resource_id", sessao.id)
    .gte("created_at", inicioDoTeto)
    .order("created_at", { ascending: false })
    .limit(10);

  const linhasDeRestart = (restarts ?? []) as LinhaDeCarimbo[];
  const msDoUltimoRestart = Date.parse(linhasDeRestart[0]?.created_at ?? "");

  return {
    enviosSemAckNaJanela: sinal.enviosSemAck,
    destinatariosComEnvioPreso: destinatarios.size,
    ultimaEntradaEm: Number.isFinite(msDaEntrada) ? msDaEntrada : null,
    ultimoRestartEm: Number.isFinite(msDoUltimoRestart) ? msDoUltimoRestart : null,
    restartsNaJanela: linhasDeRestart.length,
  };
}

async function lerAvisoAberto(
  admin: SupabaseClient,
  sessao: SessaoTravada,
  prefixo: string = PREFIXO_DO_AVISO,
): Promise<{ id: string } | null> {
  const { data } = await admin
    .from("agent_inbox_items")
    .select("id")
    .eq("organization_id", sessao.organization_id)
    .eq("kind", KIND_DO_AVISO)
    .eq("status", "open")
    .eq("ref_id", sessao.id)
    .like("title", `${prefixo}%`)
    .limit(1)
    .maybeSingle();
  return (data as { id: string } | null) ?? null;
}

/**
 * Lê, decide e aplica — uma sessão por chamada.
 *
 * QUALQUER falha na leitura/escrita é devolvida ao chamador (a rota do cron tem
 * o `try/catch` por sessão): uma sessão problemática não pode cegar as outras.
 * O restart é a única ação com efeito externo; ele acontece DEPOIS de todas as
 * guardas, e o audit é gravado logo em seguida para o teto valer na próxima
 * rodada mesmo se o processo cair antes do aviso.
 */
export async function sincronizarSessaoTravada(
  deps: DependenciasDaSessaoTravada,
  sessao: SessaoTravada,
): Promise<DesfechoDaSessaoTravada> {
  const agora = deps.agora ?? new Date();
  const agoraMs = agora.getTime();
  const evidencias = deps.coletarEvidencias
    ? await deps.coletarEvidencias(sessao, agoraMs)
    : await coletarEvidencias(deps.admin, sessao, agoraMs);
  const decisao = avaliarSessaoTravada({ ...evidencias, status: sessao.status, agoraMs });

  if (decisao.acao === "reiniciar") {
    await deps.reiniciar(sessao.sessionRef);
    const { error } = await deps.admin.from("api_audit_log").insert({
      action: ACAO_DE_AUDIT,
      organization_id: sessao.organization_id,
      resource_type: "channel_session",
      resource_id: sessao.id,
      metadata: {
        channel_session_id: sessao.id,
        waha_session: sessao.sessionRef,
        tentativa: evidencias.restartsNaJanela + 1,
      },
    });
    if (error) {
      // O restart JÁ aconteceu: perder o registro não pode desfazê-lo, mas o
      // teto da próxima rodada fica cego — por isso o aviso no log.
      logger.warn("[sessao-travada] restart feito, audit não gravado", {
        detail: error.message,
        channel_session_id: sessao.id,
      });
    }
    return "reiniciada";
  }

  if (decisao.motivo === "recebendo") {
    const prefixos = [PREFIXO_DO_AVISO, PREFIXO_DO_AVISO_CELULAR];
    const abertos: string[] = [];
    for (const prefixo of prefixos) {
      const aviso = await lerAvisoAberto(deps.admin, sessao, prefixo);
      if (aviso) abertos.push(prefixo);
    }
    if (abertos.length === 0) return "sem_mudanca";
    for (const prefixo of abertos) {
      const { error } = await deps.admin
        .from("agent_inbox_items")
        .update({ status: "resolved" })
        .eq("organization_id", sessao.organization_id)
        .eq("kind", KIND_DO_AVISO)
        .eq("status", "open")
        .eq("ref_id", sessao.id)
        .like("title", `${prefixo}%`);
      if (error) throw new Error(`sessao_travada_resolver: ${error.message}`);
    }
    return "resolvido";
  }

  if (decisao.acao === "avisar") {
    const aparelhoDesligado = decisao.motivo === "aparelho_desligado";
    const prefixo = aparelhoDesligado ? PREFIXO_DO_AVISO_CELULAR : PREFIXO_DO_AVISO;
    const aviso = await lerAvisoAberto(deps.admin, sessao, prefixo);
    if (aviso) return "ja_avisado";

    if (aparelhoDesligado) {
      // Caminho SEPARADO do celular desligado: a sessão está WORKING e só um
      // destinatário ficou sem confirmação. NÃO reinicia; avisa em severidade
      // menor e sem mandar ler QR de um número que está bom.
      const { error } = await deps.admin.from("agent_inbox_items").insert({
        organization_id: sessao.organization_id,
        kind: KIND_DO_AVISO,
        severity: "warn",
        title: `${PREFIXO_DO_AVISO_CELULAR} WhatsApp "${sessao.apelido}" sem confirmação para um destinatário`,
        body:
          "Envios para um único destinatário seguem sem confirmação; " +
          "pode ser o aparelho dele desligado. A sessão não foi reiniciada.",
        ref_kind: "channel_session",
        ref_id: sessao.id,
      });
      if (error) throw new Error(`sessao_travada_avisar: ${error.message}`);
      return "avisada";
    }

    const contexto = deps.contextoDaOrganizacao
      ? await deps.contextoDaOrganizacao()
      : { idioma: IDIOMA_PADRAO, fuso: FUSO_PADRAO };
    const desde = horaCurta(evidencias.ultimaEntradaEm, contexto);
    const { error } = await deps.admin.from("agent_inbox_items").insert({
      organization_id: sessao.organization_id,
      kind: KIND_DO_AVISO,
      severity: "critical",
      title: `${PREFIXO_DO_AVISO} WhatsApp "${sessao.apelido}" está conectado mas não recebe`,
      body:
        `Conectado sem receber ${desde ? `desde ${desde}` : "desde antes da janela"}; ` +
        `${TETO_DE_RESTARTS} reinícios não resolveram; leia o QR em Conexões.`,
      ref_kind: "channel_session",
      ref_id: sessao.id,
    });
    if (error) throw new Error(`sessao_travada_avisar: ${error.message}`);
    return "avisada";
  }

  return "sem_mudanca";
}