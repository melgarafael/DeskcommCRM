/**
 * O ACERVO DE UM GRUPO QUE ACABOU DE ENTRAR NA INBOX (#5849).
 *
 * ─── O problema ────────────────────────────────────────────────────────────
 *
 * Enquanto o grupo estava desligado, toda mensagem dele foi descartada pela
 * entrada — o CRM não tem nada. O canal, porém, guardou tudo no acervo dele
 * (`store.enabled`). Medido na issue: grupo criado de manhã e ligado à noite;
 * `GET /api/{sessão}/chats/{id}/messages` devolve as 36 mensagens do dia, e a
 * conversa no CRM começava só depois do clique. O acervo não pode começar
 * "daqui para frente": quem liga um grupo espera ver o que já aconteceu nele.
 *
 * ─── O que este módulo NÃO inventa ─────────────────────────────────────────
 *
 *  - Cliente novo, não: o acervo sai do MESMO cliente do canal que a
 *    importação do histórico já usa (`paginaDeMensagens`, de
 *    `lib/waha/client.ts`), com a MESMA janela do "Trazer conversas antigas"
 *    (30 dias; a tela da importação oferece 30/90/180/365 e começa em 30).
 *  - Caminho de gravação novo, não: cada mensagem entra por
 *    `gravarMensagemDeGrupo`, o caminho da mensagem de grupo ao vivo — contato
 *    e conversa do grupo criados/reaproveitados, remetente e menções pelo
 *    mesmo leitor, mídia pelo mesmo pedido de persistência, e repetição
 *    reconhecida pelo `external_id`. É por isso que trazer o acervo de novo é
 *    seguro: mensagem já gravada volta como `duplicada` e não entra duas vezes.
 *  - Efeito de mensagem nova, não: a linha leva
 *    `metadata.historico_importado = 'true'`, a chave que a 0760 já lê. O
 *    banco corta evento, reabertura de conversa, demanda e IA por ela; o
 *    próprio caminho também não carimba a conversa nem pede turno do agente
 *    (`historicoImportado` em `lib/grupos/ingest.ts`).
 *
 * ─── Por que é melhor esforço ──────────────────────────────────────────────
 *
 * Quem chama é um gesto que já deu certo (ligar o grupo) ou um webhook, e
 * nenhum dos dois pode falhar por causa do acervo: canal fora do ar, store
 * desligado, resposta estranha. O resultado sempre volta — com `erro`
 * preenchido quando não deu — e quem chama decide o que fazer com ele (log).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { criarIngestDeGrupoDb, gravarMensagemDeGrupo, type EntradaDeGrupo } from "@/lib/grupos/ingest";
import { logger } from "@/lib/logger";
import { getWahaClient } from "@/lib/waha/client";
import type { WahaPayload } from "@/lib/waha/envelope";
import {
  bodyOf,
  dataDoTimestamp,
  ehReacao,
  mediaFilenameOf,
  mediaMimeOf,
  mediaUrlOf,
  mencoesDoGrupo,
  remetenteDoGrupo,
  resolveMessageType,
} from "@/lib/waha/ingest";

/** A janela do "Trazer conversas antigas" da tela da importação (30 dias). */
export const JANELA_DO_ACERVO_EM_DIAS = 30;

/**
 * Teto de mensagens por grupo. Existe para o clique não virar uma importação
 * de meses: 30 dias de um grupo movimentado cabem folgado aqui, e o que passar
 * fica de fora com `truncado = true`, sem mentir sobre ter trazido tudo.
 */
export const TETO_DE_MENSAGENS_DO_ACERVO = 300;

/** Tamanho da página pedida ao canal (o mesmo tamanho que o WAHA devolve bem). */
export const TAMANHO_DA_PAGINA_DO_ACERVO = 100;

/** O único pedaço do cliente do canal que este módulo usa. */
export interface PaginadorDeMensagens {
  paginaDeMensagens(
    session: string,
    chatId: string,
    opts: { limit: number; offset: number; desde: number },
  ): Promise<{ mensagens: WahaPayload[]; lidas: number }>;
}

export interface DepsDoAcervo {
  /** `null` = canal sem cliente configurado; não há acervo a ler. */
  canal: PaginadorDeMensagens | null;
  gravar(entrada: EntradaDeGrupo): Promise<"gravada" | "grupo_desligado" | "duplicada" | "vazia">;
  agora(): Date;
}

export interface ResultadoDoAcervo {
  /** Itens que o canal devolveu no período (o avanço do cursor, como na importação). */
  lidas: number;
  gravadas: number;
  repetidas: number;
  /** O teto cortou a janela: há mais acervo do que este trago. */
  truncado: boolean;
  /** `null` = foi até o fim sem erro. */
  erro: string | null;
}

