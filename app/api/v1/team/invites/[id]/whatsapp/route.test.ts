/**
 * ROTA DO CONVITE PELO WHATSAPP (#5714) — o que a tela Equipe chama.
 *
 * O módulo (`lib/team/convite-por-whatsapp.test.ts`) prova a decisão de enviar.
 * Aqui a pergunta é outra: a rota entrega essa decisão com o status certo, sem
 * vazar o telefone na resposta da auditoria e sem transformar em 500 o que é
 * estado do mundo (canal desconectado, convite expirado)?
 *
 * `enviarConvitePeloWhatsapp` NÃO é dublado: a rota roda a cadeia de verdade
 * contra portas falsas, então o `accept_url` que sai no `envia` é o link
 * assinado do convite — não uma string que o teste inventou.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: vi.fn(),
  audit: vi.fn(),
  envia: vi.fn(),
  rate: vi.fn(),
  linha: null as unknown,
  arquivado: false,
  canal: "22222222-2222-4222-8222-222222222222",
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.role }));
vi.mock("@/lib/audit", () => ({
  audit: h.audit,
  isServiceRoleConfigured: () => true,
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: h.rate }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.exemplo.com" } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: h.linha, error: null }),
          }),
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/escalacao/aviso-ao-suporte", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/escalacao/aviso-ao-suporte")>();
  return {
    ...real,
    createSupabaseAvisoDb: () => ({
      carregaCanal: async () => ({
        id: h.canal,
        status: "WORKING",
        archived_at: h.arquivado ? "2026-12-01T00:00:00Z" : null,
        aceitaMensagemLivre: true,
      }),
      marcaDaOrganizacao: async () => ({ nome: "Acme", idioma: "pt-BR" }),
      destinoEhDaPropriaOrganizacao: async () => false,
    }),
  };
});
vi.mock("@/lib/escalacao/aviso-ao-suporte.handler", () => ({
  criarTransporteDoAviso: async () => ({
    configurado: async () => true,
    resolveDestino: async (_org: string, _canal: unknown, telefone: string) =>
      `${telefone.replace(/\D/g, "")}@c.us`,
    envia: h.envia,
  }),
}));
vi.mock("@/lib/agent-engine/pacing/ledger-supabase", () => ({
  criarPacingDoCanal: async () => ({
    decide: async () => ({ liberado: true }),
    registraEnvio: async () => undefined,
  }),
}));

import { POST } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const CONVITE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const CONVITE = {
  id: CONVITE_ID,
  organization_id: ORG,
  email: "nova@x.test",
  role: "agent",
  interface_settings: { preset: "completa" },
  invited_by: null,
  inviter_name: "Ana",
  email_dispatched: false,
  created_at: "2026-12-06T09:00:00Z",
  last_sent_at: "2026-12-06T09:00:00Z",
  resend_count: 0,
  // 24h à frente do relógio do teste — o convite está em aberto.
  expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
  accepted_at: null,
  revoked_at: null,
};

const pedido = (corpo: unknown = { channel_session_id: CANAL, telefone: "+5531999998888" }) =>
  new NextRequest(`http://localhost/api/v1/team/invites/${CONVITE_ID}/whatsapp`, {
    method: "POST",
    body: JSON.stringify(corpo),
  });

const ctx = { params: Promise.resolve({ id: CONVITE_ID }) };

beforeEach(() => {
  vi.clearAllMocks();
  h.linha = CONVITE;
  h.arquivado = false;
  h.rate.mockResolvedValue({ allowed: true, limit: 3, count: 1 });
  h.envia.mockResolvedValue({ externalId: "wamid-1" });
  h.role.mockResolvedValue({
    ok: true,
    user: { id: "admin-1", email: "admin@x.test", full_name: "Admin", idioma: "pt-BR" },
    org: { orgId: ORG, name: "Acme" },
  });
});

describe("POST /api/v1/team/invites/[id]/whatsapp", () => {
  it("⭐ 200 e o convite sai com o link assinado no corpo, pelo telefone digitado", async () => {
    const res = await POST(pedido(), ctx);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.enviado).toBe(true);
    expect(body.data.mensagem).toBe("Convite enviado pelo WhatsApp.");
    expect(h.envia).toHaveBeenCalledTimes(1);
    const [, , destino, corpo] = h.envia.mock.calls[0]!;
    expect(destino).toBe("5531999998888@c.us");
    expect(corpo).toContain("https://crm.exemplo.com/team/accept-invite/");
  });

  it("o telefone não aparece em claro na auditoria", async () => {
    await POST(pedido(), ctx);

    const entrada = h.audit.mock.calls[0]![0] as {
      action: string;
      metadata: Record<string, unknown>;
    };
    expect(entrada.action).toBe("member.invite_whatsapp_sent");
    expect(JSON.stringify(entrada.metadata)).not.toContain("999998888");
    expect(entrada.metadata.enviado).toBe(true);
  });

  it("convite aceito: 200 com o motivo em frase, e nenhuma mensagem sai", async () => {
    h.linha = { ...CONVITE, accepted_at: "2026-12-06T10:00:00Z" };

    const res = await POST(pedido(), ctx);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.enviado).toBe(false);
    expect(body.data.codigo).toBe("convite_aceito");
    expect(body.data.mensagem).toContain("já foi aceito");
    expect(h.envia).not.toHaveBeenCalled();
  });

  it("canal arquivado: a recusa volta como frase, não como 500", async () => {
    h.arquivado = true;

    const res = await POST(pedido(), ctx);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.codigo).toBe("canal_arquivado");
    expect(body.data.mensagem).toContain("arquivada");
    expect(h.envia).not.toHaveBeenCalled();
  });

  it("convite de outra organização (ou inexistente): 404, sem enviar nada", async () => {
    h.linha = null;

    const res = await POST(pedido(), ctx);

    expect(res.status).toBe(404);
    expect(h.envia).not.toHaveBeenCalled();
  });

  it("telefone fora do E.164 é recusado antes de qualquer leitura de banco", async () => {
    const res = await POST(pedido({ channel_session_id: CANAL, telefone: "31 99999-8888" }), ctx);

    expect(res.status).toBe(422);
    expect(h.envia).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("quem não é admin recebe a resposta do RBAC, e nada é enviado", async () => {
    h.role.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden_role" } }), {
        status: 403,
      }),
    });

    const res = await POST(pedido(), ctx);

    expect(res.status).toBe(403);
    expect(h.envia).not.toHaveBeenCalled();
  });

  it("o balde de três por hora devolve 429 e não chega ao banco", async () => {
    h.rate.mockResolvedValue({ allowed: false, limit: 3, count: 3 });

    const res = await POST(pedido(), ctx);

    expect(res.status).toBe(429);
    expect(h.envia).not.toHaveBeenCalled();
  });
});
