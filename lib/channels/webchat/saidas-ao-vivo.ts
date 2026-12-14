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
 */
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

/** Nome do evento de broadcast. O mesmo dos dois lados: publicar e assinar. */
const EVENTO = "mensagem";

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
   * nada: quem acorda lê do banco.
   */
  assinar(p: TopicoDoVisitante & { aoSinal: () => void }): Promise<AssinaturaAoVivo | null>;
}

/** O tópico do visitante: organização e conexão entram nele para não haver colisão entre elas. */
export function topicoDoVisitante(p: TopicoDoVisitante): string {
  return `webchat-visitante:${p.organizationId}:${p.channelSessionId}:${p.visitanteId}`;
}

/**
 * ─── Um canal por tópico, com vários donos (fork) ─────────────────────────────
 *
 * `client.channel(topico)` do Realtime devolve o MESMO objeto quando o tópico já existe naquele
 * cliente, e o cliente de serviço é um só por processo. Com um `channel()` por chamada, duas
 * janelas do mesmo visitante (duas abas) dividiam o canal sem saber: a segunda assinatura nunca
 * recebia o `SUBSCRIBED` (assinar de novo um canal já assinado não faz nada), desistia em 3 s e
 * REMOVIA o canal, derrubando também o push da primeira. O mesmo acontecia quando um stream
 * fechava (a cada 60 s) com o outro aberto, e quando um envio publicava pelo mesmo cliente. A
 * janela prejudicada só recebia a resposta na varredura de segurança, até 30 s depois.
 *
 * Aqui cada tópico tem UMA entrada por cliente, com contagem de uso: quem chega depois entra na
 * mesma entrada, o sinal acorda todos os ouvintes dela, e o canal só é removido quando o último
 * sai. A remoção é esperada antes de o mesmo tópico ser criado de novo, para ninguém receber um
 * canal que está fechando.
 */
interface EntradaDoTopico {
  canal: RealtimeChannel;
  /** Resolve `true` quando o canal conectou, `false` quando não (aí todos caem no fallback). */
  pronto: Promise<boolean>;
  ouvintes: Set<() => void>;
  usos: number;
  removida: boolean;
}

interface EstadoDoCliente {
  entradas: Map<string, EntradaDoTopico>;
  /** Remoções em andamento, por tópico: criar de novo espera a anterior terminar. */
  saindo: Map<string, Promise<void>>;
}

const estados = new WeakMap<object, EstadoDoCliente>();

function estadoDo(cliente: SupabaseClient): EstadoDoCliente {
  let estado = estados.get(cliente);
  if (!estado) {
    estado = { entradas: new Map(), saindo: new Map() };
    estados.set(cliente, estado);
  }
  return estado;
}

/** Entra no canal do tópico (criando e assinando se for o primeiro). Sempre pareie com `soltar`. */
async function pegar(cliente: SupabaseClient, topico: string): Promise<EntradaDoTopico> {
  const estado = estadoDo(cliente);
  // O laço cobre quem esperou uma remoção e, ao voltar, encontrou outra em andamento.
  for (;;) {
    const existente = estado.entradas.get(topico);
    if (existente) {
      existente.usos += 1;
      return existente;
    }
    const saindo = estado.saindo.get(topico);
    if (!saindo) break;
    await saindo;
  }

  const ouvintes = new Set<() => void>();
  const canal = cliente.channel(topico, { config: { broadcast: { ack: true, self: false } } });
  // O payload não é lido: o sinal só acorda, e o texto sai do banco.
  canal.on("broadcast", { event: EVENTO }, () => {
    for (const ouvinte of [...ouvintes]) ouvinte();
  });
  const entrada: EntradaDoTopico = {
    canal,
    pronto: Promise.resolve(false),
    ouvintes,
    usos: 1,
    removida: false,
  };
  estado.entradas.set(topico, entrada);
  entrada.pronto = esperarCanal(canal, () => {
    // O servidor fechou o canal DEPOIS de conectado: a biblioteca o tira da lista e ele não
    // volta. A entrada sai do mapa para o próximo stream criar um canal novo; quem já estava
    // nela segue pela varredura de segurança até reabrir o stream (como antes desta mudança).
    void remover(cliente, topico, entrada);
  }).then((conectou) => {
    // Canal que não conectou não serve a ninguém: sai já, para o próximo tentar um novo.
    if (!conectou) void remover(cliente, topico, entrada);
    return conectou;
  });
  return entrada;
}

