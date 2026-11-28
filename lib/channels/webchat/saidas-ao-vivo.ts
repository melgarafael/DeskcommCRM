/**
 * As saídas do chat no site, empurradas ao visitante (spec 36, F1).
 *
 * O stream público (`app/api/v1/webchat/eventos`) lia o banco a cada 2 s por janela aberta: o
 * custo crescia com o número de visitantes, não com o número de mensagens. Aqui está o caminho
 * de PUSH que o substitui no caso normal: um canal de broadcast do Supabase Realtime, um por
 * visitante, onde o envio publica e o stream escuta.
 *
 * O tópico é do VISITANTE e não da conversa: a janela abre o stream antes de o visitante mandar
 * a primeira mensagem, quando a conversa ainda não existe. Com o tópico preso à conversa, esse
 * trecho continuaria lendo o banco de 2 em 2 s.
 *
 * O push é BEST-EFFORT por desenho: nada aqui pode segurar ou falhar o envio. Quando o canal não
 * conecta (realtime desligado, rede, tempo esgotado), `assinar` devolve `null` e o stream cai no
 * fallback de leitura periódica. E mesmo em push, o stream relê o banco de vez em quando
 * (`intervaloDeSegurancaMs`), para nenhuma saída ficar presa se um broadcast se perder.
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

/** Nome do evento de broadcast. O mesmo dos dois lados: publicar e assinar. */
const EVENTO = "mensagem";

/** Quanto esperar o canal ficar `SUBSCRIBED` antes de desistir e cair no fallback. */
const ESPERA_DO_CANAL_MS = 3_000;

export interface SaidaAoVivo {
  id: string;
  texto: string;
  em: string;
}

export interface TopicoDoVisitante {
  organizationId: string;
  channelSessionId: string;
  visitanteId: string;
}

export interface AssinaturaAoVivo {
  cancelar(): void;
}

export interface CanalAoVivo {
  /**
   * Assina as saídas deste visitante. Resolve com a assinatura quando o canal CONECTOU, e com
   * `null` quando não conectou (aí o stream usa o fallback). Nunca rejeita.
   */
  assinar(p: TopicoDoVisitante & { aoSaida: (saida: SaidaAoVivo) => void }): Promise<AssinaturaAoVivo | null>;
}

/** O tópico do visitante: organização e conexão entram nele para não haver colisão entre elas. */
export function topicoDoVisitante(p: TopicoDoVisitante): string {
  return `webchat-visitante:${p.organizationId}:${p.channelSessionId}:${p.visitanteId}`;
}

/** Só o que o stream sabe usar. Payload torto é descartado, e não vira linha na tela. */
function saidaDoPayload(bruto: unknown): SaidaAoVivo | null {
  if (!bruto || typeof bruto !== "object") return null;
  const p = bruto as Record<string, unknown>;
  if (typeof p.id !== "string" || typeof p.texto !== "string") return null;
  return { id: p.id, texto: p.texto, em: typeof p.em === "string" ? p.em : new Date().toISOString() };
}

/**
 * O canal de push do Supabase Realtime. `assinar` é o lado do stream; `publicar` é o lado do
 * envio (o handler de mensagens).
 */
export function canalAoVivo(admin: SupabaseClient): CanalAoVivo {
  return {
    async assinar(p) {
      // Cliente sem realtime (dublê de teste, versão sem o módulo): fallback, sem erro.
      if (typeof admin?.channel !== "function") return null;

      const canal = admin.channel(topicoDoVisitante(p), {
        config: { broadcast: { self: false } },
      });

      canal.on("broadcast", { event: EVENTO }, (mensagem: { payload?: unknown }) => {
        const saida = saidaDoPayload(mensagem?.payload);
        if (saida) p.aoSaida(saida);
      });

      const conectou = await esperarCanal(canal);
      if (!conectou) {
        await admin.removeChannel(canal).catch(() => undefined);
        logger.warn("webchat: canal de push não conectou; o stream segue pelo fallback", {
          rota: "eventos",
        });
        return null;
      }
      return {
        cancelar() {
          void admin.removeChannel(canal).catch(() => undefined);
        },
      };
    },
  };
}

/** Espera o `SUBSCRIBED`, com teto de tempo. Erro do canal encerra a espera na hora. */
function esperarCanal(canal: RealtimeChannel): Promise<boolean> {
  return new Promise<boolean>((resolver) => {
    let decidido = false;
    const decidir = (valor: boolean) => {
      if (decidido) return;
      decidido = true;
      clearTimeout(relogio);
      resolver(valor);
    };
    const relogio = setTimeout(() => decidir(false), ESPERA_DO_CANAL_MS);
    canal.subscribe((estado) => {
      if (estado === "SUBSCRIBED") decidir(true);
      else if (estado === "CHANNEL_ERROR" || estado === "TIMED_OUT" || estado === "CLOSED") {
        decidir(false);
      }
    });
  });
}

/**
 * Publica a saída para o visitante. Chamado depois de a mensagem ficar `sent`. Falha aqui é só
 * um push perdido: o stream relê o banco na conexão seguinte e na varredura de segurança, então
 * o visitante recebe a resposta de qualquer jeito. Por isso nada é lançado para o envio.
 */
export async function publicarSaida(
  admin: SupabaseClient | null | undefined,
  p: TopicoDoVisitante & { saida: SaidaAoVivo },
): Promise<void> {
  const cliente = admin as SupabaseClient | undefined;
  if (!cliente || typeof cliente.channel !== "function") return;

  const canal = cliente.channel(topicoDoVisitante(p), {
    config: { broadcast: { ack: true, self: false } },
  });
  try {
    const conectou = await esperarCanal(canal);
    if (!conectou) return;
    await canal.send({ type: "broadcast", event: EVENTO, payload: p.saida });
  } catch {
    // Sem push, sem estrago: o fallback do stream cobre.
  } finally {
    await cliente.removeChannel(canal).catch(() => undefined);
  }
}
