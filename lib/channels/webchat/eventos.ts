/**
 * As respostas da conversa, entregues ao visitante por stream (spec 36, F1).
 *
 * A conversa sai do TOKEN de visitante: a organização e a conexão vêm da linha da conexão, e
 * a conversa é a de `channel = 'webchat'`, da conexão, com `provider_conversation_id` igual ao
 * visitante. Nada disso vem de parâmetro do pedido.
 *
 * A entrega é pelo ESTADO da mensagem, sem cursor: a cada leitura saem as mensagens de saída de
 * texto, imagem e documento com `status = 'sent'` (ainda não entregues), em ordem de `created_at` e `id`. Depois de
 * escrever cada uma no stream, ela vira `delivered`, e só onde ainda está `sent`. Assim uma
 * mensagem que chega `sent` atrasada, depois de outra mais nova, sai na leitura seguinte, e
 * nada que está `sending` ou `queued` é tocado (é do worker de envio).
 *
 * Nota interna não entra aqui: ela mora em `conversation_notes`, fora de `messages`. Mensagem
 * `system` tem `type` próprio e fica de fora pelo mesmo filtro.
 *
 * ─── Mais de uma janela do mesmo visitante (fork) ─────────────────────────────
 *
 * O visitante pode ter o site aberto em duas abas: as duas guardam o mesmo token e abrem, cada
 * uma, o seu stream. Só com a regra acima, a resposta saía no stream que lesse primeiro, que a
 * marcava `delivered`, e a OUTRA aba (muitas vezes a que fez a pergunta) nunca a mostrava: só
 * depois de recarregar a página, pelo histórico.
 *
 * Por isso cada stream entrega também o que OUTRO stream já marcou `delivered` há pouco: desde
 * `FOLGA_DE_OUTRA_JANELA_MS` antes de este stream abrir. Essas saem sem tocar no estado (já estão
 * `delivered`). A janela ignora o id que já desenhou, então repetir não duplica nada na tela; a
 * folga cobre o intervalo em que a aba estava reabrindo o stream (ele fecha a cada 60 s).
 *
 * ─── Anexo: imagem e documento ────────────────────────────────────────────
 *
 * Saída de `image` ou `document` (o material da empresa que a IA manda, ou o arquivo que o
 * atendente anexa) sai com `anexo: { tipo, nome, mime, url }`. A `url` é uma URL ASSINADA do
 * Storage, de vida curta, gerada na hora de emitir: o servidor não baixa o arquivo, só assina.
 * O custo por stream continua o de antes (uma assinatura por anexo entregue, não por leitura).
 * O caminho só é assinado se estiver sob `<organização>/<conversa>/` desta própria conversa:
 * o cliente é de service role e ignoraria a RLS do Storage.
 *
 * Envio só por `media_url` (automação, follow-up, catálogo, encaminhamento: o arquivo não está no
 * nosso Storage) sai com essa URL, se for https: ela já passou pela guarda anti-SSRF do envio.
 *
 * Sem arquivo (a retenção anula caminho E `media_url`) ou com caminho fora da conversa, a
 * mensagem sai com `anexo_indisponivel: true` e sem URL; o stream não quebra por causa dela.
 * Falha PASSAGEIRA ao assinar não perde o anexo: a mensagem fica `sent` e a leitura seguinte
 * tenta de novo, até `PRAZO_PARA_RETENTAR_ASSINATURA_MS` depois de criada; passado o prazo,
 * sai como indisponível, para a fila do visitante não travar.
 *
 * O cliente é de service role: toda consulta filtra `organization_id` e `conversation_id` à mão.
 *
 * ─── Push primeiro, banco como rede ───────────────────────────────────────────
 *
 * O stream não lê o banco em ciclo: ele assina o canal do visitante (Supabase Realtime,
 * `saidas-ao-vivo.ts`) e lê só quando um SINAL o acorda. O sinal não traz a mensagem; o que sai
 * no stream vem sempre da leitura acima, então o banco segue sendo a única fonte do que é
 * entregue. A leitura periódica continua existindo, mas só como FALLBACK, quando o canal não
 * conecta — e, mesmo com o canal de pé, uma varredura lenta (`intervaloDeSegurancaMs`, 30 s) relê
 * o que estiver `sent`, para um sinal perdido não prender resposta nenhuma. Foi de ~30 consultas
 * por minuto por visitante para ~2 mais uma por resposta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { urlAssinadaParaDownload } from "@/lib/messaging/media/download-com-nome";
import { VALIDADE_DO_LINK_DE_MIDIA_S } from "@/lib/messaging/media/link-temporario";
import { nomeOriginalDaMensagem } from "@/lib/messaging/media/nome-de-arquivo";
import { isMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";

import {
  canalAoVivo,
  type AssinaturaAoVivo,
  type CanalAoVivo,
} from "./saidas-ao-vivo";

const DURACAO_DO_STREAM_MS = 60_000;
/** Cadência do FALLBACK: só quando o canal de push não conectou. */
const INTERVALO_DE_LEITURA_MS = 2_000;
/** Varredura lenta com o push de pé: rede de segurança para um sinal perdido. */
const INTERVALO_DE_SEGURANCA_MS = 30_000;
/** Menor distância entre duas leituras acordadas por sinal: uma rajada vira uma leitura só. */
const INTERVALO_MINIMO_ENTRE_LEITURAS_MS = 250;
const LIMITE_POR_LEITURA = 50;
/**
 * Até quanto tempo antes de o stream abrir uma saída marcada `delivered` por OUTRO stream do
 * mesmo visitante ainda é entregue por este. Cobre a reabertura do stream (60 s de vida, mais a
 * espera de reconexão, que cresce quando há erro) sem reenviar a conversa inteira.
 */
