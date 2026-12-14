import { describe, expect, it } from "vitest";

import { balaoVazio, semBaloesVazios } from "@/lib/inbox/baloes-vazios";
import { separarReacoes } from "@/lib/inbox/reacoes-no-fio";
import type { Message } from "@/lib/types/messaging";

/**
 * #6156 — A LINHA DE TEXTO SEM CORPO NÃO VIRA BALÃO, MAS A QUE ALGUÉM APONTA
 * CONTINUA.
 *
 * O histórico importado trouxe `text` com `body` vazio: a bolha mostrava só a
 * hora. Escondê-la dentro do próprio balão (`return null`) tirava do DOM o
 * `data-message-id` que o "ir até a citada" e a âncora de recuperação procuram —
 * citação sem alvo e reação sem lugar. A filtragem é da MONTAGEM, e é ela que
 * preserva a linha apontada.
 */

function msg(over: Partial<Message> = {}): Message {
  return {
    id: "m1",
    organization_id: "o1",
    conversation_id: "c1",
    channel_session_id: "s1",
    contact_id: "ct1",
    external_id: null,
    type: "text",
    direction: "inbound",
    status: "delivered",
    ack: null,
    error_code: null,
    error_message: null,
    body: null,
    media_url: null,
    media_mime: null,
    media_size_bytes: null,
    media_storage_path: null,
    sent_via: null,
    sent_by_user_id: null,
    sent_at: "2026-12-13T12:00:00.000Z",
    delivered_at: null,
    read_at: null,
    metadata: null,
    edited_at: null,
    revoked_at: null,
    reply_to_message_id: null,
    created_at: "2026-12-13T12:00:00.000Z",
    ...over,
  } as Message;
}

const ids = (lista: Message[]) => lista.map((m) => m.id);

describe("balaoVazio: o que é conteúdo continua balão", () => {
  it("texto com corpo não é vazio", () => {
    expect(balaoVazio(msg({ body: "oi" }))).toBe(false);
  });

  it("texto sem corpo, sem nada mais, é vazio", () => {
    expect(balaoVazio(msg({ body: "" }))).toBe(true);
    expect(balaoVazio(msg({ body: "   \n  " }))).toBe(true);
    expect(balaoVazio(msg({ body: null }))).toBe(true);
  });

  it("citação é conteúdo — a linha pode ser só a citação", () => {
    expect(balaoVazio(msg({ reply_to_message_id: "m0" }))).toBe(false);
  });

  it("mídia é conteúdo, mesmo sem corpo (áudio sem legenda)", () => {
    expect(balaoVazio(msg({ type: "audio", media_url: "https://x/a.ogg" }))).toBe(false);
    expect(balaoVazio(msg({ type: "image", media_storage_path: "o1/c1/a.jpg" }))).toBe(false);
  });

  it("apagada, oculta, parada sem conexão e falha têm selo próprio", () => {
    expect(balaoVazio(msg({ revoked_at: "2026-12-13T12:01:00.000Z" }))).toBe(false);
    expect(balaoVazio(msg({ metadata: { crm_hidden_at: "2026-12-13T12:01:00.000Z" } }))).toBe(false);
    expect(balaoVazio(msg({ status: "queued", metadata: { queued_reason: "sem_conexao" } }))).toBe(false);
    expect(balaoVazio(msg({ status: "failed" }))).toBe(false);
  });

  it("otimista em fila não tem o selo de 'parada' — esse continua vazio", () => {
    expect(
      balaoVazio(msg({ status: "queued", metadata: { queued_reason: "sem_conexao", _optimistic: true } })),
    ).toBe(true);
  });

  it("anúncio e localização são cartões, não texto", () => {
    expect(
      balaoVazio(msg({ metadata: { anuncio: { titulo: "Oferta", source_id: "s1", source_type: "ad" } } })),
    ).toBe(false);
    expect(balaoVazio(msg({ type: "location", metadata: undefined }))).toBe(false);
  });
});

describe("semBaloesVazios: quem some e quem fica", () => {
  it("remove a linha vazia que ninguém aponta", () => {
    const lista = [msg({ id: "m1", body: "oi" }), msg({ id: "m2", body: "" })];
    expect(ids(semBaloesVazios(lista))).toEqual(["m1"]);
  });

  it("CONTROLE: a mesma lista sem a linha vazia passa igual — o filtro não toca o resto", () => {
    const lista = [msg({ id: "m1", body: "oi" }), msg({ id: "m3", type: "audio", media_url: "https://x/a.ogg" })];
    expect(ids(semBaloesVazios(lista))).toEqual(["m1", "m3"]);
  });

  it("preserva a linha vazia que outra mensagem CITA", () => {
    const lista = [
      msg({ id: "m1", body: "" }),
      msg({ id: "m2", body: "sobre aquilo", reply_to_message_id: "m1" }),
    ];
    expect(ids(semBaloesVazios(lista))).toEqual(["m1", "m2"]);
  });

  it("preserva a linha vazia que tem REAÇÃO apontando para ela", () => {
    const lista = [
      msg({ id: "m1", body: "" }),
      msg({
        id: "r1",
        type: "reaction",
        reply_to_message_id: "m1",
        metadata: { reaction: { emoji: "👍", author: "ct1" } },
      }),
    ];
    expect(ids(semBaloesVazios(lista))).toEqual(["m1", "r1"]);
  });

  it("preserva a âncora de recuperação — a rolagem está voltando justamente a ela", () => {
    const lista = [msg({ id: "m1", body: "oi" }), msg({ id: "m2", body: "" })];
    expect(ids(semBaloesVazios(lista, { preservar: "m2" }))).toEqual(["m1", "m2"]);
  });

  it("não muda nada quando não há linha vazia", () => {
    const lista = [msg({ id: "m1", body: "oi" }), msg({ id: "m2", body: "tudo bem?" })];
    expect(semBaloesVazios(lista)).toEqual(lista);
  });
});

describe("a montagem do fio: separarReacoes sobre a lista filtrada", () => {
  it("o fio não leva balão vazio, e a reação continua no alvo preservado", () => {
    const lista = [
      msg({ id: "m1", body: "" }),
      msg({
        id: "r1",
        type: "reaction",
        reply_to_message_id: "m1",
        metadata: { reaction: { emoji: "❤️", author: "ct1" } },
      }),
      msg({ id: "m2", body: "chegou" }),
      msg({ id: "m3", body: "  " }),
    ];
    const { falas, reacoesPorAlvo } = separarReacoes(semBaloesVazios(lista));
    expect(ids(falas)).toEqual(["m1", "m2"]);
    expect(reacoesPorAlvo.get("m1")).toEqual([{ emoji: "❤️", direction: "inbound" }]);
  });
});
