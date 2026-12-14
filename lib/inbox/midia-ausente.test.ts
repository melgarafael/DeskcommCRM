import { describe, expect, it } from "vitest";

import { estadoDaMidiaAusente, midiaSemArquivo } from "@/lib/inbox/midia-ausente";
import type { Message } from "@/lib/types/messaging";

/**
 * #6156 — UM TEXTO SÓ NÃO SERVE PARA OS ESTADOS DO ARQUIVO AUSENTE.
 *
 * O parecer na issue mediu os estados que a importação de histórico grava
 * (`lib/channels/historico/mapear.ts`, `rodada.ts`) e o `failed` do worker (a
 * mesma régua do MCP): em cada um o operador age diferente. `pendente` é arquivo
 * A CAMINHO — dizer "não está no CRM" ali faria pedir de novo o que chega
 * sozinho; `fora_do_escopo` é "veja no celular"; `indisponivel`/`failed` é "não
 * vem mais".
 *
 * `expired` NÃO é caso deste módulo: a retenção tem o aviso próprio, com os dias.
 */

function msg(over: Partial<Message> = {}): Message {
  return {
    id: "m1",
    organization_id: "o1",
    conversation_id: "c1",
    channel_session_id: "s1",
    contact_id: "ct1",
    external_id: null,
    type: "audio",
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

const TIPOS_DE_ARQUIVO = ["audio", "image", "video", "document", "sticker"] as const;

describe("estadoDaMidiaAusente: o motivo do vão muda o texto", () => {
  it.each(TIPOS_DE_ARQUIVO)("%s sem arquivo e sem marcador: não está no CRM", (type) => {
    expect(estadoDaMidiaAusente(msg({ type }))).toBe("sem_arquivo");
  });

  it.each(["pendente", "solicitada"] as const)(
    "media_status %s: o arquivo ainda está vindo",
    (status) => {
      expect(estadoDaMidiaAusente(msg({ metadata: { media_status: status } }))).toBe("trazendo");
    },
  );

  it("fora_do_escopo: o arquivo existe, mas fora daqui", () => {
    expect(estadoDaMidiaAusente(msg({ type: "video", metadata: { media_status: "fora_do_escopo" } })))
      .toBe("fora_do_crm");
  });

  it.each(["indisponivel", "failed"] as const)("media_status %s: o arquivo não vem mais", (status) => {
    expect(estadoDaMidiaAusente(msg({ metadata: { media_status: status } }))).toBe("sem_arquivo");
  });

  it("marcador desconhecido cai no honesto: não está aqui", () => {
    expect(estadoDaMidiaAusente(msg({ metadata: { media_status: "status-que-nao-existe" } })))
      .toBe("sem_arquivo");
  });
});

describe("estadoDaMidiaAusente: quando NÃO há vão a explicar", () => {
  it("com media_url não há aviso", () => {
    expect(estadoDaMidiaAusente(msg({ type: "image", media_url: "https://x/1.jpg" }))).toBeNull();
  });

  it("com media_storage_path não há aviso", () => {
    expect(estadoDaMidiaAusente(msg({ type: "image", media_storage_path: "o1/c1/1.jpg" }))).toBeNull();
  });

  it("expirada: a régua é a da retenção, não esta", () => {
    const expirada = msg({ type: "image", metadata: { media_status: "expired" } });
    expect(estadoDaMidiaAusente(expirada)).toBeNull();
    expect(midiaSemArquivo(expirada)).toBe(false);
  });

  it("tipo que não é arquivo (texto, contato) fica fora", () => {
    expect(estadoDaMidiaAusente(msg({ type: "text" }))).toBeNull();
    expect(estadoDaMidiaAusente(msg({ type: "contact" }))).toBeNull();
    expect(estadoDaMidiaAusente(msg({ type: "reaction" }))).toBeNull();
  });
});