/** Tira a entrada do mapa e remove o canal, uma vez só. */
function remover(cliente: SupabaseClient, topico: string, entrada: EntradaDoTopico): Promise<void> {
  const estado = estadoDo(cliente);
  if (entrada.removida) return estado.saindo.get(topico) ?? Promise.resolve();
  entrada.removida = true;
  entrada.ouvintes.clear();
  if (estado.entradas.get(topico) === entrada) estado.entradas.delete(topico);
  const saida = Promise.resolve()
    .then(() => cliente.removeChannel(entrada.canal))
    .then(
      () => undefined,
      () => undefined,
    )
    .then(() => {
      if (estado.saindo.get(topico) === saida) estado.saindo.delete(topico);
    });
  estado.saindo.set(topico, saida);
  return saida;
}

/** Sai do canal do tópico. O canal só é removido quando o último dono sai. */
function soltar(cliente: SupabaseClient, topico: string, entrada: EntradaDoTopico): Promise<void> {
  entrada.usos -= 1;
  if (entrada.usos > 0 || entrada.removida) return Promise.resolve();
  return remover(cliente, topico, entrada);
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

      const topico = topicoDoVisitante(p);
      const entrada = await pegar(admin, topico);
      entrada.ouvintes.add(p.aoSinal);

      const conectou = await entrada.pronto;
      if (!conectou) {
        entrada.ouvintes.delete(p.aoSinal);
        await soltar(admin, topico, entrada);
        logger.warn("webchat: canal de push não conectou; o stream segue pelo fallback", {
          rota: "eventos",
        });
        return null;
      }
      let cancelada = false;
      return {
        cancelar() {
          if (cancelada) return;
          cancelada = true;
          entrada.ouvintes.delete(p.aoSinal);
          void soltar(admin, topico, entrada);
        },
      };
    },
  };
}

/**
 * Espera o `SUBSCRIBED`, com teto de tempo. Erro do canal encerra a espera na hora, e um
 * `subscribe` que lança (ambiente sem WebSocket) vale como canal que não conectou: nunca rejeita.
 * `aoFecharDepois` avisa do `CLOSED` que chega DEPOIS de o canal ter conectado.
 */
function esperarCanal(canal: RealtimeChannel, aoFecharDepois?: () => void): Promise<boolean> {
  return new Promise<boolean>((resolver) => {
    let decidido = false;
    let conectado = false;
    const decidir = (valor: boolean) => {
      if (decidido) return;
      decidido = true;
      conectado = valor;
      clearTimeout(relogio);
      resolver(valor);
    };
    const relogio = setTimeout(() => decidir(false), ESPERA_DO_CANAL_MS);
    try {
      canal.subscribe((estado) => {
        if (estado === "SUBSCRIBED") decidir(true);
        else if (estado === "CLOSED" && decidido && conectado) aoFecharDepois?.();
        else if (estado === "CHANNEL_ERROR" || estado === "TIMED_OUT" || estado === "CLOSED") {
          decidir(false);
        }
      });
    } catch {
      decidir(false);
    }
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
  const cliente = admin as SupabaseClient | undefined;
  if (!cliente || typeof cliente.channel !== "function") return;

  const topico = topicoDoVisitante(p);
  let entrada: EntradaDoTopico | null = null;
  try {
    entrada = await pegar(cliente, topico);
    const conectou = await entrada.pronto;
    if (!conectou) return;
    // Stream aberto NESTE processo, pelo mesmo cliente: o broadcast não volta para quem o envia
    // (`self: false`), então os ouvintes daqui são acordados direto. O envio pelo canal segue
    // para os streams que estiverem em outro processo.
    for (const ouvinte of [...entrada.ouvintes]) ouvinte();
    await entrada.canal.send({ type: "broadcast", event: EVENTO, payload: {} });
  } catch {
    // Sem push, sem estrago: o fallback do stream cobre.
  } finally {
    if (entrada) await soltar(cliente, topico, entrada).catch(() => undefined);
  }
}
