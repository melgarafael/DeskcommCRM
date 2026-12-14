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

import { requireRole } from "@/lib/auth/require-role";
import { ORG_ID, authOk, makeDb } from "@/tests/helpers/stages-db-double";

/**
 * A PORTA recusa a ação `reply_private_comment` fora do gatilho de comentário
 * (#5932) — na criação e no PATCH parcial.
 *
 * O caso que a rota existe para fechar é o PATCH que troca SÓ o gatilho: o
 * schema do update não vê as ações gravadas, então só o par MESCLADO (gatilho
 * novo + ações antigas) descobre que a regra vai salvar e falhar em toda
 * execução. O mesmo vale para o PATCH que troca SÓ as ações de uma regra de
 * lead. A criação já é barrada pelo schema, com a frase do recorte nos detalhes.
 */
const RULE_ID = "77777777-7777-4777-8777-777777777777";

const ACAO = {
  type: "reply_private_comment",
  config: { template: "Oi {{primeiro_nome}}, mandei o link." },
};

function reqPost(body: unknown) {
  return new NextRequest("http://localhost/api/v1/automation-rules", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

function reqPatch(body: unknown) {
  return new NextRequest(`http://localhost/api/v1/automation-rules/${RULE_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

const ctx = { params: Promise.resolve({ id: RULE_ID }) };

function db(rule: Record<string, unknown>) {
  return makeDb({
    automationRules: [
      {
        id: RULE_ID,
        organization_id: ORG_ID,
        name: "Regra antiga",
        trigger_event: "instagram.comment",
        trigger_config: { posts: [], palavras: ["QUERO"] },
        conditions: [],
        actions: [ACAO],
        is_active: true,
        ...rule,
      },
    ],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST — a ação fora do comentário", () => {
  it("é recusada com a frase do recorte nos detalhes, e NENHUMA regra é gravada", async () => {
    authOk();
    const banco = db({});
    const { POST } = await import("./route");

    const res = await POST(
      reqPost({
        name: "Responde no privado",
        trigger_event: "lead.created",
        conditions: [],
        actions: [ACAO],
        trigger_config: {},
      }),
    );
    const corpo = (await res.json()) as { error: { code: string; message: string; details?: unknown } };

    expect(res.status).toBe(400);
    expect(JSON.stringify(corpo.error.details)).toContain("só existe no gatilho de comentário");
    expect(banco.escritas).toEqual([]);
  });

  it("controle positivo: no comentário, com palavras, a regra é criada", async () => {
    authOk();
    const banco = db({});
    const { POST } = await import("./route");

    const res = await POST(
      reqPost({
        name: "Responde no privado",
        trigger_event: "instagram.comment",
        conditions: [],
        actions: [ACAO],
        trigger_config: { posts: [], palavras: ["QUERO"] },
      }),
    );

    expect(res.status).toBe(201);
    expect(banco.escritas.some((e) => e.table === "automation_rules" && e.tipo === "insert")).toBe(true);
  });
});

describe("PATCH — o par MESCLADO com a regra gravada", () => {
  it("trocar SÓ o gatilho de uma regra que tem a ação → 400, sem escrita", async () => {
    authOk();
    const banco = db({});
    const { PATCH } = await import("./[id]/route");

    const res = await PATCH(reqPatch({ trigger_event: "lead.created" }), ctx);
    const corpo = (await res.json()) as { error: { message: string } };

    expect(res.status).toBe(400);
    expect(corpo.error.message).toContain("só existe no gatilho de comentário");
    expect(banco.escritas).toEqual([]);
  });

  it("trocar SÓ as ações de uma regra de lead → 400, sem escrita", async () => {
    authOk();
    const banco = db({ trigger_event: "lead.created", trigger_config: {} });
    const { PATCH } = await import("./[id]/route");

    const res = await PATCH(reqPatch({ actions: [ACAO] }), ctx);
    const corpo = (await res.json()) as { error: { message: string } };

    expect(res.status).toBe(400);
    expect(corpo.error.message).toContain("só existe no gatilho de comentário");
    expect(banco.escritas).toEqual([]);
  });

  it("trocar o gatilho E as ações juntos para o comentário → 200", async () => {
    authOk();
    const banco = db({ trigger_event: "lead.created", trigger_config: {} });
    const { PATCH } = await import("./[id]/route");

    const res = await PATCH(
      reqPatch({
        trigger_event: "instagram.comment",
        trigger_config: { posts: [], palavras: ["QUERO"] },
        actions: [ACAO],
      }),
      ctx,
    );

    expect(res.status).toBe(200);
    expect(banco.escritas.some((e) => e.table === "automation_rules" && e.tipo === "update")).toBe(true);
  });

  it("ligar/desligar a regra antiga continua passando (o interruptor não mexe na ação)", async () => {
    authOk();
    const banco = db({});
    const { PATCH } = await import("./[id]/route");

    const res = await PATCH(reqPatch({ is_active: true }), ctx);

    expect(res.status).toBe(200);
    expect(banco.escritas.some((e) => e.table === "automation_rules" && e.tipo === "update")).toBe(true);
  });
});
it.each(["POST", "PATCH"])(
  "%s explica em espanhol por que a ação precisa ser direta",
  async (metodo) => {
    authOk();
    const auth = await requireRole("manager");
    if (!auth.ok) throw new Error("sem autorização no dublê");
    vi.mocked(requireRole).mockResolvedValue({ ...auth, user: { ...auth.user, idioma: "es" } });
    const banco = db({});
    const body = {
      name: "Decisão com DM",
      trigger_event: "instagram.comment",
      trigger_config: { posts: [], palavras: ["QUERO"] },
      conditions: [],
      actions: [
        {
          type: "ai_decide",
          config: {
            custo_de_token: true,
            instrucao: "Escolha a resposta",
            opcoes: [
              { id: "a", rotulo: "Responder", acao: ACAO },
              { id: "b", rotulo: "Etiquetar", acao: { type: "add_tag", config: { tags: ["x"] } } },
            ],
          },
        },
      ],
    };
    const res =
      metodo === "POST"
        ? await (await import("./route")).POST(reqPost(body))
        : await (await import("./[id]/route")).PATCH(reqPatch(body), ctx);
    expect(res.status).toBe(400);
    const { error } = await res.json();
    expect(error.details.fieldErrors.actions[0]).toContain(
      "no puede formar parte de una decisión de la IA",
    );
    expect(banco.escritas).toEqual([]);
  },
);
