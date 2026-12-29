import { describe, expect, it } from "vitest";

import { listContactsHandler } from "@/app/api/v1/contacts/_handler";
import { queryDaExportacao } from "@/lib/contacts/exportar";
import { contactListQuerySchema } from "@/lib/schemas/contacts";

/** `GET /api/v1/contacts?responsavel=<id>|ninguem` — os contatos de uma pessoa, ou de ninguém. */

const ORG = "11111111-1111-4111-8111-111111111111";
const EU = "22222222-2222-4222-8222-222222222222";
const SOCIO = "33333333-3333-4333-8333-333333333333";

function contato(id: string) {
  return {
    id,
    organization_id: ORG,
    kind: "person",
    name: null,
    display_name: "Cliente",
    email: null,
    email_normalized: null,
    phone_number: "+5511999999999",
    cpf_hash: null,
    birthdate: null,
    is_blocked: false,
    blocked_reason: null,
    is_personal: false,
    is_anonymized: false,
    anonymized_at: null,
    is_merged_into: null,
    merged_at: null,
    consent: {},
    tags: [],
    source: "manual",
    source_metadata: {},
    custom_fields: {},
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
    last_activity_at: "2026-10-02T00:00:00.000Z",
    first_service_at: null,
  };
}

/**
 * Fake que HONRA os filtros `.eq()` (não só registra): sem isso, o teste
 * provaria a chamada, não o comportamento.
 */
function banco() {
  const linhas = [
    { ...contato("ct-meu"), carteira_user_id: EU },
    { ...contato("ct-do-socio"), carteira_user_id: SOCIO },
    { ...contato("ct-sem-dono"), carteira_user_id: null },
  ];
  return {
    from: (tabela: string) => ({
      select: () => {
        if (tabela === "conversations") {
          const q: {
            eq: () => unknown;
            in: () => unknown;
            order: () => Promise<{ data: unknown[]; error: null }>;
          } = {
            eq: () => q,
            in: () => q,
            order: () => Promise.resolve({ data: [], error: null }),
          };
          return q;
        }
        const filtros: Array<(r: Record<string, unknown>) => boolean> = [];
        const q: {
          eq: (coluna: string, valor: unknown) => unknown;
          is: (coluna: string, valor: unknown) => unknown;
          or: () => unknown;
          contains: () => unknown;
          order: () => unknown;
          limit: () => unknown;
          then: (ok: (v: unknown) => unknown) => unknown;
        } = {
          eq: (coluna, valor) => {
            filtros.push((r) => r[coluna] === valor);
            return q;
          },
          is: (coluna, valor) => {
            filtros.push((r) => r[coluna] === valor);
            return q;
          },
          or: () => q,
          contains: () => q,
          order: () => q,
          limit: () => q,
          then: (ok) =>
            Promise.resolve({
              data: linhas.filter((r) =>
                filtros.every((f) => f(r as unknown as Record<string, unknown>)),
              ),
              error: null,
            }).then(ok),
        };
        return q;
      },
    }),
  } as never;
}

const ctx = () =>
  ({ organization_id: ORG, actor: { type: "user", id: EU }, requestId: "req-1" }) as never;

const lista = async (bruto: Record<string, string>) =>
  (await listContactsHandler(banco(), ctx(), contactListQuerySchema.parse(bruto))).contacts
    .map((c) => c.id)
    .sort();

describe("?responsavel", () => {
  it("com o id de uma pessoa, só os contatos dela", async () => {
    expect(await lista({ responsavel: SOCIO })).toEqual(["ct-do-socio"]);
  });

  it("ninguem: só os contatos sem responsável", async () => {
    expect(await lista({ responsavel: "ninguem" })).toEqual(["ct-sem-dono"]);
  });

  it("controle: sem o parâmetro vêm todos", async () => {
    expect(await lista({})).toEqual(["ct-do-socio", "ct-meu", "ct-sem-dono"]);
  });

  it("valor inventado é recusado", () => {
    expect(contactListQuerySchema.safeParse({ responsavel: "eu" }).success).toBe(false);
  });

  it("a exportação leva o mesmo filtro da tela", () => {
    const qs = new URLSearchParams(queryDaExportacao("csv", { responsavel: SOCIO }));
    expect(qs.get("responsavel")).toBe(SOCIO);
  });
});
