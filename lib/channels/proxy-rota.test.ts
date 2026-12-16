/**
 * A rota do proxy por número (#4916). Mora em `lib/channels/` e não ao lado da
 * rota porque o dublê nomeia o transporte, e só esta pasta pode nomeá-lo.
 */
import { randomBytes } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";
import { fail } from "@/lib/api/wrappers";
import { getWahaClient, type WahaClient as ClienteWaha } from "@/lib/waha/client";
import { GET, PATCH } from "@/app/api/v1/channel-sessions/[id]/proxy/route";
import { lerProxyDaEmpresa, lerProxyDoCanal, PROXY_SENHA_DE_NOVO, proxyParaGravar } from "@/lib/channels/proxy-de-saida";
import { PROXY_NA_REDE_INTERNA, PROXY_SO_NOME_OU_IPV4, salvarProxyPadraoDaEmpresa } from "@/lib/channels/proxy-configurado";

const mocks = vi.hoisted(() => ({ env: { AI_CRED_AES_KEY: "" } }));
vi.mock("@/lib/env", () => ({ env: mocks.env }));
mocks.env.AI_CRED_AES_KEY = randomBytes(32).toString("base64");

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/waha/client", () => ({ getWahaClient: vi.fn() }));

const org = "11111111-1111-4111-8111-111111111111";
const canal = "22222222-2222-4222-8222-222222222222";
const contexto = { params: Promise.resolve({ id: canal }) };
const req = (body: unknown) => new NextRequest(`http://localhost/api/v1/channel-sessions/${canal}/proxy`, {
  method: "PATCH",
  body: JSON.stringify(body),
});

let linha: Record<string, unknown>;
let settings: Record<string, unknown>;
let updates: Record<string, unknown>[];
const novoCliente = () => ({ convergirConfigDaSessao: vi.fn(async (_nome: string, _opcoes: unknown) => true) });
let cliente: ReturnType<typeof novoCliente>;

/** Duas tabelas, o mesmo construtor encadeável — a rota lê `channel_sessions` e `organizations`. */
function banco() {
  return {
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const alvo = () => (tabela === "organizations" ? { id: org, settings } : linha);
      const builder = {
        select: () => builder,
        update: (patch: Record<string, unknown>) => {
          if (tabela === "channel_sessions") updates.push(patch);
          else settings = patch.settings as Record<string, unknown>;
          return builder;
        },
        eq: (k: string, v: unknown) => { filtros[k] = v; return builder; },
        is: (k: string, v: unknown) => { filtros[k] = v; return builder; },
        maybeSingle: async () => {
          const alvoAtual = alvo() as Record<string, unknown>;
          // A organização da linha importa: sem esta comparação o teste do canal
          // de OUTRA empresa passaria sem provar nada.
          const bate = Object.entries(filtros).every(([k, v]) => v === null || alvoAtual[k] === v);
          return { data: bate ? alvoAtual : null, error: null };
        },
      };
      return builder;
    },
  } as unknown as ReturnType<typeof createAdminClient>;
}

beforeEach(() => {
  vi.clearAllMocks();
  linha = {
    id: canal,
    organization_id: org,
    archived_at: null,
    metadata: { guardar_historico: true },
    waha_session_name: "owned",
    status: "WORKING",
  };
  settings = { prospecting: { provider: "scavio" } };
  updates = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: org, idioma: "pt-BR" },
    org: { orgId: org, role: "admin" },
  } as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createAdminClient).mockReturnValue(banco());
  cliente = novoCliente();
  vi.mocked(getWahaClient).mockReturnValue(cliente as unknown as ReturnType<typeof getWahaClient>);
});

