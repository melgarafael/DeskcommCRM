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
 * O canal leva só um SINAL, nunca a mensagem: ele acorda o stream, e o stream lê do banco o que
 * está `sent` para este visitante. O banco segue sendo a única fonte do que é entregue — o
 * payload do broadcast é ignorado de propósito.
 *
 * O push é BEST-EFFORT por desenho: nada aqui pode segurar ou falhar o envio. Quando o canal não
 * conecta (realtime desligado, rede, tempo esgotado), `assinar` devolve `null` e o stream cai no
 * fallback de leitura periódica. E mesmo em push, o stream relê o banco de vez em quando
 * (`intervaloDeSegurancaMs`), para nenhuma saída ficar presa se um broadcast se perder.
 *
 * ─── Um canal por tópico, com contagem de uso ─────────────────────────────────
 *
 * O cliente de service role é um só por processo, e `cliente.channel(topico)` devolve o canal que
 * JÁ existe para o tópico. Inscrever de novo um canal inscrito não avisa ninguém: a segunda aba do
 * mesmo visitante esperava os 3 s, desistia e removia o canal, derrubando também o push da
 * primeira. Por isso quem assina e quem publica passam por `adquirir`, que conta os usos e só
 * remove o canal quando o último sai.
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

/** Nomes dos eventos de broadcast. Os mesmos dos dois lados: publicar e assinar. */
const EVENTO_MENSAGEM = "mensagem";
const EVENTO_DIGITANDO = "digitando";

/** Quanto esperar o canal ficar `SUBSCRIBED` antes de desistir e cair no fallback. */
const ESPERA_DO_CANAL_MS = 3_000;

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
   * Assina o sinal deste visitante. Resolve com a assinatura quando o canal CONECTOU, e com
   * `null` quando não conectou (aí o stream usa o fallback). Nunca rejeita. `aoSinal` não recebe
   * nada: quem acorda lê do banco. `aoDigitar` avisa que uma resposta está sendo escrita.
   */
  assinar(
    p: TopicoDoVisitante & { aoSinal: () => void; aoDigitar?: () => void },
  ): Promise<AssinaturaAoVivo | null>;
}

/** O tópico do visitante: organização e conexão entram nele para não haver colisão entre elas. */
export function topicoDoVisitante(p: TopicoDoVisitante): string {
  return `webchat-visitante:${p.organizationId}:${p.channelSessionId}:${p.visitanteId}`;
}

interface CanalPartilhado {
  canal: RealtimeChannel;
  conectou: Promise<boolean>;
  usos: number;
  ouvintes: Record<typeof EVENTO_MENSAGEM | typeof EVENTO_DIGITANDO, Set<() => void>>;
}

interface CanaisDoCliente {
  abertos: Map<string, CanalPartilhado>;
  /** Tópicos cujo canal está sendo removido: quem chega espera, senão herdaria o canal que sai. */
  saindo: Map<string, Promise<void>>;
}

const canaisPorCliente = new WeakMap<SupabaseClient, CanaisDoCliente>();

/** O canal do tópico, criado no primeiro uso. Quem adquire chama `liberar` uma vez. */
async function adquirir(
  cliente: SupabaseClient,
  topico: string,
): Promise<{ partilhado: CanalPartilhado; liberar: () => Promise<void> }> {
  let canais = canaisPorCliente.get(cliente);
  if (!canais) {
    canais = { abertos: new Map(), saindo: new Map() };
    canaisPorCliente.set(cliente, canais);
  }
  const { abertos, saindo } = canais;
  while (saindo.has(topico)) await saindo.get(topico);

  let partilhado = abertos.get(topico);
  if (!partilhado) {
    const canal = cliente.channel(topico, { config: { broadcast: { ack: true, self: false } } });
    const ouvintes: CanalPartilhado["ouvintes"] = { mensagem: new Set(), digitando: new Set() };
    // O payload não é lido: o sinal só acorda, e o texto sai do banco.
    canal.on("broadcast", { event: EVENTO_DIGITANDO }, () => ouvintes.digitando.forEach((f) => f()));
    canal.on("broadcast", { event: EVENTO_MENSAGEM }, () => ouvintes.mensagem.forEach((f) => f()));
    partilhado = { canal, conectou: esperarCanal(canal), usos: 0, ouvintes };
    abertos.set(topico, partilhado);
  }
  const atual = partilhado;
  atual.usos += 1;

  let liberado = false;
  return {
    partilhado: atual,
    async liberar() {
      if (liberado) return;
      liberado = true;
      atual.usos -= 1;
      if (atual.usos > 0) return;
      abertos.delete(topico);
      const remocao = Promise.resolve(cliente.removeChannel(atual.canal))
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => saindo.delete(topico));
      saindo.set(topico, remocao);
      await remocao;
    },
  };
}