const VAZIO: ResultadoDoAcervo = { lidas: 0, gravadas: 0, repetidas: 0, truncado: false, erro: null };

/**
 * Traz para a conversa do grupo o que o canal já guardou nos últimos
 * `JANELA_DO_ACERVO_EM_DIAS` dias, do mais antigo para o mais novo.
 *
 * A entrada em si (`organizationId`, `channelSessionId`, `groupChatId`) já
 * identifica a conversa: contato e conversa do grupo nascem na PRIMEIRA
 * mensagem gravada, como no ao vivo — não há conversa a preparar antes.
 */
export async function trazerAcervoDoGrupo(
  deps: DepsDoAcervo,
  e: { organizationId: string; channelSessionId: string; sessionRef: string; groupChatId: string },
): Promise<ResultadoDoAcervo> {
  if (!deps.canal) return { ...VAZIO, erro: "canal_indisponivel" };
  const agora = deps.agora();
  const desde = Math.floor((agora.getTime() - JANELA_DO_ACERVO_EM_DIAS * 86_400_000) / 1000);
  const sentAtPadrao = agora.toISOString();

  let lidas = 0;
  let gravadas = 0;
  let repetidas = 0;
  let offset = 0;

  try {
    while (lidas < TETO_DE_MENSAGENS_DO_ACERVO) {
      const limite = Math.min(TAMANHO_DA_PAGINA_DO_ACERVO, TETO_DE_MENSAGENS_DO_ACERVO - lidas);
      const pagina = await deps.canal.paginaDeMensagens(e.sessionRef, e.groupChatId, { limit: limite, offset, desde });
      // `lidas === 0` é fim de conversa, como no paginador da importação: o
      // offset só avança pelo que o canal DEVOLVEU.
      if (pagina.lidas === 0) break;
      offset += pagina.lidas;
      lidas += pagina.mensagens.length;

      for (const p of pagina.mensagens) {
        // Sem id não há `external_id`, e sem ele a repetição não seria
        // reconhecida: a mensagem entraria de novo a cada trago.
        if (!p.id) continue;
        // Reação não é fala — o ao vivo a trata por outro caminho
        // (`handleReaction`), e aqui ela viraria bolha vazia.
        if (ehReacao(p)) continue;
        const r = await deps.gravar({
          organizationId: e.organizationId,
          channelSessionId: e.channelSessionId,
          groupChatId: e.groupChatId,
          direction: p.fromMe === true ? "outbound" : "inbound",
          externalId: p.id,
          type: resolveMessageType(p),
          body: bodyOf(p),
          mediaUrl: mediaUrlOf(p),
          mediaMime: mediaMimeOf(p),
          nomeDoArquivo: mediaFilenameOf(p),
          temMidia: p.hasMedia === true,
          sentAt: dataDoTimestamp(p.timestamp, sentAtPadrao),
          // Eco do celular não tem remetente: quem escreveu foi o dono do número.
          remetente: p.fromMe === true ? null : remetenteDoGrupo(p),
          mencoes: mencoesDoGrupo(p),
          rawType: p.type ?? null,
          // A chave que o banco já conhece (0760): passado, não atendimento.
          historicoImportado: true,
        });
        if (r === "gravada") gravadas++;
        else if (r === "duplicada") repetidas++;
        if (r === "grupo_desligado") {
          // O grupo foi desligado no meio do trago: parar é a resposta certa —
          // continuar gravaria mensagem de um grupo que o operador tirou da fila.
          return { lidas, gravadas, repetidas, truncado: false, erro: "grupo_desligado" };
        }
      }
      if (pagina.lidas < limite) break;
    }
  } catch (err) {
    const causa = err instanceof Error ? err.message : String(err);
    logger.warn("[grupos.acervo] o acervo do grupo não veio inteiro", {
      organization_id: e.organizationId,
      channel_session_id: e.channelSessionId,
      group_chat_id: e.groupChatId,
      lidas,
      gravadas,
      causa,
    });
    return { lidas, gravadas, repetidas, truncado: false, erro: causa };
  }

  return { lidas, gravadas, repetidas, truncado: lidas >= TETO_DE_MENSAGENS_DO_ACERVO, erro: null };
}

/**
 * Dependências reais: o cliente do canal QUE JÁ EXISTE e a gravação pelo
 * caminho da mensagem de grupo ao vivo. `admin` é service role — toda consulta
 * do caminho filtra `organization_id`.
 */
export function criarDepsDoAcervo(admin: SupabaseClient): DepsDoAcervo {
  return {
    canal: getWahaClient(),
    gravar: (entrada) => gravarMensagemDeGrupo(criarIngestDeGrupoDb(admin), entrada),
    agora: () => new Date(),
  };
}
