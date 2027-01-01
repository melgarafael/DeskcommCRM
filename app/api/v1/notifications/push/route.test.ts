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
  upsert: vi.fn(
    async (): Promise<{ error: { code?: string; message: string } | null }> => ({ error: null }),
  ),
  // Linhas que a leitura (PATCH) encontra, por endpoint; ausente = não existe.
  linhas: {} as Record<
    string,
    { organization_id: string; tipos_calados: string[]; user_id?: string }
  >,
  erroLeitura: null as { code?: string; message: string } | null,
  erroDelete: null as { code?: string; message: string } | null,
  apagadas: 0,
  vapid: true,
  suporte: vi.fn(async (): Promise<Response | null> => null),
  papel: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: estado.suporte }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: estado.papel }));
vi.mock("@/lib/logger", () => ({ logger: estado.logger }));
vi.mock("@/lib/audit", () => ({ audit: estado.audit }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      let apagando = false;
      let endpointLido = "";
      let usuarioLido: string | null = null;
      const q = {
        delete: () => {
          apagando = true;
          estado.apagadas += 1;
          return q;
        },
        eq: (c: string, v: unknown) => {
          estado.filtros.push([c, v]);
          if (c === "endpoint") endpointLido = String(v);
          if (c === "user_id") usuarioLido = String(v);
          return q;
        },
        // `await` direto numa exclusão sem `select` (o PATCH) devolve só o erro.
        then: (resolver: (r: { error: unknown }) => unknown) =>
          resolver({ error: apagando ? estado.erroDelete : null }),
        // Depois de `delete()` o `select` encerra a cadeia; antes dele, a leitura segue.
        select: () => (apagando ? Promise.resolve({ data: estado.removidas, error: null }) : q),
        // Como o banco: linha de OUTRO usuário só aparece se a consulta não filtrar por `user_id`.
        maybeSingle: async () => {
          const linha = estado.linhas[endpointLido];
          const visivel = !linha?.user_id || linha.user_id === usuarioLido;
          return { data: visivel ? (linha ?? null) : null, error: estado.erroLeitura };
        },
        upsert: estado.upsert,
      };
      return q;
    },
  }),
}));

