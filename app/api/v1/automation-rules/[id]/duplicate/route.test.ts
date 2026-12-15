import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  ORG_ID,
  OUTRA_ORG,
  PIPE,
  USER_ID,
  authOk,
  etapa,
  funilRow,
  makeDb,
} from "@/tests/helpers/stages-db-double";

/**
 * #6019 — DUPLICAR AUTOMAÇÃO (A CÓPIA NASCE PAUSADA).
 *
 * O que estes casos provam, e por que cada um é discriminante:
 *
 *   1. a cópia leva gatilho/config/condições/ações e NÃO leva o estado de
 *      execução — uma cópia que herdasse `is_active` seria uma segunda regra
 *      disparando junto com a original (e o contador, mentindo sobre execuções
 *      que nunca aconteceram);
 *   2. o id de OUTRA organização responde 404 (não 403 com dado): o id não é
 *      chave global, e o 403 contaria que ele existe;
 *   3. a recusa de papel é a padrão do repo (`requireRole`), sem escrita;
 *   4. as duas recusas nomeadas do POST de criação valem aqui — a cópia não
 *      pode nascer com um dado que o cadastro hoje recusaria;
 *   5. o `secret_enc` do call_webhook é copiado VERBATIM: o teste compara o
 *      campo cifrado, não o valor em claro. Se a rota decifrasse e regravasse,
 *      o ciphertext mudaria (e o segredo passaria em claro pelo processo).
 */

const RULE_ID = "99999999-9999-4999-8999-999999999999";
const ETAPA_PERDA = "55555555-5555-4555-8555-555555555555";
const ETAPA_COMUM = "66666666-6666-4666-8666-666666666666";
const FONTE = "88888888-8888-4888-8888-888888888888";

function reqDuplicate(id = RULE_ID) {
  return new NextRequest(`http://localhost/api/v1/automation-rules/${id}/duplicate`, {
    method: "POST",
  });
}

function ctx(id = RULE_ID) {
  return { params: Promise.resolve({ id }) };
}

function regra(extra: Record<string, unknown> = {}) {
  return {
    id: RULE_ID,
    organization_id: ORG_ID,
    name: "Boas-vindas do site",
    trigger_event: "lead.created",
    conditions: [{ field: "lead.tags", op: "contains", value: "site" }],
    actions: [{ type: "send_whatsapp", config: { template_id: "tpl-1", text: "Oi!" } }],
    trigger_config: {},
    is_active: true,
    run_count: 42,
    last_run_at: "2026-01-02T03:04:05Z",
    created_at: "2025-12-01T00:00:00Z",
    updated_at: "2025-12-01T00:00:00Z",
    ...extra,
  };
}

function dbCom(extra: Record<string, unknown> = {}, opts: Parameters<typeof makeDb>[0] = {}) {
  return makeDb({ automationRules: [regra(extra)], ...opts });
}

function inserida(db: ReturnType<typeof makeDb>) {
  const escrita = db.escritas.find((e) => e.table === "automation_rules" && e.tipo === "insert");
  expect(escrita, "nenhuma regra foi inserida").toBeDefined();
  return escrita!.patch as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
});

describe("POST /api/v1/automation-rules/[id]/duplicate — a cópia (#6019)", () => {
  it("copia nome sufixado, gatilho, condições, ações e trigger_config — pausada e zerada", async () => {
    authOk();
    const db = dbCom();
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());
    const corpo = (await res.json()) as { data: Record<string, unknown> };

    expect(res.status).toBe(201);
    expect(corpo.data.id).toBeTruthy();

    const patch = inserida(db);
    expect(patch).toEqual(
      expect.objectContaining({
        organization_id: ORG_ID,
        created_by_user_id: USER_ID,
        name: "Boas-vindas do site (cópia)",
        trigger_event: "lead.created",
        trigger_config: {},
        // O ESTADO DE EXECUÇÃO não é herdado — é o que separa "duplicar" de
        // "rodar duas vezes sem ninguém saber".
        is_active: false,
        run_count: 0,
        last_run_at: null,
      }),
    );
    // As ações e as condições são as MESMAS do original, não uma reconstrução.
    expect(patch.actions).toEqual(regra().actions);
    expect(patch.conditions).toEqual(regra().conditions);
  });

  it("audita `automation.rule_duplicated` citando a regra de origem", async () => {
    authOk();
    dbCom();
    const { POST } = await import("./route");

    await POST(reqDuplicate(), ctx());

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "automation.rule_duplicated",
        organizationId: ORG_ID,
        actorUserId: USER_ID,
        resourceType: "automation_rule",
        metadata: expect.objectContaining({ source_rule_id: RULE_ID }),
      }),
    );
  });

  it("id de OUTRA organização → 404 e NENHUMA cópia (não vaza que o id existe)", async () => {
    authOk();
    const db = dbCom({ organization_id: OUTRA_ORG });
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());
    const corpo = (await res.json()) as { error: { code: string } };

    expect(res.status).toBe(404);
    expect(corpo.error.code).toBe("not_found");
    expect(db.escritas).toEqual([]);
  });

  it("papel insuficiente → a recusa padrão do repo, sem tocar no banco", async () => {
    const recusa = new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 });
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: recusa } as never);
    const db = dbCom();
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());

    expect(res.status).toBe(403);
    expect(db.escritas).toEqual([]);
  });

  it("support-write recusado → devolve a recusa ANTES de qualquer leitura/escrita", async () => {
    const recusa = new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 });
    vi.mocked(requireSupportWrite).mockResolvedValue(recusa as never);
    const db = dbCom();
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());

    expect(res.status).toBe(403);
    expect(requireRole).not.toHaveBeenCalled();
    expect(db.leituras).toEqual([]);
    expect(db.escritas).toEqual([]);
  });
});