const FOLGA_DE_OUTRA_JANELA_MS = 2 * 60_000;
/** O bucket das mídias de mensagem (o mesmo da rota `/api/v1/messages/[id]/media`). */
const BUCKET_DE_MIDIA = "whatsapp-media";
/** Os tipos de saída que a janela sabe mostrar. Vídeo, áudio e contato o adapter já recusa. */
const TIPOS_ENTREGUES = ["text", "image", "document"];
/** Até quanto tempo depois de criada a mensagem uma falha de assinatura é tentada de novo. */
const PRAZO_PARA_RETENTAR_ASSINATURA_MS = 5 * 60_000;
/** `media_url` de fora que a janela pode abrir: só https. */
const URL_HTTPS = /^https:\/\/\S+$/i;

export interface ConversaDoVisitanteParams {
  organizationId: string;
  channelSessionId: string;
  visitanteId: string;
}

/**
 * A conversa deste visitante nesta conexão, ou `null` enquanto ela ainda não existe. Se houver
 * mais de uma (o visitante voltou depois de o contato ser anonimizado, e a ingestão abriu conversa
 * nova), vale a MAIS RECENTE: é a que a ingestão usa para o contato vivo. A leitura é ordenada e
 * cortada em 1, sem `maybeSingle` que quebraria com duas.
 */
