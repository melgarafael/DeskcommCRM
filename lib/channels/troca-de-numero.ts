/**
 * O celular pareado nesta conexão mudou — e o aquecimento do número ANTERIOR
 * não pode continuar valendo para o novo.
 *
 * ─── O defeito, medido numa instalação real (#5894) ─────────────────────────
 *
 * `channel_sessions.warmup_started_at` só é gravado na PRIMEIRA transição para
 * `WORKING` (`lib/waha/ingest.ts`, ramo `if (!session.warmup_started_at)`), e
 * `channel_knobs.number_activated_at` só é escrito pela ficha de ritmo. Re-parear
 * a MESMA conexão com outro aparelho — o que o dono faz quando o chip queima, a
 * linha é trocada ou o WhatsApp cai — deixava as duas datas intactas: o número
 * recém-ativado nascia "aquecido", com o teto diário do número velho.
 *
 * Numa instalação real três números passaram pela mesma conexão em um mês, e em
 * cada troca o número novo começou a prospectar no mesmo dia. O CRM já reagia à
 * troca em outro lugar (`lib/channels/historico/quedas.ts` cancela a recuperação
 * do acervo com "o número da conexão mudou"); o aquecimento não reagia.
 *
 * ─── Onde a troca é OBSERVADA ──────────────────────────────────────────────
 *
 * Não é a ingestão: `handleSessionStatus` só LÊ `phone_number`. Quem regrava é o
 * health check ao vivo de `GET /api/v1/channel-sessions/[id]`, quando a Central
 * consulta a conexão — e é lá que a comparação acontece, porque é lá que o
 * número novo fica conhecido (`numeroObservadoDaSessao`, só `WORKING`).
 *
 * ─── O que conta como "número diferente" ───────────────────────────────────
 *
 * `canonicalPhoneBR`: 12 e 13 dígitos são o MESMO celular brasileiro (o nono
 * dígito). Re-parear o mesmo aparelho — inclusive quando o JID volta sem o nono —
 * não é troca e não pode recomeçar aquecimento nenhum. Primeiro pareamento
 * (nada gravado, nada a herdar) também não é troca.
 *
 * ─── A declaração do dono ──────────────────────────────────────────────────
 *
 * `number_activated_at` é, ao mesmo tempo, a idade que o controle de ritmo lê
 * (`numeroJaAquecido`) e a data que o dono declara na ficha de ritmo. A
 * declaração é do NÚMERO, não da conexão: ela morre com o aparelho que saiu. O
 * aviso da Central diz onde declarar a data real do chip novo, se ele já vinha
 * sendo usado — é o único caminho para o número não pagar aquecimento do zero.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { REF_KIND_SESSAO } from "@/lib/channels/health";
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";
import { logger } from "@/lib/logger";

/** O que o número lido AGORA significa diante do que está gravado. */
export type DesfechoDoNumero =
  /** O transporte não devolveu JID utilizável (fora de `WORKING`, sessão sem `me`). */
  | "sem_observacao"
  /** A conexão nunca teve número: nada a herdar, nada a reiniciar. */
  | "primeiro_pareamento"
  /** Mesmo celular — com ou sem o nono dígito, com ou sem formatação. */
  | "mesmo_numero"
  /** Outro celular: o aquecimento do anterior não vale para este. */
  | "numero_novo";

/**
 * A régua da troca. Só `numero_novo` reinicia o aquecimento; `primeiro_pareamento`
 * e `mesmo_numero` gravam (quando for o caso) e não mexem em ritmo nenhum.
 */
export function desfechoDoNumeroPareado(
  gravado: string | null | undefined,
  observado: string | null | undefined,
): DesfechoDoNumero {
  const novo = (observado ?? "").trim();
  // Sem observação não há troca a declarar: um JID vazio ou ausente é a mesma
  // coisa que "não deu para perguntar" em `numeroObservadoDaSessao`.
  if (!novo) return "sem_observacao";
  const anterior = (gravado ?? "").trim();
  if (!anterior) return "primeiro_pareamento";
  return canonicalPhoneBR(anterior) === canonicalPhoneBR(novo) ? "mesmo_numero" : "numero_novo";
}

/** O aviso da Central — a frase é o que o operador lê na lista. */
export const AVISO_DE_NUMERO_TROCADO = "Número novo nesta conexão: o ritmo de aquecimento recomeçou";