/**
 * O canal de push do Supabase Realtime. `assinar` é o lado do stream; `publicarSaida` e
 * `publicarDigitando` são o lado de quem responde.
 */
export function canalAoVivo(admin: SupabaseClient): CanalAoVivo {
  return {
    async assinar(p) {
      // Cliente sem realtime (dublê de teste, versão sem o módulo): fallback, sem erro.
      if (typeof admin?.channel !== "function") return null;

      const { partilhado, liberar } = await adquirir(admin, topicoDoVisitante(p));
      // Funções próprias desta assinatura: duas abas podem passar a mesma referência.
      const aoSinal = () => p.aoSinal();
      const aoDigitar = () => p.aoDigitar?.();
      partilhado.ouvintes.mensagem.add(aoSinal);
      partilhado.ouvintes.digitando.add(aoDigitar);
      const cancelar = () => {
        partilhado.ouvintes.mensagem.delete(aoSinal);
        partilhado.ouvintes.digitando.delete(aoDigitar);
        return liberar();
      };

      if (!(await partilhado.conectou)) {
        await cancelar();
        logger.warn("webchat: canal de push não conectou; o stream segue pelo fallback", {
          rota: "eventos",
        });
        return null;
      }
      return {
        cancelar() {
          void cancelar();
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
 * Acorda o stream do visitante. Chamado depois de a mensagem ficar `sent`; o sinal vai vazio, e
 * o stream lê a mensagem do banco. Falha aqui é só um sinal perdido: o stream relê o banco na
 * conexão seguinte e na varredura de segurança, então o visitante recebe a resposta de qualquer
 * jeito. Por isso nada é lançado para o envio.
 */
export async function publicarSaida(
  admin: SupabaseClient | null | undefined,
  p: TopicoDoVisitante,
): Promise<void> {
  await publicar(admin, p, EVENTO_MENSAGEM);
}

/**
 * Avisa a janela de que uma resposta está sendo escrita. Só vive no push: sem canal, a janela
 * fica sem o indicador e nada mais muda. Quem renova e quem para é o turno
 * (`lib/agent-engine/agent/atraso-humano.ts`); a janela apaga sozinha se a renovação não vier.
 */
export async function publicarDigitando(
  admin: SupabaseClient | null | undefined,
  p: TopicoDoVisitante,
): Promise<void> {
  await publicar(admin, p, EVENTO_DIGITANDO);
}

async function publicar(
  admin: SupabaseClient | null | undefined,
  p: TopicoDoVisitante,
  evento: typeof EVENTO_MENSAGEM | typeof EVENTO_DIGITANDO,
): Promise<void> {
  if (!admin || typeof admin.channel !== "function") return;
  try {
    const { partilhado, liberar } = await adquirir(admin, topicoDoVisitante(p));
    try {
      if (!(await partilhado.conectou)) return;
      // `self: false`: o broadcast não volta a quem está neste mesmo canal. As abas atendidas por
      // este processo são avisadas aqui.
      partilhado.ouvintes[evento].forEach((f) => f());
      await partilhado.canal.send({ type: "broadcast", event: evento, payload: {} });
    } finally {
      await liberar();
    }
  } catch {
    // Sem push, sem estrago: o fallback do stream cobre.
  }
}