export async function conversaDoVisitante(
  admin: SupabaseClient,
  p: ConversaDoVisitanteParams,
): Promise<string | null> {
  const { data, error } = await admin
    .from("conversations")
    .select("id")
    .eq("organization_id", p.organizationId)
    .eq("channel", "webchat")
    .eq("channel_session_id", p.channelSessionId)
    .eq("provider_conversation_id", p.visitanteId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error("webchat_conversa_lookup_failed");
  const linhas = (data ?? []) as Array<{ id: string }>;
  return linhas[0]?.id ?? null;
}

/** A mídia de uma saída, como está na linha. Ainda sem URL: a assinatura é na hora de emitir. */
export interface MidiaDaSaida {
  tipo: "imagem" | "documento";
  caminho: string | null;
  /** URL de fora (envio só por `media_url`), usada quando não há caminho no Storage. */
  urlExterna: string | null;
  mime: string | null;
  nome: string | null;
}

export interface SaidaParaEntregar {
  id: string;
  texto: string;
  em: string;
  /** Só em saída de `image` ou `document`. */
  midia?: MidiaDaSaida;
  /**
   * Outro stream do mesmo visitante já a marcou `delivered`: sai neste também, sem marcar de
   * novo. Só aparece na leitura com `entreguesDesde`.
   */
  jaEntregue?: true;
}

/** O anexo como sai no evento: a URL já assinada. */
export interface AnexoDoEvento {
  tipo: "imagem" | "documento";
  nome: string | null;
  mime: string | null;
  url: string;
}

/** O `data` de um `event: mensagem`. Texto puro continua só com `id`, `texto` e `em`. */
export interface EventoDeSaida {
  id: string;
  texto: string;
  em: string;
  anexo?: AnexoDoEvento;
  anexo_indisponivel?: true;
}

export interface LerSaidasNovasParams {
  organizationId: string;
  conversationId: string;
  limite: number;
  /**
   * Opcional (o stream passa): traz também as saídas que OUTRO stream do mesmo visitante marcou
   * `delivered` a partir deste instante. Elas voltam com `jaEntregue`. Sem este campo, a leitura
   * é a de sempre: só o que está `sent`.
   */
  entreguesDesde?: Date;
}

/**
 * As saídas de texto, imagem e documento ainda não entregues (`status = 'sent'`), em ordem de
 * `created_at` e `id`. Sending e queued ficam de fora: ainda estão com o worker de envio.
 * Delivered também: já saíram — a não ser as que saíram há pouco por OUTRA janela do mesmo
 * visitante, quando `entreguesDesde` vem preenchido (ver o cabeçalho do arquivo).
 */
export async function lerSaidasNovas(
  admin: SupabaseClient,
  p: LerSaidasNovasParams,
): Promise<SaidaParaEntregar[]> {
  const base = admin
    .from("messages")
    .select("id, type, body, status, created_at, media_storage_path, media_url, media_mime, metadata")
    .eq("organization_id", p.organizationId)
    .eq("conversation_id", p.conversationId)
    .eq("direction", "outbound")
    .in("type", TIPOS_ENTREGUES);
  // Uma consulta só, para o custo por leitura continuar o mesmo: `sent`, OU `delivered` desde o
  // instante pedido. O instante é gerado aqui (`toISOString`), nunca vem do pedido do visitante.
  const filtrada =
    p.entreguesDesde === undefined
      ? base.eq("status", "sent")
      : base.or(
          `status.eq.sent,and(status.eq.delivered,delivered_at.gte.${p.entreguesDesde.toISOString()})`,
        );
  const { data, error } = await filtrada
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(p.limite);
  if (error) throw new Error("webchat_leitura_de_saidas_falhou");

  return ((data ?? []) as LinhaDeSaida[]).map((linha) => {
    const saida = saidaDaLinha(linha);
    if (linha.status === "delivered") saida.jaEntregue = true;
    return saida;
  });
}

/** As colunas de `messages` que viram uma saída para a janela. */
export interface LinhaDeSaida {
  id: string;
  type: string;
  body: string | null;
  /** Só a leitura do stream pede: `delivered` aqui é saída que já saiu por outra janela. */
  status?: string | null;
  created_at: string;
  media_storage_path?: string | null;
  media_url?: string | null;
  media_mime?: string | null;
  metadata?: unknown;
}

/**
 * A saída que a janela mostra, a partir da linha de `messages`. A mídia sai ainda sem URL: a
 * assinatura é de `montarEvento`. Usada pelo fluxo ao vivo e pelo histórico (`historico.ts`),
 * para os dois desenharem a mesma mensagem do mesmo jeito.
 */
export function saidaDaLinha(l: LinhaDeSaida): SaidaParaEntregar {
  const saida: SaidaParaEntregar = { id: l.id, texto: l.body ?? "", em: l.created_at };
  if (l.type === "image" || l.type === "document") {
    const caminho = l.media_storage_path ?? null;
    saida.midia = {
      tipo: l.type === "image" ? "imagem" : "documento",
      caminho,
      urlExterna: l.media_url ?? null,
      mime: l.media_mime ?? null,
      // O nome que o atendente ou o material deu (#4457); sem ele, o fim do caminho.
      nome: nomeOriginalDaMensagem(l.metadata) ?? (caminho ? caminho.split("/").pop() || null : null),
    };
  }
  return saida;
}

export interface MontarEventoParams {
  organizationId: string;
  conversationId: string;
  /** Agora, em milissegundos: decide se uma falha de assinatura ainda é tentada de novo. */
  agoraMs: number;
}

/**
 * O `data` do evento de uma saída. Texto: igual a antes. Imagem e documento: assina o caminho
 * por `VALIDADE_DO_LINK_DE_MIDIA_S` e põe a URL no `anexo`. Documento com nome sai com
 * `download=<nome>`, para o arquivo salvo levar o nome certo, e não o basename aleatório do bucket.
 *
 * Nunca lança. Sem arquivo ou com caminho fora desta conversa: `anexo_indisponivel`, e a legenda
 * ainda sai. Falha ao assinar: `null` (não emita agora, tente na próxima leitura) enquanto a
 * mensagem é recente; depois do prazo, `anexo_indisponivel`.
 */
export async function montarEvento(
  admin: SupabaseClient,
  p: MontarEventoParams,
  saida: SaidaParaEntregar,
): Promise<EventoDeSaida | null> {
  const evento: EventoDeSaida = { id: saida.id, texto: saida.texto, em: saida.em };
  const midia = saida.midia;
  if (!midia) return evento;

  const caminho = midia.caminho;
  if (caminho === null || caminho === "") {
    if (midia.urlExterna !== null && URL_HTTPS.test(midia.urlExterna)) {
      evento.anexo = { tipo: midia.tipo, nome: midia.nome, mime: midia.mime, url: midia.urlExterna };
    } else {
      evento.anexo_indisponivel = true;
    }
    return evento;
  }
  // Posse antes de assinar: o cliente é de service role e assinaria o objeto de qualquer org.
  if (!isMediaPathOwnedBy(caminho, p.organizationId, p.conversationId)) {
    logger.warn("webchat: anexo com caminho fora da conversa não foi assinado", { rota: "eventos" });
    evento.anexo_indisponivel = true;
    return evento;
  }

  const nome = midia.nome;
  try {
    const { data, error } = await admin.storage
      .from(BUCKET_DE_MIDIA)
      .createSignedUrl(
        caminho,
        VALIDADE_DO_LINK_DE_MIDIA_S,
        midia.tipo === "documento" && nome !== null ? { download: nome } : undefined,
      );
    if (error || !data?.signedUrl) throw new Error("sem_url");
    evento.anexo = {
      tipo: midia.tipo,
      nome,
      mime: midia.mime,
      url:
        midia.tipo === "documento" && nome !== null
          ? urlAssinadaParaDownload(data.signedUrl, nome)
          : data.signedUrl,
    };
  } catch {
    const criadaEm = Date.parse(saida.em);
    if (Number.isFinite(criadaEm) && p.agoraMs - criadaEm < PRAZO_PARA_RETENTAR_ASSINATURA_MS) {
      logger.warn("webchat: falha ao assinar o anexo; tento de novo na próxima leitura", { rota: "eventos" });
      return null;
    }
    logger.error("webchat: não consegui assinar o anexo da resposta; saiu como indisponível", { rota: "eventos" });
    evento.anexo_indisponivel = true;
  }
  return evento;
}

export interface MarcarEntregueParams {
  organizationId: string;
  conversationId: string;
  id: string;
  agora: Date;
}

/**
 * Marca UMA mensagem como `delivered`, e só se ela ainda está `sent`. Se o worker ou outro
 * processo já a mexeu, o UPDATE não casa e nada muda.
 */
export async function marcarEntregue(admin: SupabaseClient, p: MarcarEntregueParams): Promise<void> {
  const { error } = await admin
    .from("messages")
    .update({ status: "delivered", delivered_at: p.agora.toISOString() })
    .eq("organization_id", p.organizationId)
    .eq("conversation_id", p.conversationId)
    .eq("id", p.id)
    .eq("status", "sent");
  if (error) throw new Error("webchat_marcar_entregue_falhou");
}

export interface AbrirFluxoParams {
  admin: SupabaseClient;
  organizationId: string;
  channelSessionId: string;
  visitanteId: string;
  sinal?: AbortSignal;
  /** Relógio em milissegundos. Padrão: `Date.now`. Injetável para o teste. */
  relogio?: () => number;
  /** Espera entre leituras. Padrão: `setTimeout`. Injetável para o teste. */
  esperar?: (ms: number) => Promise<void>;
  duracaoMs?: number;
  intervaloMs?: number;
  /** Varredura lenta com o push de pé. Padrão: 30 s. Injetável para o teste. */
  intervaloDeSegurancaMs?: number;
  /** Menor distância entre leituras acordadas por sinal. Padrão: 250 ms. Injetável para o teste. */
  intervaloMinimoMs?: number;
  /**
   * Canal de push. Padrão: o do Supabase Realtime. `null` força o fallback, como num ambiente
   * sem realtime — é assim que o teste mede o caminho de queda.
   */
  canal?: CanalAoVivo | null;
}

/**
 * O stream `text/event-stream` da janela do visitante. Abre com um comentário (força o envio dos
 * cabeçalhos) e assina o canal de push do visitante. Cada sinal que chega por ele acorda uma
 * leitura do banco, e cada saída `sent` lida sai como `event: mensagem`, marcada `delivered` logo
 * depois de escrita. Fora isso, o banco só é lido na conexão (o que ficou `sent` antes do canal
 * existir) e, de `intervaloDeSegurancaMs` em `intervaloDeSegurancaMs`, como rede de segurança.
 *
 * Sem canal (não conectou, realtime desligado), o stream cai no fallback de antes: lê o banco a
 * cada `intervaloMs`. O contrato de resposta é o mesmo nos dois modos.
 *
 * Fecha ao passar de `duracaoMs`; a janela reabre e recebe o que ainda estiver `sent`, mais o
 * que outra janela do mesmo visitante recebeu há pouco (ver o cabeçalho do arquivo).
 * Desconexão normal (cancelamento ou aborto) não registra erro. Erro de leitura registra sem
 * detalhe do banco.
 */
export function abrirFluxoDeEventos(p: AbrirFluxoParams): ReadableStream<Uint8Array> {
  const relogio = p.relogio ?? (() => Date.now());
  const duracaoMs = p.duracaoMs ?? DURACAO_DO_STREAM_MS;
  const intervaloMs = p.intervaloMs ?? INTERVALO_DE_LEITURA_MS;
  const intervaloSegurancaMs = p.intervaloDeSegurancaMs ?? INTERVALO_DE_SEGURANCA_MS;
  const intervaloMinimoMs = p.intervaloMinimoMs ?? INTERVALO_MINIMO_ENTRE_LEITURAS_MS;
  // Espera cancelável: o stream pode fechar com um `setTimeout` pendente, e a espera pendente
  // não pode segurar o processo depois que o fluxo acabou.
  let cancelarEspera: (() => void) | null = null;
  const esperar =
    p.esperar ??
    ((ms: number) =>
      new Promise<void>((resolver) => {
        const relogioDaEspera = setTimeout(() => {
          cancelarEspera = null;
          resolver();
        }, ms);
        cancelarEspera = () => {
          cancelarEspera = null;
          clearTimeout(relogioDaEspera);
          resolver();
        };
      }));
  const canal = p.canal === undefined ? canalAoVivo(p.admin) : p.canal;
  const codificador = new TextEncoder();
  let parado = false;
  p.sinal?.addEventListener("abort", () => {
    parado = true;
  });

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      // Nada sai depois de encerrado. Um enfileirar que falha aqui é desconexão, não erro.
      const emitir = (texto: string): boolean => {
        if (parado) return false;
        try {
          controller.enqueue(codificador.encode(texto));
          return true;
        } catch {
          parado = true;
          return false;
        }
      };
      const inicio = relogio();
      const entreguesDesde = new Date(inicio - FOLGA_DE_OUTRA_JANELA_MS);
      let conversaId: string | null = null;
      const entregues = new Set<string>();
      // O sinal do canal só levanta esta bandeira e acorda o laço; quem entrega é a leitura.
      let sinalizado = false;
      let acordar: (() => void) | null = null;
      let assinatura: AssinaturaAoVivo | null = null;

      /** Espera o intervalo, mas acorda na hora quando chega um sinal. */
      const esperarOuSinal = (ms: number): Promise<void> =>
        sinalizado
          ? Promise.resolve()
          : new Promise<void>((resolver) => {
              let pronto = false;
              const terminar = () => {
                if (pronto) return;
                pronto = true;
                acordar = null;
                resolver();
              };
              acordar = () => {
                terminar();
                cancelarEspera?.();
              };
              void esperar(ms).then(terminar);
            });

      /** Lê do banco o que está `sent` para o visitante, emite e marca `delivered`. */
      const lerEEntregar = async () => {
        if (conversaId === null) {
          conversaId = await conversaDoVisitante(p.admin, {
            organizationId: p.organizationId,
            channelSessionId: p.channelSessionId,
            visitanteId: p.visitanteId,
          });
        }
        if (conversaId === null) return;
        const novas = await lerSaidasNovas(p.admin, {
          organizationId: p.organizationId,
          conversationId: conversaId,
          limite: LIMITE_POR_LEITURA,
          // O que outra janela do mesmo visitante entregou há pouco sai nesta também.
          entreguesDesde,
        });
        for (const m of novas) {
          if (entregues.has(m.id)) continue;
          // Fork: imagem e documento saem com a URL assinada na hora (ver `montarEvento`).
          const evento = await montarEvento(
            p.admin,
            { organizationId: p.organizationId, conversationId: conversaId, agoraMs: relogio() },
            m,
          );
          // `null`: falha passageira ao assinar. Para aqui, sem marcar nem lembrar o id, para
          // manter a ordem; a próxima leitura tenta de novo.
          if (parado || evento === null) break;
          entregues.add(m.id);
          if (!emitir(`event: mensagem\ndata: ${JSON.stringify(evento)}\n\n`)) {
            break;
          }
          // Já marcada por outro stream do mesmo visitante: aqui ela só precisava aparecer.
          if (m.jaEntregue) continue;
          await marcarEntregue(p.admin, {
            organizationId: p.organizationId,
            conversationId: conversaId,
            id: m.id,
            agora: new Date(relogio()),
          }).catch(() => {
            logger.error("webchat: não consegui marcar a resposta como entregue", { rota: "eventos" });
          });
        }
      };

      // Comentário SSE: o cabeçalho sai já, sem esperar a primeira mensagem.
      emitir(": conectado\n\n");
      try {
        // O canal entra ANTES da leitura de recuperação: o sinal que chegar depois acorda o laço,
        // e o que ficou `sent` antes sai na recuperação.
        assinatura = canal
          ? await canal
              .assinar({
                organizationId: p.organizationId,
                channelSessionId: p.channelSessionId,
                visitanteId: p.visitanteId,
                aoSinal: () => {
                  sinalizado = true;
                  const liberar = acordar;
                  acordar = null;
                  liberar?.();
                },
              })
              .catch(() => null)
          : null;
        const usaPush = assinatura !== null;
        emitir(`: modo=${usaPush ? "push" : "fallback"}\n\n`);
        let proximaLeitura = inicio;
        let ultimaLeitura = Number.NEGATIVE_INFINITY;
        const restante = () => Math.max(0, duracaoMs - (relogio() - inicio));

        while (!parado && relogio() - inicio < duracaoMs) {
          const porSinal = sinalizado;
          sinalizado = false;
          if (porSinal || !usaPush || relogio() >= proximaLeitura) {
            await lerEEntregar();
            ultimaLeitura = relogio();
            proximaLeitura = ultimaLeitura + intervaloSegurancaMs;
          }
          if (parado) break;
          // Nunca dormir além do que falta para a janela fechar: com a varredura de segurança de
          // 30 s, um `setTimeout` inteiro passaria dos 60 s e o stream ficaria aberto demais.
          await esperarOuSinal(Math.min(usaPush ? intervaloSegurancaMs : intervaloMs, restante()));
          // Sinais agrupados: no máximo uma leitura por `intervaloMinimoMs`, para que uma rajada
          // de sinais — legítima ou não — não vire uma rajada de leituras no banco.
          const falta = intervaloMinimoMs - (relogio() - ultimaLeitura);
          if (sinalizado && falta > 0) await esperar(Math.min(falta, restante()));
        }
      } catch {
        if (!parado) logger.error("webchat: falha ao ler as respostas do visitante", { rota: "eventos" });
      } finally {
        assinatura?.cancelar();
        cancelarEspera?.();
      }
      try {
        controller.close();
      } catch {
        // Já fechado pelo cancelamento do leitor.
      }
    },
    cancel() {
      parado = true;
    },
  });
}
