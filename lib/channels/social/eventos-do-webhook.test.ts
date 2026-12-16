/**
 * A MARCA DE QUE A ASSINATURA JÁ PEDE OS COMENTÁRIOS (#6317).
 *
 * O provedor não devolve os eventos de uma assinatura na listagem
 * (`webhooks/settings` só é lido em `_id`, `url` e `isActive`), então a prova
 * de que uma conexão pede `comment.received` é a lista que o CRM gravou em
 * `metadata.social_webhook_events` ao criar ou ressincronizar a assinatura.
 *
 * Ausente OU sem a lista atual = conexão anterior ao #6283: o provedor não
 * entrega comentário nenhum até alguém clicar em "Ressincronizar webhook".
 */
import { describe, expect, it } from "vitest";

import { EVENTOS_DO_WEBHOOK_SOCIAL, assinaturaTemOsEventos } from "./eventos-do-webhook";

describe("assinatura social tem os eventos atuais", () => {
  it("a lista atual inclui o evento de comentário", () => {
    expect(EVENTOS_DO_WEBHOOK_SOCIAL).toContain("comment.received");
  });

  it("metadata com a lista atual está em dia", () => {
    expect(
      assinaturaTemOsEventos({ social_webhook_events: [...EVENTOS_DO_WEBHOOK_SOCIAL] }),
    ).toBe(true);
  });

  it("metadata sem a chave é conexão antiga", () => {
    expect(assinaturaTemOsEventos({ social_webhook_id: "wh-1" })).toBe(false);
    expect(assinaturaTemOsEventos(null)).toBe(false);
  });

  it("metadata com a lista antiga, sem comment.received, também está desatualizada", () => {
    expect(
      assinaturaTemOsEventos({
        social_webhook_events: [
          "message.received",
          "message.sent",
          "message.delivered",
          "message.read",
          "message.failed",
        ],
      }),
    ).toBe(false);
  });
});