export interface TrocaDeNumero {
  organizationId: string;
  channelSessionId: string;
  /** O número que estava gravado — o do aparelho que saiu. */
  numeroAnterior: string;
  numeroNovo: string;
  /** ISO do instante da troca. É o MESMO carimbo de `warmup_started_at`. */
  agora: string;
  /** Como a conexão é chamada na Central (`display_name` ou o número). */
  apelido: string;
}

/** Os quatro últimos dígitos: o suficiente para o operador reconhecer a linha. */
function finalDoNumero(numero: string): string {
  return canonicalPhoneBR(numero).slice(-4);
}

/**
 * Reinicia o aquecimento para o número que acabou de ser pareado.
 *
 * Quem chama JÁ gravou `phone_number`, `warmup_started_at = agora` e
 * `warmup_completed_at = null` na linha da sessão, no MESMO update. Aqui ficam
 * as três coisas que não cabem naquela linha:
 *
 *  1. a idade do número (`channel_knobs.number_activated_at`) — é ela, e não a
 *     marca da sessão, que decide o teto diário no envio;
 *  2. o aviso na Central — a troca muda o ritmo de um número que o operador
 *     acabou de conectar, e ele precisa saber por que o teto voltou ao primeiro
 *     degrau;
 *  3. a auditoria `channel.numero_trocado` — quem trocou o aparelho e quando.
 *
 * `update` e não `upsert`: sem linha de knobs o controle de ritmo já lê idade 0
 * ("sem linha = ainda aquecendo", o lado seguro) e criar a linha aqui teria um
 * efeito colateral fora deste assunto — `channel_knobs` com linha impede o
 * hard delete do canal (`loadDeletionImpact`), e um canal ainda sem histórico
 * passaria a ser arquivado em vez de apagado.
 *
 * Devolve `falhou` quando alguma escrita deu erro, para quem chamou registrar no
 * log. Não lança: o número já está trocado e a resposta da rota não pode virar
 * 500 por causa do aviso — o operador perderia a tela sem ganhar o número.
 */
export async function reiniciarAquecimentoNaTroca(
  admin: SupabaseClient,
  troca: TrocaDeNumero,
): Promise<"reiniciado" | "falhou"> {
  // O teto diário é lido desta data. Sem ela, o chip novo herda a idade do
  // anterior — o defeito inteiro cabe nesta linha.
  const { error: erroDosKnobs } = await admin
    .from("channel_knobs")
    .update({ number_activated_at: troca.agora, updated_at: troca.agora })
    .eq("organization_id", troca.organizationId)
    .eq("channel_session_id", troca.channelSessionId);
  if (erroDosKnobs) {
    logger.warn("[canal] troca de número: a idade do número novo não voltou a zero", {
      channel_session_id: troca.channelSessionId,
      organization_id: troca.organizationId,
      detail: erroDosKnobs.message,
    });
  }

  // `info`, não `warn`: nada quebrou. O que a pessoa precisa saber é por que o
  // teto do número recém-conectado é baixo — e onde declarar a data real, se o
  // chip já vinha sendo usado (`number_activated_at` na ficha de ritmo).
  const { error: erroDoAviso } = await admin.from("agent_inbox_items").insert({
    organization_id: troca.organizationId,
    kind: "channel_number_alert",
    severity: "info",
    title: AVISO_DE_NUMERO_TROCADO,
    body:
      `A conexão "${troca.apelido}" passou a atender outro número. O teto diário voltou ao ` +
      "primeiro degrau do aquecimento e sobe conforme a idade do número novo. Se este celular " +
      "já vinha sendo usado, declare a data real de uso na ficha de ritmo do canal.",
    ref_kind: REF_KIND_SESSAO,
    ref_id: troca.channelSessionId,
  });
  if (erroDoAviso) {
    logger.warn("[canal] troca de número: o aviso da Central não foi gravado", {
      channel_session_id: troca.channelSessionId,
      organization_id: troca.organizationId,
      detail: erroDoAviso.message,
    });
  }

  // Só os quatro últimos dígitos: o audit é append-only e não tem caminho de
  // limpeza — o suficiente para reconhecer a linha, sem virar segunda cópia
  // permanente do número.
  void audit({
    action: "channel.numero_trocado",
    organizationId: troca.organizationId,
    resourceType: "channel_session",
    resourceId: troca.channelSessionId,
    bypassedRls: true,
    metadata: {
      numero_anterior_final: finalDoNumero(troca.numeroAnterior),
      numero_novo_final: finalDoNumero(troca.numeroNovo),
      aquecimento: erroDosKnobs ? "idade_nao_reiniciada" : "reiniciado",
    },
  });

  return erroDosKnobs || erroDoAviso ? "falhou" : "reiniciado";
}
