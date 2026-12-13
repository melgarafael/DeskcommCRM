"use client";
import { useEffect, useSyncExternalStore } from "react";

import { apiClient } from "@/lib/api/client";
import type { NotaDoLead } from "@/lib/conversas/notas-do-lead";
import type { Note } from "@/lib/types/messaging";

/**
 * AS NOTAS DO LEAD — UMA FONTE para o fio e para a lateral (fork, 12/12).
 *
 * Um armazém de módulo, não react-query: o fio e a lateral também renderizam
 * isolados (testes, prévias) sem provider, e os dois precisam ler a MESMA
 * resposta. Por conversa:
 *
 *  - `servidor`: a resposta de `GET /conversations/[id]/notas-do-lead` — UMA
 *    leitura por abertura (o segundo leitor encontra a leitura em curso ou
 *    fresca e não dispara outra);
 *  - `locais`: as notas DESTA conversa como o fio as tem agora
 *    (`useConversationNotes`, ao vivo), publicadas pelo fio. É por elas que a
 *    lateral acompanha criar e apagar sem reler a rota: nota criada ou apagada
 *    aqui só muda as desta conversa, nunca as das irmãs.
 *
 * Só leitura. Falha não derruba nada: sem toast, a lista fica vazia. Quem barra
 * é a rota (`requireRole("agent")`, o mesmo piso de `inbox.notes.view`).
 */

/** Quanto tempo a resposta vale antes de reabrir a conversa reler. */
const VALIDADE_MS = 30_000;

interface Entrada {
  notas: NotaDoLead[];
  carregadoEm: number;
  carregando: boolean;
}

const VAZIO: NotaDoLead[] = [];
const servidor = new Map<string, Entrada>();
const locais = new Map<string, Note[]>();
const ouvintes = new Set<() => void>();
let versao = 0;
/** Quem leu (usuário:organização). Trocou → o armazém é zerado antes de ler. */
let escopoAtual: string | null = null;

function avisar(): void {
  versao += 1;
  for (const f of ouvintes) f();
}

function assinar(f: () => void): () => void {
  ouvintes.add(f);
  return () => {
    ouvintes.delete(f);
  };
}

const lerVersao = () => versao;

/** Lê a rota, a menos que já haja leitura em curso ou fresca para a conversa. */
export function carregarNotasDoLead(conversationId: string, agora: number = Date.now()): void {
  const atual = servidor.get(conversationId);
  if (atual?.carregando) return;
  if (atual && agora - atual.carregadoEm < VALIDADE_MS) return;
  servidor.set(conversationId, { notas: atual?.notas ?? VAZIO, carregadoEm: atual?.carregadoEm ?? 0, carregando: true });
  // `Promise.resolve().then`: um `apiClient` dublado que devolve algo que não é
  // promessa vira erro capturado abaixo, e não exceção no render.
  Promise.resolve()
    .then(() => apiClient.get<{ data: NotaDoLead[] }>(`/api/v1/conversations/${conversationId}/notas-do-lead`))
    .then((res) => {
      servidor.set(conversationId, {
        notas: Array.isArray(res?.data) ? res.data : VAZIO,
        carregadoEm: Date.now(),
        carregando: false,
      });
      avisar();
    })
    .catch(() => {
      // Silencioso, e sem martelar a rota: a falha também conta como leitura.
      servidor.set(conversationId, { notas: atual?.notas ?? VAZIO, carregadoEm: Date.now(), carregando: false });
      avisar();
    });
}

/**
 * Todas as notas do lead vistas desta conversa (desta, irmãs, negócio), como o servidor devolveu.
 *
 * `podeLer` é o piso de `inbox.notes.view` (agent+, ou admin de plataforma fora
 * de acompanhamento), calculado por quem chama a partir do papel — os dublês de
 * `useAuth` dos testes do fio e da lateral não expõem `usePermission`. Abaixo
 * dele (viewer, suporte só leitura) a rota nem é chamada: é o mesmo
 * comportamento das notas desta conversa, que também não carregam aí.
 */
export function useNotasDoLead(
  conversationId: string | null,
  podeLer: boolean = true,
  escopo: string | null = null,
): NotaDoLead[] {
  useSyncExternalStore(assinar, lerVersao, lerVersao);
  useEffect(() => {
    // Trocou de usuário ou de organização (inclusive entrar/sair de
    // acompanhamento): nada lido antes serve, nem como cache.
    if (escopo !== null && escopo !== escopoAtual) {
      if (escopoAtual !== null) {
        servidor.clear();
        locais.clear();
      }
      escopoAtual = escopo;
    }
    if (conversationId && podeLer) carregarNotasDoLead(conversationId);
  }, [conversationId, podeLer, escopo]);
  if (!podeLer) return VAZIO;
  return (conversationId && servidor.get(conversationId)?.notas) || VAZIO;
}

const assinatura = (notas: Note[]) => notas.map((n) => n.id).join(",");

/**
 * O fio publica as notas desta conversa como as tem agora (ao vivo). Só avisa
 * quem lê quando o CONJUNTO muda (nota criada/apagada): o hook de notas devolve
 * um `[]` novo a cada render enquanto carrega, e avisar a cada render faria o
 * fio e a lateral se rerenderizarem em laço.
 */
export function usePublicarNotasDaConversa(conversationId: string | null, notas: Note[]): void {
  useEffect(() => {
    if (!conversationId) return;
    const antes = locais.get(conversationId);
    if (antes && assinatura(antes) === assinatura(notas)) return;
    locais.set(conversationId, notas);
    avisar();
  }, [conversationId, notas]);
  useEffect(() => {
    if (!conversationId) return;
    return () => {
      locais.delete(conversationId);
      avisar();
    };
  }, [conversationId]);
}

/** As notas desta conversa publicadas pelo fio; `null` = o fio não está montado. */
export function useNotasDaConversaPublicadas(conversationId: string | null): Note[] | null {
  useSyncExternalStore(assinar, lerVersao, lerVersao);
  return (conversationId && locais.get(conversationId)) || null;
}

/** Só para testes: zera o armazém entre casos. */
export function __zerarNotasDoLead(): void {
  escopoAtual = null;
  servidor.clear();
  locais.clear();
  avisar();
}