describe("proxy de saída por número (#4916)", () => {
  it("exige admin: sem papel, nem lê nem grava", async () => {
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: fail("forbidden", "Acesso negado.", 403) });
    expect((await GET(req({}), contexto)).status).toBe(403);
    expect((await PATCH(req({ endereco: "http://1.1.1.1:3128" }), contexto)).status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("GET devolve o efetivo SEM a senha do proxy", async () => {
    linha.metadata = {
      proxy: proxyParaGravar({ scheme: "socks5", servidor: "203.0.113.7:1080", usuario: "numero", senha: "segredo-do-numero" }),
    };
    const res = await GET(req({}), contexto);
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data.efetivo).toEqual({
      endereco: "socks5://203.0.113.7:1080",
      scheme: "socks5",
      servidor: "203.0.113.7:1080",
      usuario: "numero",
      tem_senha: true,
    });
    expect(JSON.stringify(corpo)).not.toContain("segredo-do-numero");
    expect(corpo.data.proprio).not.toHaveProperty("senha");
  });

  it("PATCH recusa proxy malformado com 422 em pt-BR e NÃO grava nem audita", async () => {
    const res = await PATCH(req({ endereco: "socks5://" }), contexto);
    expect(res.status).toBe(422);
    const corpo = await res.json();
    expect(corpo.error.message).toContain("Endereço de proxy inválido");
    expect(updates).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("canal WORKING NÃO é reconfigurado sem confirmação — grava e avisa", async () => {
    const res = await PATCH(req({ endereco: "http://1.1.1.1:3128" }), contexto);
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data).toMatchObject({ aplicado: false, motivo: "working_sem_confirmacao", origem: "numero" });
    expect(updates).toHaveLength(1);
    expect(cliente.convergirConfigDaSessao).not.toHaveBeenCalled();
  });

  it("com confirmação explícita, WORKING é reconfigurado", async () => {
    const res = await PATCH(req({ endereco: "http://1.1.1.1:3128", confirmar_reconexao: true }), contexto);
    expect(res.status).toBe(200);
    expect((await res.json()).data.aplicado).toBe(true);
    expect(cliente.convergirConfigDaSessao).toHaveBeenCalledWith("owned", expect.objectContaining({ forcarProxy: true }));
  });

  it("canal de outra organização responde 404 e não grava", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: org, idioma: "pt-BR" },
      org: { orgId: canal, role: "admin" },
    } as Awaited<ReturnType<typeof requireRole>>);
    expect((await GET(req({}), contexto)).status).toBe(404);
    expect((await PATCH(req({ endereco: "http://1.1.1.1:3128" }), contexto)).status).toBe(404);
    expect(updates).toHaveLength(0);
  });

  it("a senha vai CIFRADA para o metadata: o texto puro não aparece no jsonb", async () => {
    const res = await PATCH(req({ endereco: "socks5://1.1.1.1:1080", usuario: "numero", senha: "segredo-em-claro" }), contexto);
    expect(res.status).toBe(200);
    expect(updates).toHaveLength(1);
    const gravado = JSON.stringify(updates[0]);
    expect(gravado).not.toContain("segredo-em-claro");
    expect(gravado).toContain("senha_cifrada");
    // E a leitura seguinte abre a senha: a tela sabe que ela existe.
    linha.metadata = (updates[0] as { metadata: Record<string, unknown> }).metadata;
    const corpo = await (await GET(req({}), contexto)).json();
    expect(corpo.data.proprio).toMatchObject({ usuario: "numero", tem_senha: true });
    expect(JSON.stringify(corpo)).not.toContain("segredo-em-claro");
  });

  it("senha em branco: o número mantém a guardada no mesmo servidor e pede de novo num servidor novo", async () => {
    linha.metadata = { proxy: proxyParaGravar({ scheme: "socks5", servidor: "1.1.1.1:1080", usuario: "numero", senha: "guardada" }) };
    const mesmo = await PATCH(req({ endereco: "socks5://1.1.1.1:1080", usuario: "numero" }), contexto);
    expect(mesmo.status).toBe(200);
    expect(lerProxyDoCanal((updates[0] as { metadata: unknown }).metadata)?.senha).toBe("guardada");

    const novo = await PATCH(req({ endereco: "socks5://8.8.8.8:1080", usuario: "numero" }), contexto);
    expect(novo.status).toBe(422);
    expect((await novo.json()).error.message).toBe(PROXY_SENHA_DE_NOVO);
    expect(updates).toHaveLength(1);
  });

  it("senha em branco: o padrão da empresa segue a mesma regra", async () => {
    settings = { proxy: proxyParaGravar({ scheme: "http", servidor: "1.1.1.1:3128", usuario: "empresa", senha: "guardada" }) };
    const mesmo = await salvarProxyPadraoDaEmpresa(banco(), org, { endereco: "http://1.1.1.1:3128", usuario: "empresa" });
    expect(mesmo).toMatchObject({ proxy: { tem_senha: true } });
    expect(lerProxyDaEmpresa(settings)?.senha).toBe("guardada");

    const novo = await salvarProxyPadraoDaEmpresa(banco(), org, { endereco: "http://1.1.1.1:3129", usuario: "empresa" });
    expect(novo).toEqual({ erro: PROXY_SENHA_DE_NOVO });
    expect(lerProxyDaEmpresa(settings)?.servidor).toBe("1.1.1.1:3128");
  });

  it.each([
    ["IP privado", "10.0.0.1:3128"],
    ["metadados da nuvem", "169.254.169.254:80"],
    ["serviço do compose", "redis:6379"],
  ])("recusa proxy na rede interna (%s) com 422, sem gravar nem auditar", async (_nome, endereco) => {
    const res = await PATCH(req({ endereco }), contexto);
    expect(res.status).toBe(422);
    expect(updates).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("literal IPv6 recebe a frase de nome ou IPv4, sem gravar", async () => {
    const res = await PATCH(req({ endereco: "[::ffff:a9fe:a9fe]:80" }), contexto);
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toBe(PROXY_SO_NOME_OU_IPV4);
    expect(updates).toHaveLength(0);
  });

  it("IP privado recebe a frase da rede interna", async () => {
    const corpo = await (await PATCH(req({ endereco: "10.0.0.1:3128" }), contexto)).json();
    expect(corpo.error.message).toBe(PROXY_NA_REDE_INTERNA);
  });

  it("remover o proxy próprio deixa a marca para a reconexão tirá-lo da sessão", async () => {
    linha.metadata = { proxy: proxyParaGravar({ scheme: "http", servidor: "1.1.1.1:3128", usuario: null, senha: null }) };
    const res = await PATCH(req({ remover: true }), contexto);
    expect(res.status).toBe(200);
    expect(updates[0]).toEqual({ metadata: { proxy_removido: true } });
  });

  it("remover o próprio com padrão da empresa aplica o padrão, não 'sem proxy'", async () => {
    linha.metadata = { proxy: proxyParaGravar({ scheme: "http", servidor: "1.1.1.1:3128", usuario: null, senha: null }) };
    settings = { proxy: proxyParaGravar({ scheme: "socks5", servidor: "8.8.8.8:1080", usuario: null, senha: null }) };
    await PATCH(req({ remover: true, confirmar_reconexao: true }), contexto);
    expect(cliente.convergirConfigDaSessao).toHaveBeenCalledWith("owned", expect.objectContaining({
      proxy: expect.objectContaining({ servidor: "8.8.8.8:1080" }),
    }));
  });

  it("padrão da empresa gravado fora da rota com destino interno: a sessão NÃO recebe o proxy", async () => {
    const { WahaClient } = await vi.importActual<{ WahaClient: typeof ClienteWaha }>("@/lib/waha/client");
    const metodos: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string | URL, init?: RequestInit) => {
      metodos.push(init?.method ?? "GET");
      return new Response(JSON.stringify({ name: "owned", status: "WORKING", engine: "NOWEB", config: { ignore: {} } }), { status: 200 });
    }));
    try {
      vi.mocked(getWahaClient).mockReturnValue(new WahaClient("http://waha:3000", "chave"));
      linha.metadata = { proxy: proxyParaGravar({ scheme: "http", servidor: "1.1.1.1:3128", usuario: null, senha: null }) };
      // Escrito direto no settings, sem a conferência que a rota de Configurações faz.
      settings = { proxy: proxyParaGravar({ scheme: "http", servidor: "10.0.0.9:3128", usuario: null, senha: null }) };
      const corpo = await (await PATCH(req({ remover: true, confirmar_reconexao: true }), contexto)).json();
      expect(corpo.data).toMatchObject({ origem: "empresa", aplicado: false, motivo: "sessao_nao_aplicou" });
      expect(metodos).not.toContain("PUT");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