describe("POST /api/v1/automation-rules/[id]/duplicate — as réguas do cadastro valem na cópia", () => {
  function dbComEtapas() {
    return makeDb({
      pipelines: [funilRow({ id: PIPE, name: "Funil comercial" })],
      stages: [
        etapa({ id: ETAPA_COMUM, name: "Triagem", position: 1000 }),
        etapa({ id: ETAPA_PERDA, name: "Perdido", position: 2000, is_lost: true }),
      ],
      automationRules: [
        regra({
          trigger_event: "lead.stage_changed",
          actions: [
            { type: "create_or_move_lead", config: { pipeline_id: PIPE, stage_id: ETAPA_PERDA } },
          ],
        }),
      ],
    });
  }

  it("ação para etapa de perda sem motivo → o MESMO 422 nomeado do POST, e nada gravado", async () => {
    authOk();
    const db = dbComEtapas();
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());
    const corpo = (await res.json()) as {
      error: { code: string; message: string; details?: unknown };
    };

    expect(res.status).toBe(422);
    expect(corpo.error.code).toBe("invalid_request");
    expect(corpo.error.message).toContain("Motivo da perda");
    expect(corpo.error.message).toContain("Perdido");
    expect(corpo.error.details).toEqual({ campo: "Motivo da perda" });
    expect(db.escritas).toEqual([]);
  });

  it("fonte de captação de OUTRA empresa → o MESMO 422 do POST, e nada gravado", async () => {
    authOk();
    const db = dbCom(
      { trigger_config: { webhook_source_id: FONTE } },
      { webhookSources: [{ id: FONTE, organization_id: OUTRA_ORG, name: "Fonte alheia" }] },
    );
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());
    const corpo = (await res.json()) as { error: { code: string; message: string } };

    expect(res.status).toBe(422);
    expect(corpo.error.message).toContain("não pertence a esta empresa");
    expect(db.escritas).toEqual([]);
  });

  it("fonte de captação da PRÓPRIA empresa → copia normalmente (controle positivo)", async () => {
    authOk();
    const db = dbCom(
      { trigger_config: { webhook_source_id: FONTE } },
      { webhookSources: [{ id: FONTE, organization_id: ORG_ID, name: "Fonte da casa" }] },
    );
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());

    expect(res.status).toBe(201);
    expect(inserida(db).trigger_config).toEqual({ webhook_source_id: FONTE });
  });
});

describe("POST /api/v1/automation-rules/[id]/duplicate — o segredo do call_webhook", () => {
  it("copias o `secret_enc` VERBATIM — o campo continua cifrado e igual ao original", async () => {
    authOk();
    const cifrado = "v1:AAABBBCCCciphertext==:iv";
    const resposta = [
      {
        type: "call_webhook",
        config: { url: "https://exemplo.test/hook", secret_enc: cifrado, secret_hint: "…" },
      },
    ];
    const db = dbCom({ actions: resposta });
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());
    expect(res.status).toBe(201);

    const patch = inserida(db);
    expect(patch.actions).toEqual(resposta);
    const gravado = JSON.stringify(patch.actions);
    // O campo CIFRADO é o mesmo — não um ciphertext novo, e muito menos o
    // segredo em claro. (Este teste não mocka `lib/webhooks/secrets`: se a rota
    // decifrasse/regravasse, o valor mudaria ou a chamada estouraria.)
    expect(gravado).toContain("secret_enc");
    expect(gravado).toContain(cifrado);
    expect(gravado).not.toContain("secret_plain");
  });
});

describe("POST /api/v1/automation-rules/[id]/duplicate — o nome da cópia", () => {
  it("duplicar de novo não repete o nome: a segunda cópia é « (cópia 2)»", async () => {
    authOk();
    const db = makeDb({
      automationRules: [
        regra(),
        regra({ id: "77777777-7777-4777-8777-777777777777", name: "Boas-vindas do site (cópia)" }),
      ],
    });
    const { POST } = await import("./route");

    const res = await POST(reqDuplicate(), ctx());

    expect(res.status).toBe(201);
    expect(inserida(db).name).toBe("Boas-vindas do site (cópia 2)");
  });

  it("nome no limite de 120 gera cópia que o editor ainda aceita salvar", async () => {
    authOk();
    const db = dbCom({ name: "x".repeat(120) });
    const { POST } = await import("./route");

    await POST(reqDuplicate(), ctx());

    const nome = String(inserida(db).name);
    expect(nome.length).toBeLessThanOrEqual(120);
    expect(nome.endsWith(" (cópia)")).toBe(true);
  });
});
