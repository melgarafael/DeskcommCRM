/**
 * Disparo multi-inbox: as regras puras.
 *
 * Cada inbox (número de WhatsApp) tem uma meta de leads por dia, e a campanha enche um por vez,
 * na ordem escolhida: bateu a meta do primeiro, segue no segundo. Todos cheios, espera o dia
 * seguinte. Um lead pertence a um inbox só: quem já conversa por um número nunca sai por outro.
 */
import type { NumeroDisponivel } from "./rodizio";

export interface MetaDoInbox {
  channel_session_id: string;
  meta: number;
}

/** O que está gravado na campanha. `null` = campanha comum, de rodízio por folga. */
export function lerMetas(bruto: unknown): MetaDoInbox[] | null {
  if (!Array.isArray(bruto) || bruto.length === 0) return null;
  const metas = bruto.filter(
    (m): m is MetaDoInbox =>
      !!m && typeof (m as MetaDoInbox).channel_session_id === "string" && Number.isInteger((m as MetaDoInbox).meta) && (m as MetaDoInbox).meta > 0,
  );
  return metas.length ? metas : null;
}

/**
 * O intervalo até o próximo envio, sorteado entre o mínimo e o máximo. A semente é o instante do
 * último envio: o sorteio não muda a cada rodada do worker, e muda a cada mensagem que sai.
 */
export function intervaloSorteado(minimo: number, maximo: number, semente: number): number {
  if (maximo <= minimo) return minimo;
  const x = Math.sin(semente * 0.0001 + 12.9898) * 43758.5453;
  return minimo + Math.floor((x - Math.floor(x)) * (maximo - minimo + 1));
}

const SPINTAX = /(?<!\{)\{([^{}]*\|[^{}]*)\}(?!\})/g;

/** `{Oi|Olá|E aí}` vira uma das opções. Variável `{{nome|"x"}}` tem chave dupla e não é tocada. */
export function resolverSpintax(texto: string, sortear: () => number = Math.random): string {
  return texto.replace(SPINTAX, (_, opcoes: string) => {
    const lista = opcoes.split("|");
    return lista[Math.floor(sortear() * lista.length)] ?? "";
  });
}

export type DecisaoDoInbox =
  /** Sai por este número agora. */
  | { tipo: "enviar"; sessionId: string }
  /** O número da vez ainda não pode (intervalo do número): tenta na próxima rodada. */
  | { tipo: "esperar" }
  /** O lead é de outro inbox, fora desta campanha: não sai, para não ficar em dois. */
  | { tipo: "pular" }
  /** O inbox deste lead bateu a meta de hoje: ele espera amanhã, os outros seguem. */
  | { tipo: "dono_cheio" }
  /** Todos os inboxes bateram a meta: a fila inteira continua amanhã. */
  | { tipo: "todas_cheias" };

export function decidirInbox(entrada: {
  metas: readonly MetaDoInbox[];
  enviadosHoje: ReadonlyMap<string, number>;
  tentativasHoje?: ReadonlyMap<string, number>;
  disponiveis: readonly NumeroDisponivel[];
  /** O inbox em que o lead já conversa; `null` = ainda não tem. */
  dono: string | null;
}): DecisaoDoInbox {
  const { metas, enviadosHoje, tentativasHoje = enviadosHoje, disponiveis, dono } = entrada;
  const temVaga = (m: MetaDoInbox) => (enviadosHoje.get(m.channel_session_id) ?? 0) < m.meta;
  const noPool = (id: string) => disponiveis.find((n) => n.sessionId === id);

  if (dono) {
    const meta = metas.find((m) => m.channel_session_id === dono);
    if (!meta) return { tipo: "pular" };
    if (!temVaga(meta)) return { tipo: "dono_cheio" };
    return noPool(dono)?.podeAgora ? { tipo: "enviar", sessionId: dono } : { tipo: "esperar" };
  }

  const candidatas = metas.map((meta, ordem) => ({ meta, ordem })).filter(({ meta }) => temVaga(meta)).sort((a, b) => {
    const usoA = (tentativasHoje.get(a.meta.channel_session_id) ?? enviadosHoje.get(a.meta.channel_session_id) ?? 0) / a.meta.meta;
    const usoB = (tentativasHoje.get(b.meta.channel_session_id) ?? enviadosHoje.get(b.meta.channel_session_id) ?? 0) / b.meta.meta;
    return usoA - usoB || a.ordem - b.ordem;
  });
  let algumFora = false;
  let aguardando = false;
  for (const { meta } of candidatas) {
    const numero = noPool(meta.channel_session_id);
    // Número desconectado não segura a fila: passa para o próximo inbox.
    if (!numero) {
      algumFora = true;
      continue;
    }
    if (numero.podeAgora) return { tipo: "enviar", sessionId: numero.sessionId };
    aguardando = true;
  }
  return aguardando || algumFora ? { tipo: "esperar" } : { tipo: "todas_cheias" };
}

/** Numera os inboxes: o mais antigo é o Inbox 1. Só número de mensagem ativo entra. */
export function inboxesNumerados<T extends { id: string; created_at: string; provider?: string | null; metadata?: unknown }>(
  canais: readonly T[],
): (T & { numero: number })[] {
  return [...canais]
    .filter((c) => c.provider !== "wacalls" && (c.metadata as { disabled?: boolean } | null | undefined)?.disabled !== true)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((c, i) => ({ ...c, numero: i + 1 }));
}
