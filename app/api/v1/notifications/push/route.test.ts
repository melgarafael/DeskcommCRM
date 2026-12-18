/**
 * DELETE /api/v1/notifications/push — remove a inscrição deste aparelho e
 * audita quando removeu (sem efeito, sem auditoria).
 * PUT — a inscrição aceita só serviços de push conhecidos; o resto é 422 pelo
 * `fail()` canônico, sem gravar nada.
 *
 * Roda com: npx vitest run app/api/v1/notifications/push/route.test.ts
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "22222222-2222-4222-8222-222222222222";
const estado = vi.hoisted(() => ({
  removidas: [] as Array<{ organization_id: string }>,
  filtros: [] as Array<[string, unknown]>,
  audit: vi.fn(),
  upsert: vi.fn(async () => ({ error: null })),
  // Linha que a leitura da inscrição antiga (PATCH) devolve; null = não existe.
  antiga: null as { organization_id: string; tipos_calados: string[] } | null,
  apagadas: 0,
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: "u-ana", idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  })),
}));
vi.mock("@/lib/audit", () => ({ audit: estado.audit }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      let apagando = false;
      const q = {
        delete: () => {
          apagando = true;
          estado.apagadas += 1;
          return q;
        },
        eq: (c: string, v: unknown) => {
          estado.filtros.push([c, v]);
          return q;
        },
        // Depois de `delete()` o `select` encerra a cadeia; antes dele, a leitura segue.
        select: () => (apagando ? Promise.resolve({ data: estado.removidas, error: null }) : q),
        maybeSingle: async () => ({ data: estado.antiga, error: null }),
        upsert: estado.upsert,
      };
      return q;
    },
  }),
}));

const telaBloqueada = vi.hoisted(() => ({ ler: vi.fn(async () => ({ modo: "nome", idioma: "pt-BR" })) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ admin: true }) }));
vi.mock("@/lib/notifications/tela-bloqueada", () => ({ lerTelaBloqueada: telaBloqueada.ler }));
vi.mock("@/lib/notifications/vapid", () => ({ vapidPronto: () => true, vapidPublica: () => "pub" }));

import { DELETE, GET, PATCH, PUT } from "./route";

function pedido(corpo: unknown) {
  return new NextRequest("http://localhost/api/v1/notifications/push", {
    method: "DELETE",
    body: JSON.stringify(corpo),
  });
}

beforeEach(() => {
  estado.removidas = [];
  estado.filtros = [];
  estado.antiga = null;
  estado.apagadas = 0;
  estado.audit.mockReset();
  estado.upsert.mockClear();
});

function inscricao(endpoint: string, extra: Record<string, unknown> = {}) {
  return new NextRequest("http://localhost/api/v1/notifications/push", {
    method: "PUT",
    body: JSON.stringify({ endpoint, keys: { p256dh: "k", auth: "a" }, ...extra }),
  });
}

const gravado = () => (estado.upsert.mock.calls.at(-1) as unknown as [Record<string, unknown>])[0];

describe("PUT da inscrição de push", () => {
  it("grava os tipos que o aparelho calou, sem repetição", async () => {
    const res = await PUT(
      inscricao("https://web.push.apple.com/abc", { tipos_calados: ["message", "handoff", "message"] }),
    );
    expect(res.status).toBe(200);
    expect(gravado().tipos_calados).toEqual(["message", "handoff"]);
    expect(gravado().organization_id).toBe(ORG);
  });

  it("navegador de antes desta versão (sem o campo) grava vazio: recebe todos", async () => {
    await PUT(inscricao("https://fcm.googleapis.com/fcm/send/abc"));
    expect(gravado().tipos_calados).toEqual([]);
  });

  it("tipo fora do vocabulário é 422 e não grava", async () => {
    const res = await PUT(inscricao("https://fcm.googleapis.com/fcm/send/abc", { tipos_calados: ["tudo"] }));
    expect(res.status).toBe(422);
    expect(estado.upsert).not.toHaveBeenCalled();
  });

  it("serviço conhecido é gravado", async () => {
    const res = await PUT(inscricao("https://fcm.googleapis.com/fcm/send/abc"));
    expect(res.status).toBe(200);
    expect(estado.upsert).toHaveBeenCalledTimes(1);
  });

  it("serviço desconhecido é 422 com código próprio e a frase do que fazer", async () => {
    const res = await PUT(inscricao("https://fcm.googleapis.com.evil.tld/fcm/send/abc"));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string; message: string } };
    // Código próprio (#3116): a tela precisa distinguir "este navegador não é
    // aceito aqui" — que tem caminho de ação — de um corpo inválido qualquer.
    expect(body.error.code).toBe("push_service_unsupported");
    expect(body.error.message).toContain("serviço de push deste navegador");
    expect(body.error.message).not.toBe("Campos inválidos.");
    expect(estado.upsert).not.toHaveBeenCalled();
  });

  it("corpo inválido que NÃO é o serviço de push continua `validation_failed`", async () => {
    const res = await PUT(inscricao("https://fcm.googleapis.com/fcm/send/abc", { keys: { p256dh: "", auth: "a" } }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("validation_failed");
    expect(estado.upsert).not.toHaveBeenCalled();
  });
});

function renovacao(corpo: unknown) {
  return new NextRequest("http://localhost/api/v1/notifications/push", {
    method: "PATCH",
    body: JSON.stringify(corpo),
  });
}

const NOVA = "https://fcm.googleapis.com/fcm/send/nova";
const ANTIGA = "https://fcm.googleapis.com/fcm/send/antiga";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";

describe("PATCH — renovação da inscrição pelo navegador", () => {
  const corpo = { endpoint: NOVA, keys: { p256dh: "k2", auth: "a2" }, endpoint_antigo: ANTIGA };

  it("herda a empresa e os tipos calados da antiga, grava a nova e apaga a antiga do mesmo usuário", async () => {
    estado.antiga = { organization_id: OUTRA_ORG, tipos_calados: ["message", "handoff"] };
    const res = await PATCH(renovacao(corpo));
    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({
      endpoint: NOVA,
      user_id: "u-ana",
      organization_id: OUTRA_ORG,
      tipos_calados: ["message", "handoff"],
      p256dh: "k2",
      auth: "a2",
    });
    // A leitura e a exclusão filtram pelo usuário da sessão e pelo endpoint antigo.
    expect(estado.filtros).toEqual([
      ["user_id", "u-ana"],
      ["endpoint", ANTIGA],
      ["endpoint", ANTIGA],
      ["user_id", "u-ana"],
    ]);
    expect(estado.apagadas).toBe(1);
  });

  it("antiga que não é deste usuário (nada devolvido): usa a empresa da sessão e tipos vazios", async () => {
    const res = await PATCH(renovacao(corpo));
    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({ organization_id: ORG, tipos_calados: [] });
  });

  it("sem endpoint_antigo: grava com a empresa da sessão e não apaga nada", async () => {
    const res = await PATCH(renovacao({ endpoint: NOVA, keys: { p256dh: "k2", auth: "a2" } }));
    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({ organization_id: ORG, tipos_calados: [] });
    expect(estado.apagadas).toBe(0);
  });

  it("mesmo endpoint (só as chaves mudaram): grava e não apaga", async () => {
    estado.antiga = { organization_id: ORG, tipos_calados: [] };
    const res = await PATCH(renovacao({ ...corpo, endpoint_antigo: NOVA }));
    expect(res.status).toBe(200);
    expect(estado.apagadas).toBe(0);
  });

  it("endpoint de serviço desconhecido é 422 push_service_unsupported e não grava", async () => {
    const res = await PATCH(
      renovacao({ ...corpo, endpoint: "https://fcm.googleapis.com.evil.tld/x" }),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("push_service_unsupported");
    expect(estado.upsert).not.toHaveBeenCalled();
    expect(estado.apagadas).toBe(0);
  });

  it("audita notification_prefs.changed com motivo renovacao e sem endpoint nem chaves", async () => {
    estado.antiga = { organization_id: ORG, tipos_calados: ["message"] };
    await PATCH(renovacao(corpo));
    expect(estado.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "notification_prefs.changed",
        actorUserId: "u-ana",
        organizationId: ORG,
        metadata: { channel: "web_push", tipos_calados: ["message"], motivo: "renovacao" },
      }),
    );
    const registro = JSON.stringify(estado.audit.mock.calls);
    expect(registro).not.toContain(NOVA);
    expect(registro).not.toContain(ANTIGA);
    expect(registro).not.toContain("k2");
  });
});

describe("DELETE /api/v1/notifications/push", () => {
  it("removeu a inscrição → 200 e auditoria com a organização da linha", async () => {
    estado.removidas = [{ organization_id: ORG }];
    const res = await DELETE(pedido({ endpoint: "https://push/1" }));
    expect(res.status).toBe(200);
    expect(estado.filtros).toEqual([
      ["endpoint", "https://push/1"],
      ["user_id", "u-ana"],
    ]);
    expect(estado.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "notification_prefs.push_subscription_removed",
        actorUserId: "u-ana",
        organizationId: ORG,
        resourceType: "push_subscription",
        metadata: { channel: "web_push", escopo: "aparelho" },
      }),
    );
  });

  it("nada removido → 200 sem auditoria", async () => {
    const res = await DELETE(pedido({ endpoint: "https://push/1" }));
    expect(res.status).toBe(200);
    expect(estado.audit).not.toHaveBeenCalled();
  });

  it("corpo inválido → 422, sem tocar no banco", async () => {
    const res = await DELETE(pedido({ endpoint: "nao-e-url" }));
    expect(res.status).toBe(422);
    expect(estado.filtros).toEqual([]);
  });
});

describe("GET /api/v1/notifications/push", () => {
  // A bandeja do app aberto aplica a mesma opção que o funil do servidor.
  it("devolve a opção da tela bloqueada da organização ativa", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { conteudo: string } };
    expect(json.data.conteudo).toBe("nome");
    expect(telaBloqueada.ler).toHaveBeenCalledWith({ admin: true }, ORG);
  });
});
