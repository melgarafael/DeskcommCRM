import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptRuleActionSecrets: async (_admin: unknown, actions: unknown) => actions,
}));

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

/**
 * #6019 — DUPLICAR AUTOMAÇÃO: A CÓPIA NASCE PAUSADA.
 *
 * O que cada caso discrimina:
 *
 *   1. o insert leva gatilho, configuração, condições e ações da original, e o
 *      nome sufixado — mas NÃO leva o estado de execução: `is_active: false`,
 *      `run_count: 0`, `last_run_at: null`. Uma cópia que herdasse `is_active`
 *      seria uma segunda regra disparando junto com a original, e o contador
 *      mentiria sobre execuções que nunca aconteceram;
 *   2. id de OUTRA organização responde 404 (não 403 com dado): o id não é
 *      chave global, e o 403 contaria que ele existe;
 *   3. papel abaixo de gerente é recusado pelo `requireRole`, sem tocar o banco;
 *   4. o nome cabe no teto de 120 do schema de criação (`createAutomationRuleSchema`).
 *
 * O banco é um DOUBLE LOCAL (nada de `tests/helpers/stages-db-double`): a rota
 * faz uma leitura (`from().select().eq().eq().maybeSingle()`) e uma escrita
 * (`from().insert().select().single()`), e é só isso que este arquivo imita.
 */

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const RULE_ID = "44444444-4444-4444-8444-444444444444";
const COPIA_ID = "55555555-5555-4555-8555-555555555555";

type Linha = Record<string, unknown>;
type Escrita = { tabela: string; tipo: "insert"; dados: Linha };

/** O double: uma tabela só, com a leitura por id+org e o insert que devolve a linha. */
function dbDuplo(regra: Linha | null) {
  const escritas: Escrita[] = [];
  const leituras: Array<{ tabela: string; colunas: string }> = [];

  const client = {
    from(tabela: string) {
      return {
        select(colunas: string) {
          leituras.push({ tabela, colunas });
          return {
            eq(colunaA: string, valorA: unknown) {
              return {
                eq(colunaB: string, valorB: unknown) {
                  return {
                    maybeSingle: async () => {
                      if (!regra) return { data: null, error: null };
                      const achou = regra[colunaA] === valorA && regra[colunaB] === valorB;
                      return { data: achou ? regra : null, error: null };
                    },
                  };
                },
              };
            },
          };
        },
        insert(dados: Linha) {
          escritas.push({ tabela, tipo: "insert", dados });
          return {
            select: () => ({
              single: async () => ({ data: { ...dados, id: COPIA_ID }, error: null }),
            }),
          };
        },
      };
    },
  };

  return { client, escritas, leituras };
}

function regra(extra: Linha = {}): Linha {
  return {
    id: RULE_ID,
    organization_id: ORG_ID,
    name: "Boas-vindas do site",
    trigger_event: "lead.created",
    trigger_config: { webhook_source_id: null },
    conditions: [{ field: "lead.tags", op: "contains", value: "site" }],
    actions: [{ type: "send_whatsapp", config: { text: "Oi!" } }],
    is_active: true,
    run_count: 42,
    last_run_at: "2026-01-02T03:04:05Z",
    ...extra,
  };
}

function montar(regraGravada: Linha | null = regra()) {
  const db = dbDuplo(regraGravada);
  vi.mocked(createClient).mockResolvedValue(db.client as never);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER_ID, idioma: "pt-BR" },
    org: { orgId: ORG_ID },
  } as never);
  return db;
}

function reqDuplicate(id = RULE_ID) {
  return new NextRequest(`http://localhost/api/v1/automation-rules/${id}/duplicate`, {
    method: "POST",
  });
}

function ctx(id = RULE_ID) {
  return { params: Promise.resolve({ id }) };
}

function inserida(db: ReturnType<typeof dbDuplo>): Linha {
  const escrita = db.escritas.find((e) => e.tabela === "automation_rules" && e.tipo === "insert");
  expect(escrita, "a rota não inseriu nenhuma regra").toBeDefined();
  return escrita!.dados;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
});

describe("POST /api/v1/automation-rules/[id]/duplicate — a cópia nasce pausada (#6019)", () => {
  it("201: copia nome sufixado, gatilho, trigger_config, condições e ações — pausada e zerada", async () => {
    const db = montar();
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());
    const corpo = (await res.json()) as { data: Linha };

    expect(res.status).toBe(201);
    expect(corpo.data.id).toBe(COPIA_ID);

    const dados = inserida(db);
    expect(dados).toEqual(
      expect.objectContaining({
        organization_id: ORG_ID,
        created_by_user_id: USER_ID,
        name: "Boas-vindas do site (cópia)",
        trigger_event: "lead.created",
        trigger_config: { webhook_source_id: null },
        // O ESTADO DE EXECUÇÃO não é herdado.
        is_active: false,
        run_count: 0,
        last_run_at: null,
      }),
    );
    // Ações e condições são as MESMAS da original, verbatim.
    expect(dados.actions).toEqual(regra().actions);
    expect(dados.conditions).toEqual(regra().conditions);
    // `last_change_*` não é copiado: o insert deixa os defaults do banco.
    expect(dados).not.toHaveProperty("last_change_actor_kind");
    expect(dados).not.toHaveProperty("last_change_at");
  });

  it("o corpo do insert NÃO repassa is_active true da original", async () => {
    const db = montar(regra({ is_active: true }));
    const { POST } = await import("./route");

    await POST(reqDuplicate(), ctx());

    const dados = inserida(db);
    expect(dados.is_active).not.toBe(true);
    expect(dados.is_active).toBe(false);
  });

  it("audita `automation.rule_duplicated` com o id da origem e o da cópia", async () => {
    montar();
    const { POST } = await import("./route");

    await POST(reqDuplicate(), ctx());

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "automation.rule_duplicated",
        organizationId: ORG_ID,
        actorUserId: USER_ID,
        resourceType: "automation_rule",
        resourceId: COPIA_ID,
        metadata: expect.objectContaining({ source_rule_id: RULE_ID, duplicate_rule_id: COPIA_ID }),
      }),
    );
  });

  it("regra de OUTRA organização → 404 'Regra não encontrada.' e nada gravado", async () => {
    const db = montar(regra({ organization_id: OUTRA_ORG }));
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());
    const corpo = (await res.json()) as { error: { code: string; message: string } };

    expect(res.status).toBe(404);
    expect(corpo.error.code).toBe("not_found");
    expect(corpo.error.message).toBe("Regra não encontrada.");
    expect(db.escritas).toEqual([]);
  });

  it("sem papel de gerente → 403 e nenhuma leitura/escrita", async () => {
    const db = montar();
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden_role" } }), { status: 403 }),
    } as never);
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());

    expect(res.status).toBe(403);
    expect(db.leituras).toEqual([]);
    expect(db.escritas).toEqual([]);
  });

  it("nome no teto de 120 continua terminando em ' (cópia)'", async () => {
    const db = montar(regra({ name: "x".repeat(120) }));
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());

    expect(res.status).toBe(201);
    const nome = inserida(db).name as string;
    expect(nome.length).toBeLessThanOrEqual(120);
    expect(nome.endsWith(" (cópia)")).toBe(true);
  });
});
