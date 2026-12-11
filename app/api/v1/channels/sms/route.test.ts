import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O canal de SMS é módulo opcional da instalação (`canal_sms`, no molde do
 * `canal_bot`): desligado, a rota responde 404 antes de ler o corpo, o banco ou
 * a conta do fornecedor. Ligado, ela segue o fluxo de sempre.
 */
const h = vi.hoisted(() => ({
  ligado: false,
  modulosPerguntados: [] as string[],
  lidas: 0,
  consultasNaConta: 0,
  gravacoes: 0,
  existente: null as null | Record<string, unknown>,
  solturas: [] as Array<Record<string, unknown>>,
  nomeGravado: null as string | null,
  /** A ordem dos efeitos: "prepara", "grava", "solta". */
  passos: [] as string[],
  erroAoGravar: null as null | { error: string; codigo: string | null; restricao?: string | null },
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "dddddddd-0000-4000-8000-0000000000ee", idioma: "pt-BR" },
    org: { orgId: "dddddddd-0000-4000-8000-000000000001", role: "admin" },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/instalacao/modulos", () => ({
  // A organização vai junto: o `canal_sms` aceita desligamento por empresa (`MODULOS_POR_EMPRESA`).
  moduloLigado: async (_db: unknown, modulo: string, organizacaoId?: string | null) => {
    h.modulosPerguntados.push(`${modulo}@${organizacaoId ?? "instalacao"}`);
    return h.ligado;
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/webhooks/url-publica", () => ({ basePublicaDaInstalacao: () => "https://crm.exemplo.com.br" }));
vi.mock("@/lib/webhooks/secrets", () => ({ encryptWebhookSecret: async () => "cifrado" }));
vi.mock("@/lib/channels/sms", () => ({
  ROTULO_DO_CANAL_SMS: "SMS",
  acharSessaoDeSms: async () => {
    h.lidas++;
    return h.existente;
  },
  acharNumeroNaConta: async () => {
    h.consultasNaConta++;
    return { ok: true, numeroId: "PN0000", numero: "+15555550123", nome: null };
  },
  salvarSessaoDeSms: async (_db: unknown, input: { displayName: string }) => {
    h.gravacoes++;
    h.passos.push("grava");
    if (h.erroAoGravar)
      return { restricao: null, ...h.erroAoGravar, channelSessionId: null, webhookPathToken: null };
    h.nomeGravado = input.displayName;
    return { error: null, codigo: null, channelSessionId: "s1", webhookPathToken: "tok" };
  },
  apontarRecebimentoDoNumero: async () => ({ ok: true }),
  prepararSolturaDoNumeroAnterior: async (_db: unknown, input: Record<string, unknown>) => {
    h.passos.push("prepara");
    return async () => {
      h.passos.push("solta");
      h.solturas.push(input);
      return "desfeito";
    };
  },
}));

import { RESTRICAO_DO_NUMERO_ATIVO } from "@/lib/channels/sms/session";
import { GET, POST } from "./route";

const url = "http://localhost/api/v1/channels/sms";
const conectar = () =>
  POST(
    new NextRequest(url, {
      method: "POST",
      body: JSON.stringify({
        account_sid: `AC${"0".repeat(32)}`,
        auth_token: "um-token-de-teste-inventado",
        phone_number: "+15555550123",
      }),
    }),
  );

beforeEach(() => {
  h.ligado = false;
  h.modulosPerguntados = [];
  h.lidas = 0;
  h.consultasNaConta = 0;
  h.gravacoes = 0;
  h.existente = null;
  h.solturas = [];
  h.nomeGravado = null;
  h.passos = [];
  h.erroAoGravar = null;
});

describe("/api/v1/channels/sms com o módulo desligado", () => {
  it("GET e POST respondem 404, sem ler a sessão, sem consultar a conta e sem gravar", async () => {
    expect((await GET(new NextRequest(url))).status).toBe(404);
    expect((await conectar()).status).toBe(404);
    expect(h.lidas).toBe(0);
    expect(h.consultasNaConta).toBe(0);
    expect(h.gravacoes).toBe(0);
    expect(h.modulosPerguntados).toEqual([
      "canal_sms@dddddddd-0000-4000-8000-000000000001",
      "canal_sms@dddddddd-0000-4000-8000-000000000001",
    ]);
  });

  it("o POST recusa antes de ler o corpo: um corpo inválido também recebe 404, e não 422", async () => {
    const r = await POST(new NextRequest(url, { method: "POST", body: "isto não é JSON" }));
    expect(r.status).toBe(404);
  });
});

describe("/api/v1/channels/sms com o módulo ligado (controle)", () => {
  it("GET devolve o estado e POST conecta", async () => {
    h.ligado = true;
    const g = await GET(new NextRequest(url));
    expect(g.status).toBe(200);
    expect(((await g.json()) as { data: { connected: boolean } }).data.connected).toBe(false);
    const p = await conectar();
    expect(p.status).toBe(200);
    expect(h.consultasNaConta).toBe(1);
    expect(h.gravacoes).toBe(1);
  });

  it("corpo inválido volta a ser 422 quando o módulo está ligado", async () => {
    h.ligado = true;
    const r = await POST(new NextRequest(url, { method: "POST", body: "isto não é JSON" }));
    expect(r.status).toBe(422);
  });
});

describe("reconectar com outro número (achado 1 da revisão de 26/11)", () => {
  const ANTIGA = {
    id: "s1",
    numeroId: "PN1111",
    contaId: `AC${"1".repeat(32)}`,
    numero: "+15555550100",
    displayName: "SMS +15555550100",
    status: "WORKING",
    webhookPathToken: "tok",
    temChave: true,
    archivedAt: null,
  };

  it("lê a chave antes de gravar e só solta o número anterior DEPOIS de gravar o novo, com a conta antiga e a chave nova à mão", async () => {
    h.ligado = true;
    h.existente = ANTIGA;
    const r = await conectar();
    expect(r.status).toBe(200);
    expect(h.solturas).toEqual([
      {
        organizationId: "dddddddd-0000-4000-8000-000000000001",
        channelSessionId: "s1",
        numeroIdAnterior: "PN1111",
        contaAnterior: ANTIGA.contaId,
        credenciaisNovas: { accountSid: `AC${"0".repeat(32)}`, authToken: "um-token-de-teste-inventado" },
      },
    ]);
    expect(h.gravacoes).toBe(1);
    expect(h.passos).toEqual(["prepara", "grava", "solta"]);
  });

  it("a gravação falha: o número anterior NÃO é solto, e continua recebendo (bloqueador da revisão de 30/11)", async () => {
    h.ligado = true;
    h.existente = ANTIGA;
    h.erroAoGravar = { error: "connection terminated", codigo: null };
    const r = await conectar();
    expect(r.status).toBe(500);
    expect(h.passos).toEqual(["prepara", "grava"]);
    expect(h.solturas).toEqual([]);
    expect(JSON.stringify(await r.json())).not.toContain("connection terminated");
  });

  it("o número já tem conexão ativa (23505): 409 com frase para a pessoa, sem o texto do Postgres, e nada é solto", async () => {
    h.ligado = true;
    h.existente = ANTIGA;
    h.erroAoGravar = {
      error: `duplicate key value violates unique constraint "${RESTRICAO_DO_NUMERO_ATIVO}"`,
      codigo: "23505",
      restricao: RESTRICAO_DO_NUMERO_ATIVO,
    };
    const r = await conectar();
    expect(r.status).toBe(409);
    const corpo = JSON.stringify(await r.json());
    expect(corpo).toContain("já está conectado ao SMS");
    expect(corpo).not.toContain("duplicate key");
    expect(h.solturas).toEqual([]);
  });

  it("o telefone já está no WhatsApp desta empresa (23505 do índice de telefone): a frase diz isso, não 'outra conta do CRM'", async () => {
    h.ligado = true;
    h.erroAoGravar = {
      error: 'duplicate key value violates unique constraint "channel_sessions_phone_per_org_unique"',
      codigo: "23505",
      restricao: "channel_sessions_phone_per_org_unique",
    };
    const r = await conectar();
    expect(r.status).toBe(409);
    const corpo = JSON.stringify(await r.json());
    expect(corpo).toContain("em outro canal desta empresa");
    expect(corpo).not.toContain("outra conta do CRM");
    expect(corpo).not.toContain("duplicate key");
  });

  it("o rótulo da conexão nasce do número novo, e não fica com o do antigo", async () => {
    h.ligado = true;
    h.existente = ANTIGA;
    await conectar();
    expect(h.nomeGravado).toBe("SMS +15555550123");
  });

  it("mesmo número (só a chave trocada): nada a soltar, e o nome gravado continua", async () => {
    h.ligado = true;
    h.existente = { ...ANTIGA, numeroId: "PN0000", displayName: "Atendimento" };
    await conectar();
    expect(h.solturas).toEqual([]);
    expect(h.nomeGravado).toBe("Atendimento");
  });

  it("conexão arquivada já devolveu o recebimento ao desconectar: não solta de novo", async () => {
    h.ligado = true;
    h.existente = { ...ANTIGA, archivedAt: "2026-11-20T00:00:00Z" };
    await conectar();
    expect(h.solturas).toEqual([]);
    expect(h.nomeGravado).toBe("SMS +15555550123");
  });
});
