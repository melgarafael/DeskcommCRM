/**
 * As respostas da conversa, entregues ao visitante por stream (spec 36, F1).
 *
 * A conversa sai do TOKEN de visitante: a organização e a conexão vêm da linha da conexão, e
 * a conversa é a de `channel = 'webchat'`, da conexão, com `provider_conversation_id` igual ao
 * visitante. Nada disso vem de parâmetro do pedido.
 *
 * O visitante pode ter o site aberto em várias abas, uma por stream. A primeira que lê marca
 * `delivered`; as outras ainda a recebem porque a leitura também traz o que foi entregue há pouco
 * (`SOBREPOSICAO_MS` antes de o stream abrir). A janela descarta o id que já mostrou.
 *
 * A entrega é pelo ESTADO da mensagem, sem cursor: a cada leitura saem as mensagens de saída de
 * texto com `status = 'sent'` (ainda não entregues), em ordem de `created_at` e `id`. Depois de
 * escrever cada uma no stream, ela vira `delivered`, e só onde ainda está `sent`. Assim uma
 * mensagem que chega `sent` atrasada, depois de outra mais nova, sai na leitura seguinte, e
 * nada que está `sending` ou `queued` é tocado (é do worker de envio).
 *
 * Nota interna não entra aqui: ela mora em `conversation_notes`, fora de `messages`. Mensagem
 * `system` tem `type` próprio e fica de fora pelo mesmo filtro.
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
 * Quanto antes da abertura do stream uma entrega ainda é repetida. Cobre o que saiu por outra aba
 * enquanto esta reconectava, e o que foi escrito num stream que já tinha caído. A janela conta com
 * este número: acima dele, ela relê o histórico (`SILENCIO_QUE_PEDE_HISTORICO_MS`).
 */
export const SOBREPOSICAO_MS = 120_000;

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

export interface SaidaParaEntregar {
  id: string;
  texto: string;
  em: string;
  /** Já entregue por outra aba (ou por um stream anterior): sai de novo, mas não se marca. */
  jaEntregue: boolean;
}

export interface LerSaidasNovasParams {
  organizationId: string;
  conversationId: string;
  limite: number;
  /** Traz também o que foi entregue a partir desta hora. Ausente: só o que está `sent`. */
  entreguesDesde?: Date;
}

/**
 * As saídas de texto ainda não entregues (`status = 'sent'`), em ordem de `created_at` e `id`.
 * Sending e queued ficam de fora: ainda estão com o worker de envio. Delivered também, a não ser
 * que `entreguesDesde` peça as recentes.
 */
export async function lerSaidasNovas(
  admin: SupabaseClient,
  p: LerSaidasNovasParams,
): Promise<SaidaParaEntregar[]> {
  const saidas = admin
    .from("messages")
    .select("id, body, created_at, status")
    .eq("organization_id", p.organizationId)
    .eq("conversation_id", p.conversationId)
    .eq("direction", "outbound")
    .eq("type", "text");
  const { data, error } = await (
    p.entreguesDesde
      ? saidas.or(
          `status.eq.sent,and(status.in.(delivered,read),delivered_at.gte.${p.entreguesDesde.toISOString()})`,
        )
      : saidas.eq("status", "sent")
  )
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(p.limite);
  if (error) throw new Error("webchat_leitura_de_saidas_falhou");

  const linhas = (data ?? []) as Array<{
    id: string;
    body: string | null;
    created_at: string;
    status?: string;
  }>;
  return linhas.map((l) => ({
    id: l.id,
    texto: l.body ?? "",
    em: l.created_at,
    jaEntregue: l.status === "delivered" || l.status === "read",
  }));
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
 * Fecha ao passar de `duracaoMs`; a janela reabre e recebe o que ainda estiver `sent`.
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
        // O limite é do que falta sair: a leitura traz também o que este stream já emitiu, e numa
        // conversa movimentada isso encheria a leitura e prenderia a resposta nova.
        let limite: number;
        let lidas: number;
        do {
          limite = LIMITE_POR_LEITURA + entregues.size;
          const novas = await lerSaidasNovas(p.admin, {
            organizationId: p.organizationId,
            conversationId: conversaId,
            limite,
            entreguesDesde: new Date(inicio - SOBREPOSICAO_MS),
          });
          lidas = novas.length;
          for (const m of novas) {
            if (entregues.has(m.id)) continue;
            entregues.add(m.id);
            if (!emitir(`event: mensagem\ndata: ${JSON.stringify({ id: m.id, texto: m.texto, em: m.em })}\n\n`)) {
              return;
            }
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
        } while (lidas >= limite);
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
                // Só enfeite: não passa pelo banco nem acorda leitura.
                aoDigitar: () => {
                  emitir("event: digitando\ndata: {}\n\n");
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
