/**
 * O EFEITO DOS ESCOPOS DO CONSENTIMENTO NAS DUAS FERRAMENTAS (#5313).
 *
 * A tela de consentimento passou a conceder `contacts:write` e
 * `conversations:write` quando a pessoa marca, além de "Ler e alterar", a caixa
 * à parte (desmarcada de fábrica; doc de decisão 442, opção B). Este teste prova
 * o que isso MUDA na ponta, chamando as ferramentas com os escopos que a
 * conexão realmente leva:
 *
 *   • `escoposConcedidos("leitura_e_escrita", false)` — "Ler e alterar" sem a
 *     caixa, igual ao conector de antes: `crm_update_contact` vira PROPOSTA e
 *     `crm_close_conversation` RECUSA;
 *   • `escoposConcedidos("leitura_e_escrita", true)` — com a caixa: a ficha é
 *     gravada DIRETO e a conversa é encerrada de fato.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { McpContext } from "@/lib/mcp/types";
import { escoposConcedidos } from "@/lib/mcp/oauth/config";

const h = vi.hoisted(() => ({
  patch: vi.fn(),
  propor: vi.fn(),
  fechar: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => h.audit(...a) }));

vi.mock("@/app/api/v1/contacts/_handler", () => ({
  patchContactHandler: (...a: unknown[]) => h.patch(...a),
  listContactsHandler: vi.fn(),
  getContactHandler: vi.fn(),
}));

vi.mock("@/lib/contacts/proposta-de-dado", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, proporDadoDoContato: (...a: unknown[]) => h.propor(...a) };
});

vi.mock("@/app/api/v1/conversations/[id]/_handler", () => ({
  pausarIaHandler: vi.fn(),
  retomarIaHandler: vi.fn(),
  fecharConversaHandler: (...a: unknown[]) => h.fechar(...a),
  reabrirConversaHandler: vi.fn(),
}));

import { crmUpdateContact } from "./contacts";
import { crmCloseConversation } from "./comandos-de-conversa";

const ORG = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const CONVERSA = "44444444-4444-4444-8444-444444444444";

/** "Ler e alterar" sem a caixa: só os dois escopos `mcp`, como antes do #5313. */
const SEM_A_CAIXA = escoposConcedidos("leitura_e_escrita", false);

function ctx(escopos: readonly string[]): McpContext {
  return {
    organizationId: ORG,
    role: "agent",
    actor: { type: "user", id: "u-1" },
    apiTokenId: "tok-1",
    tokenScopes: escopos,
    requestId: "req-1",
    supabase: {} as never,
  };
}

const FICHA = {
  id: CONTATO,
  name: "Ana",
  display_name: "Ana",
  email: "ana@loja.test",
  phone_number: "+5511999999999",
  birthdate: null,
};

beforeEach(() => {
  h.patch.mockReset().mockResolvedValue(FICHA);
  h.propor.mockReset().mockResolvedValue({ criada: true, id: "prop-1", valorAnterior: null });
  h.fechar.mockReset().mockResolvedValue({ conversation: { id: CONVERSA, status: "closed" }, devolucao: null });
  h.audit.mockReset().mockResolvedValue(undefined);
});

describe("crm_update_contact: o escopo do consentimento decide o desfecho", () => {
  it("com a caixa à parte (#5313) a ficha é GRAVADA, não vira proposta", async () => {
    const r = (await crmUpdateContact.handler(
      { contact_id: CONTATO, phone_number: "+5511988887777" },
      ctx(escoposConcedidos("leitura_e_escrita", true)),
    )) as { atualizado: boolean; propostas?: unknown; contato?: { id: string } };

    expect(r.atualizado).toBe(true);
    expect(r.contato?.id).toBe(CONTATO);
    expect(r.propostas).toBeUndefined();
    expect(h.patch).toHaveBeenCalledTimes(1);
    expect(h.propor).not.toHaveBeenCalled();
    // O handler de produto recebe o telefone como veio da ferramenta.
    expect(h.patch.mock.calls[0]![3]).toEqual({ phone_number: "+5511988887777" });
  });

  it("'Ler e alterar' sem a caixa continua virando PROPOSTA", async () => {
    const r = (await crmUpdateContact.handler(
      { contact_id: CONTATO, phone_number: "+5511988887777" },
      ctx(SEM_A_CAIXA),
    )) as { atualizado: boolean; motivo: string; propostas?: { criada: boolean }[] };

    expect(r.atualizado).toBe(false);
    expect(r.motivo).toBe("sem_escopo_de_escrita");
    expect(r.propostas?.[0]?.criada).toBe(true);
    expect(h.patch).not.toHaveBeenCalled();
    expect(h.propor).toHaveBeenCalledTimes(1);
  });
});

describe("crm_close_conversation: o escopo do consentimento decide se executa", () => {
  it("com a caixa à parte (#5313) a conversa é ENCERRADA de fato", async () => {
    const r = (await crmCloseConversation.handler(
      { conversation_id: CONVERSA },
      ctx(escoposConcedidos("leitura_e_escrita", true)),
    )) as { status: string };

    expect(r.status).toBe("closed");
    expect(h.fechar).toHaveBeenCalledTimes(1);
    expect(h.fechar.mock.calls[0]![2]).toBe(CONVERSA);
  });

  it("'Ler e alterar' sem a caixa RECUSA por falta de conversations:write", async () => {
    await expect(
      crmCloseConversation.handler({ conversation_id: CONVERSA }, ctx(SEM_A_CAIXA)),
    ).rejects.toThrow(/conversations:write/);
    expect(h.fechar).not.toHaveBeenCalled();
  });
});
