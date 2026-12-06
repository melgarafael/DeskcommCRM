/**
 * Contencao de carga para o app de replica unica. A memoria global e
 * compartilhada pelas duas rotas WAHA e pelo replay, inclusive se o Next
 * emitir chunks separados. A fila duravel continua no webhook_events_log.
 * Nao e lock distribuido: nao escalar o app para multiplas replicas sem
 * substituir este controle por uma coordenacao distribuida.
 */
import { PREFIXO_TRANSITORIA } from "@/lib/waha/falha-transitoria";

export const MENSAGEM_AGUARDANDO_INGESTAO = `${PREFIXO_TRANSITORIA} aguardando ingestao WAHA`;
export const RECUO_INGESTAO_MS = 15_000;

type Estado = { mensagemAtiva: boolean; replayAtivo: boolean; recuoAte: number };
const g = globalThis as typeof globalThis & { __deskcommWahaIngestao?: Estado };
const estado = () => (g.__deskcommWahaIngestao ??= {
  mensagemAtiva: false, replayAtivo: false, recuoAte: 0,
});

export function contencaoDeReplicaUnica(): boolean {
  return process.env.WAHA_INGESTAO_REPLICA_UNICA === "true";
}

export function ehEventoDeMensagem(evento: string | undefined | null): boolean {
  return evento === "message" || evento === "message.any";
}

export function podeIngerirMensagem(): boolean {
  const s = estado();
  return !s.mensagemAtiva && Date.now() >= s.recuoAte;
}

export function tentarIniciarMensagem(): (() => void) | null {
  if (!podeIngerirMensagem()) return null;
  const s = estado();
  s.mensagemAtiva = true;
  return () => { s.mensagemAtiva = false; };
}

export function recuarIngestao(): void {
  const s = estado();
  s.recuoAte = Math.max(s.recuoAte, Date.now() + RECUO_INGESTAO_MS);
}

export function tentarIniciarReplay(): (() => void) | null {
  const s = estado();
  if (s.replayAtivo || !podeIngerirMensagem()) return null;
  s.replayAtivo = true;
  return () => { s.replayAtivo = false; };
}

/** Isolamento dos testes unitarios. Nunca chamado nas rotas reais. */
export function limparControleDeIngestao(): void {
  delete g.__deskcommWahaIngestao;
}