const telaBloqueada = vi.hoisted(() => ({ ler: vi.fn(async () => ({ modo: "nome", idioma: "pt-BR" })) }));
/** O banco como o service role o vê: todas as linhas, sem RLS. */
const banco = vi.hoisted(() => ({
  push_subscriptions: [] as Array<Record<string, unknown>>,
  user_organizations: [] as Array<Record<string, unknown>>,
  erroNoVinculo: null as { message: string } | null,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    admin: true,
    from: (tabela: "push_subscriptions" | "user_organizations") => {
      let linhas = banco[tabela];
      let mudanca: Record<string, unknown> | null = null;
      const erro = tabela === "user_organizations" ? banco.erroNoVinculo : null;
      const q = {
        select: () => q,
        update: (valores: Record<string, unknown>) => {
          mudanca = valores;
          return q;
        },
        eq: (c: string, v: unknown) => {
          linhas = linhas.filter((l) => l[c] === v);
          return q;
        },
        is: (c: string, v: unknown) => q.eq(c, v),
        maybeSingle: async () => ({ data: erro ? null : (linhas[0] ?? null), error: erro }),
        then: (resolver: (r: { error: unknown }) => unknown) => {
          if (mudanca) for (const l of linhas) Object.assign(l, mudanca);
          return resolver({ error: null });
        },
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/notifications/tela-bloqueada", () => ({ lerTelaBloqueada: telaBloqueada.ler }));
vi.mock("@/lib/notifications/vapid", () => ({
  vapidPronto: () => estado.vapid,
  vapidPublica: () => "pub",
}));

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
  estado.linhas = {};
  estado.erroLeitura = null;
  estado.erroDelete = null;
  estado.apagadas = 0;
  estado.vapid = true;
  estado.audit.mockReset();
  estado.upsert.mockReset();
  estado.upsert.mockResolvedValue({ error: null });
  estado.suporte.mockReset();
  estado.suporte.mockResolvedValue(null);
  estado.papel.mockReset();
  estado.papel.mockResolvedValue({
    ok: true,
    user: { id: "u-ana", idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  });
  estado.logger.error.mockReset();
  estado.logger.warn.mockReset();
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
    estado.linhas[ANTIGA] = { organization_id: OUTRA_ORG, tipos_calados: ["message", "handoff"] };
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

  it("endpoint_antigo de OUTRO usuário: não herda empresa nem tipos e não apaga nada dele", async () => {
    estado.linhas[ANTIGA] = {
      organization_id: OUTRA_ORG,
      tipos_calados: ["message"],
      user_id: "u-bia",
    };
    const res = await PATCH(renovacao(corpo));
    expect(res.status).toBe(200);
    // Tratada como inexistente: usa a empresa da sessão, tipos vazios.
    expect(gravado()).toMatchObject({
      user_id: "u-ana",
      organization_id: ORG,
      tipos_calados: [],
    });
    // Toda leitura e a exclusão da antiga carregam o usuário da sessão.
    const apagaPorUsuario = estado.filtros.filter(([c]) => c === "user_id");
    expect(apagaPorUsuario.length).toBeGreaterThanOrEqual(2);
    expect(apagaPorUsuario.every(([, v]) => v === "u-ana")).toBe(true);
    expect(estado.filtros).toContainEqual(["endpoint", ANTIGA]);
  });

  it("antiga inexistente e aparelho nunca inscrito: usa a empresa da sessão e tipos vazios", async () => {
    const res = await PATCH(renovacao(corpo));
    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({ organization_id: ORG, tipos_calados: [] });
    // Procurou a antiga e, não achando, a linha do endpoint novo.
    expect(estado.filtros.filter(([c]) => c === "endpoint").map(([, v]) => v)).toEqual([
      ANTIGA,
      NOVA,
      ANTIGA,
    ]);
  });

  it("antiga inexistente, mas o aparelho já estava inscrito: mantém a empresa e os tipos calados da linha do endpoint novo", async () => {
    estado.linhas[NOVA] = { organization_id: OUTRA_ORG, tipos_calados: ["handoff"] };
    const res = await PATCH(renovacao(corpo));
    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({
      endpoint: NOVA,
      organization_id: OUTRA_ORG,
      tipos_calados: ["handoff"],
    });
  });

  it("sem endpoint_antigo e aparelho já inscrito: mantém empresa e tipos da linha do endpoint novo, sem apagar", async () => {
    estado.linhas[NOVA] = { organization_id: OUTRA_ORG, tipos_calados: ["message"] };
    const res = await PATCH(renovacao({ endpoint: NOVA, keys: { p256dh: "k2", auth: "a2" } }));
    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({ organization_id: OUTRA_ORG, tipos_calados: ["message"] });
    expect(estado.apagadas).toBe(0);
  });

  it("sem endpoint_antigo e sem linha: grava com a empresa da sessão e não apaga nada", async () => {
    const res = await PATCH(renovacao({ endpoint: NOVA, keys: { p256dh: "k2", auth: "a2" } }));
    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({ organization_id: ORG, tipos_calados: [] });
    expect(estado.apagadas).toBe(0);
  });

  it("descarta tipos herdados que não estão mais no vocabulário de categorias", async () => {
    estado.linhas[ANTIGA] = {
      organization_id: ORG,
      tipos_calados: ["message", "categoria_que_saiu", "message"],
    };
    const res = await PATCH(renovacao(corpo));
    expect(res.status).toBe(200);
    expect(gravado().tipos_calados).toEqual(["message"]);
  });

  it("mesmo endpoint (só as chaves mudaram): grava e não apaga", async () => {
    estado.linhas[NOVA] = { organization_id: ORG, tipos_calados: [] };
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
    estado.linhas[ANTIGA] = { organization_id: ORG, tipos_calados: ["message"] };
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

  describe("recusas antes de gravar", () => {
    it("sem sessão (requireRole 401): devolve a recusa e não grava", async () => {
      estado.papel.mockResolvedValue({
        ok: false,
        response: new Response(JSON.stringify({ error: { code: "unauthenticated" } }), { status: 401 }),
      });
      const res = await PATCH(renovacao(corpo));
      expect(res.status).toBe(401);
      expect(estado.upsert).not.toHaveBeenCalled();
    });

    it("sem permissão (requireRole 403): devolve a recusa e não grava", async () => {
      estado.papel.mockResolvedValue({
        ok: false,
        response: new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }),
      });
      const res = await PATCH(renovacao(corpo));
      expect(res.status).toBe(403);
      expect(estado.upsert).not.toHaveBeenCalled();
    });

    it("sessão de suporte (requireSupportWrite): recusa sem sequer pedir o papel", async () => {
      estado.suporte.mockResolvedValue(new Response(null, { status: 403 }));
      const res = await PATCH(renovacao(corpo));
      expect(res.status).toBe(403);
      expect(estado.papel).not.toHaveBeenCalled();
      expect(estado.upsert).not.toHaveBeenCalled();
    });

    it("JSON inválido: 400", async () => {
      const res = await PATCH(
        new NextRequest("http://localhost/api/v1/notifications/push", {
          method: "PATCH",
          body: "{nao e json",
        }),
      );
      expect(res.status).toBe(400);
      expect(estado.upsert).not.toHaveBeenCalled();
    });

    it("VAPID não configurado: 503 e não grava", async () => {
      estado.vapid = false;
      const res = await PATCH(renovacao(corpo));
      expect(res.status).toBe(503);
      expect(estado.upsert).not.toHaveBeenCalled();
    });
  });

  describe("limites de tamanho (S1)", () => {
    const longo = (n: number) => "x".repeat(n);

    it.each([
      ["p256dh acima de 128", { keys: { p256dh: longo(129), auth: "a2" } }],
      ["auth acima de 64", { keys: { p256dh: "k2", auth: longo(65) } }],
      ["endpoint acima de 2048", { endpoint: `https://fcm.googleapis.com/fcm/send/${longo(2048)}` }],
      ["endpoint_antigo acima de 2048", { endpoint_antigo: `https://fcm.googleapis.com/fcm/send/${longo(2048)}` }],
    ])("%s: 422 e não grava", async (_nome, troca) => {
      const res = await PATCH(renovacao({ ...corpo, ...troca }));
      expect(res.status).toBe(422);
      expect(estado.upsert).not.toHaveBeenCalled();
    });

    it("no limite exato (128 e 64) ainda grava", async () => {
      const res = await PATCH(
        renovacao({ ...corpo, keys: { p256dh: longo(128), auth: longo(64) } }),
      );
      expect(res.status).toBe(200);
    });

    it("corpo grande declarado no content-length: 413 sem ler nem gravar", async () => {
      const res = await PATCH(
        new NextRequest("http://localhost/api/v1/notifications/push", {
          method: "PATCH",
          headers: { "content-length": String(9 * 1024) },
          body: JSON.stringify(corpo),
        }),
      );
      expect(res.status).toBe(413);
      expect(estado.upsert).not.toHaveBeenCalled();
    });

    it("corpo grande sem content-length confiável (acima de 8 KB de fato): 413", async () => {
      const res = await PATCH(
        new NextRequest("http://localhost/api/v1/notifications/push", {
          method: "PATCH",
          body: JSON.stringify({ ...corpo, lixo: longo(9 * 1024) }),
        }),
      );
      expect(res.status).toBe(413);
      expect(estado.upsert).not.toHaveBeenCalled();
    });
  });

  describe("falhas do banco", () => {
    it("tabela ausente na leitura (PGRST205): 503", async () => {
      estado.erroLeitura = { code: "PGRST205", message: "tabela" };
      const res = await PATCH(renovacao(corpo));
      expect(res.status).toBe(503);
      expect(estado.upsert).not.toHaveBeenCalled();
    });

    it("tabela ausente no upsert (PGRST205): 503", async () => {
      estado.upsert.mockResolvedValue({ error: { code: "PGRST205", message: "tabela" } });
      const res = await PATCH(renovacao(corpo));
      expect(res.status).toBe(503);
    });

    it("erro na leitura da antiga: 500 genérico, detalhe só no log, sem endpoint nem chaves", async () => {
      estado.erroLeitura = { code: "XX000", message: "detalhe interno do banco" };
      const res = await PATCH(renovacao(corpo));
      expect(res.status).toBe(500);
      const texto = JSON.stringify(await res.json());
      expect(texto).not.toContain("detalhe interno do banco");
      expect(estado.upsert).not.toHaveBeenCalled();
      const chamada = estado.logger.error.mock.calls.find(([msg]) =>
        String(msg).includes("consulta ao banco falhou"),
      );
      expect(chamada).toBeDefined();
      const registro = JSON.stringify(estado.logger.error.mock.calls);
      expect(registro).toContain("detalhe interno do banco");
      expect(registro).toContain("requestId");
      expect(registro).not.toContain(NOVA);
      expect(registro).not.toContain(ANTIGA);
      expect(registro).not.toContain("k2");
    });

    it("erro no upsert: 500 genérico, detalhe só no log, e a antiga não é apagada", async () => {
      estado.upsert.mockResolvedValue({ error: { code: "XX000", message: "detalhe do upsert" } });
      const res = await PATCH(renovacao(corpo));
      expect(res.status).toBe(500);
      expect(JSON.stringify(await res.json())).not.toContain("detalhe do upsert");
      expect(JSON.stringify(estado.logger.error.mock.calls)).toContain("detalhe do upsert");
      expect(estado.apagadas).toBe(0);
    });

    it("falha ao apagar a antiga não derruba a renovação: 200 e aviso no log, sem endpoint", async () => {
      estado.linhas[ANTIGA] = { organization_id: ORG, tipos_calados: [] };
      estado.erroDelete = { code: "XX000", message: "falha do delete" };
      const res = await PATCH(renovacao(corpo));
      expect(res.status).toBe(200);
      expect(estado.apagadas).toBe(1);
      expect(estado.logger.warn).toHaveBeenCalledTimes(1);
      const registro = JSON.stringify(estado.logger.warn.mock.calls);
      expect(registro).toContain("falha do delete");
      expect(registro).not.toContain(ANTIGA);
      expect(registro).not.toContain(NOVA);
    });
  });
});

describe("PUT — limites de tamanho (S1)", () => {
  it("p256dh acima de 128: 422 e não grava", async () => {
    const res = await PUT(
      new NextRequest("http://localhost/api/v1/notifications/push", {
        method: "PUT",
        body: JSON.stringify({
          endpoint: NOVA,
          keys: { p256dh: "x".repeat(129), auth: "a" },
        }),
      }),
    );
    expect(res.status).toBe(422);
    expect(estado.upsert).not.toHaveBeenCalled();
  });

  it("corpo acima de 8 KB: 413 e não grava", async () => {
    const res = await PUT(
      new NextRequest("http://localhost/api/v1/notifications/push", {
        method: "PUT",
        body: JSON.stringify({
          endpoint: NOVA,
          keys: { p256dh: "k", auth: "a" },
          lixo: "x".repeat(9 * 1024),
        }),
      }),
    );
    expect(res.status).toBe(413);
    expect(estado.upsert).not.toHaveBeenCalled();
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
    expect(telaBloqueada.ler).toHaveBeenCalledWith(expect.objectContaining({ admin: true }), ORG);
  });
});

/**
 * #7206 — no acompanhamento a empresa ativa é a do cliente, e o vínculo com ela
 * acaba junto com a sessão. Uma inscrição gravada ali fica presa: a RLS a
 * esconde do próprio dono, e cada PUT seguinte colide com ela.
 */
describe("em acompanhamento, o aparelho não vai para a empresa do cliente", () => {
  const APARELHO = "https://fcm.googleapis.com/fcm/send/aparelho";
  beforeEach(() => {
    estado.papel.mockResolvedValue({
      ok: true,
      user: { id: "u-ana", idioma: "pt-BR", support: { organization_id: ORG, access_mode: "full" } },
      org: { orgId: ORG, role: "admin" },
    });
  });

  it("GET avisa o navegador; fora do acompanhamento, não", async () => {
    const lerFlag = async () =>
      ((await (await GET()).json()) as { data: { em_acompanhamento: boolean } }).data.em_acompanhamento;
    expect(await lerFlag()).toBe(true);
    estado.papel.mockResolvedValue({
      ok: true,
      user: { id: "u-ana", idioma: "pt-BR", support: null },
      org: { orgId: ORG, role: "agent" },
    });
    expect(await lerFlag()).toBe(false);
  });

  it("PUT recusa com 403 e não grava", async () => {
    const res = await PUT(inscricao(APARELHO));
    expect(res.status).toBe(403);
    expect(estado.upsert).not.toHaveBeenCalled();
  });

  it("PATCH sem linha anterior recusa com 403 e não grava", async () => {
    const res = await PATCH(renovacao({ endpoint: NOVA, keys: { p256dh: "k2", auth: "a2" } }));
    expect(res.status).toBe(403);
    expect(estado.upsert).not.toHaveBeenCalled();
  });

  it("PATCH com linha anterior renova na empresa dela, não na do cliente", async () => {
    estado.linhas[ANTIGA] = { organization_id: OUTRA_ORG, tipos_calados: ["handoff"] };
    const res = await PATCH(
      renovacao({ endpoint: NOVA, keys: { p256dh: "k2", auth: "a2" }, endpoint_antigo: ANTIGA }),
    );
    expect(res.status).toBe(200);
    expect(gravado()).toMatchObject({ organization_id: OUTRA_ORG, tipos_calados: ["handoff"] });
  });
});

/** Linhas que um acompanhamento anterior já tinha deixado na empresa do cliente (#7206). */
describe("inscrição presa na empresa de um acompanhamento encerrado", () => {
  const APARELHO = "https://fcm.googleapis.com/fcm/send/aparelho";
  const RLS = {
    code: "42501",
    message: 'new row violates row-level security policy (USING expression) for table "push_subscriptions"',
  };
  const linha = () => banco.push_subscriptions[0]!;

  beforeEach(() => {
    banco.push_subscriptions = [{ endpoint: APARELHO, user_id: "u-ana", organization_id: OUTRA_ORG }];
    banco.user_organizations = [{ user_id: "u-ana", organization_id: ORG, revoked_at: null }];
    banco.erroNoVinculo = null;
    // Como a RLS: o upsert só passa se a linha do endpoint é da pessoa, numa empresa dela.
    estado.upsert.mockImplementation(async () =>
      linha().user_id === "u-ana" && linha().organization_id === ORG ? { error: null } : { error: RLS },
    );
  });

  it("PUT traz a linha da própria pessoa para a empresa ativa e grava", async () => {
    const res = await PUT(inscricao(APARELHO));
    expect(res.status).toBe(200);
    expect(linha().organization_id).toBe(ORG);
  });

  it("PATCH do mesmo endpoint também a recupera", async () => {
    const res = await PATCH(renovacao({ endpoint: APARELHO, keys: { p256dh: "k2", auth: "a2" } }));
    expect(res.status).toBe(200);
    expect(linha().organization_id).toBe(ORG);
  });

  it("linha de OUTRA pessoa não é tomada", async () => {
    linha().user_id = "u-bia";
    const res = await PUT(inscricao(APARELHO));
    expect(res.status).toBe(500);
    expect(linha()).toMatchObject({ user_id: "u-bia", organization_id: OUTRA_ORG });
  });

  it("linha numa empresa em que a pessoa TEM vínculo não é movida", async () => {
    banco.user_organizations.push({ user_id: "u-ana", organization_id: OUTRA_ORG, revoked_at: null });
    const res = await PUT(inscricao(APARELHO));
    expect(res.status).toBe(500);
    expect(linha().organization_id).toBe(OUTRA_ORG);
  });

  it("sem conseguir conferir o vínculo, não move", async () => {
    banco.erroNoVinculo = { message: "fora do ar" };
    const res = await PUT(inscricao(APARELHO));
    expect(res.status).toBe(500);
    expect(linha().organization_id).toBe(OUTRA_ORG);
  });

  it("erro do banco no PUT: frase neutra na resposta; código e texto só no log", async () => {
    estado.upsert.mockImplementation(async () => ({ error: { code: "XX000", message: "detalhe do PUT" } }));
    const res = await PUT(inscricao(APARELHO));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("detalhe do PUT");
    const registro = JSON.stringify(estado.logger.error.mock.calls);
    expect(registro).toContain("detalhe do PUT");
    expect(registro).toContain("XX000");
    expect(registro).not.toContain(APARELHO);
  });
});
