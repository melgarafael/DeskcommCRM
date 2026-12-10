/**
 * A ROTA QUE PROVA A SAÍDA — issue #4916, F3.
 *
 * `POST /api/v1/channel-sessions/[id]/proxy/teste` mede o IP de saída do proxy
 * EFETIVO do número (próprio → padrão da empresa, pela régua do #5829) e guarda
 * o resultado no `metadata` do canal. O teste usa dois servidores LOCAIS: o eco
 * (que responde como a VPS sairia) e o proxy (que responde como o proxy
 * sairia). Nada sai à rede — o caso real está descrito em
 * `lib/channels/saida-pelo-proxy.ts`.
 */
import { createServer, type Server } from "node:http";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { fail } from "@/lib/api/wrappers";
import { POST } from "@/app/api/v1/channel-sessions/[id]/proxy/teste/route";
import { destinoConferidoDoProxy, proxyParaGravar } from "@/lib/channels/proxy-de-saida";
import type * as ModuloDoProxy from "@/lib/channels/proxy-de-saida";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/waha/client", () => ({ getWahaClient: vi.fn() }));
// Os servidores de teste moram em 127.0.0.1, que a conferência de destino
// recusa — e deve recusar (provado em `saida-pelo-proxy.test.ts`). Aqui ela é
// liberada para a rota medir contra os servidores locais.
vi.mock("@/lib/channels/proxy-de-saida", async (original) => ({
  ...(await original<typeof ModuloDoProxy>()),
  destinoConferidoDoProxy: vi.fn(async () => ({ enderecos: [{ address: "127.0.0.1", family: 4 }] })),
}));

const org = "11111111-1111-4111-8111-111111111111";
const canal = "22222222-2222-4222-8222-222222222222";
const contexto = { params: Promise.resolve({ id: canal }) };
const req = () => new NextRequest(`http://localhost/api/v1/channel-sessions/${canal}/proxy/teste`, { method: "POST" });

let linha: Record<string, unknown>;
let settings: Record<string, unknown>;
let updates: Record<string, unknown>[];
let echoAtendido: number;
let respostaDoProxy: Record<string, unknown>;
let statusDoProxy: number;
/** Roda DENTRO da medição pelo proxy — o lugar de um PATCH concorrente. */
let duranteAMedicao: (() => void) | null;
const servidores: Server[] = [];

async function escutar(handler: Parameters<typeof createServer>[1]): Promise<number> {
  return new Promise((resolve) => {
    const servidor = createServer(handler);
    servidores.push(servidor);
    servidor.listen(0, "127.0.0.1", () => {
      const endereco = servidor.address();
      resolve(typeof endereco === "object" && endereco ? endereco.port : 0);
    });
  });
}

let portaProxy = 0;

beforeAll(async () => {
  const portaEco = await escutar((_req, res) => {
    echoAtendido += 1;
    res.setHeader("content-type", "application/json");
    // O IP "da instalação": é ele que o teste do proxy precisa NÃO repetir.
    res.end('{"status":"success","query":"198.51.100.7","country":"Brazil"}');
  });
  portaProxy = await escutar((_req, res) => {
    duranteAMedicao?.();
    res.statusCode = statusDoProxy;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(respostaDoProxy));
  });
  process.env.PROXY_ECHO_URL = `http://127.0.0.1:${portaEco}/eco`;
});

afterAll(async () => {
  delete process.env.PROXY_ECHO_URL;
  await Promise.all(servidores.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
});

function banco() {
  return {
    from: (tabela: string) => {
      const filtros: Record<string, unknown> = {};
      const alvo = () => (tabela === "organizations" ? { id: org, settings } : linha);
      const builder = {
        select: () => builder,
        update: (patch: Record<string, unknown>) => {
          if (tabela === "channel_sessions") updates.push(patch);
          return builder;
        },
        eq: (k: string, v: unknown) => { filtros[k] = v; return builder; },
        is: (k: string, v: unknown) => { filtros[k] = v; return builder; },
        maybeSingle: async () => {
          const alvoAtual = alvo() as Record<string, unknown>;
          const bate = Object.entries(filtros).every(([k, v]) => v === null || alvoAtual[k] === v);
          // Cópia, como o banco devolve: quem leu antes não vê a escrita de depois.
          return { data: bate ? { ...alvoAtual } : null, error: null };
        },
      };
      return builder;
    },
  } as unknown as ReturnType<typeof createAdminClient>;
}

beforeEach(() => {
  vi.clearAllMocks();
  echoAtendido = 0;
  statusDoProxy = 200;
  duranteAMedicao = null;
  respostaDoProxy = { status: "success", query: "203.0.113.9", city: "Curitiba", regionName: "Paraná", country: "Brazil" };
  linha = {
    id: canal,
    organization_id: org,
    archived_at: null,
    metadata: {
      proxy: proxyParaGravar({ scheme: "http", servidor: `127.0.0.1:${portaProxy}`, usuario: null, senha: null }),
    },
    waha_session_name: "owned",
    status: "WORKING",
  };
  settings = {};
  updates = [];
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: org, idioma: "pt-BR" },
    org: { orgId: org, role: "admin" },
  } as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(createAdminClient).mockReturnValue(banco());
});

describe("POST /channel-sessions/[id]/proxy/teste (#4916, F3)", () => {
  it("exige admin: sem papel, nem mede nem grava", async () => {
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: fail("forbidden", "Acesso negado.", 403) });

    expect((await POST(req(), contexto)).status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(echoAtendido).toBe(0);
  });

  it("tráfego pelo proxy: 200 com o IP observado e a cidade, e o resultado fica no canal", async () => {
    const res = await POST(req(), contexto);
    expect(res.status).toBe(200);

    const corpo = await res.json();
    expect(corpo.data).toMatchObject({
      ok: true,
      ip: "203.0.113.9",
      ipDireto: "198.51.100.7",
      cidade: "Curitiba",
      uf: "Paraná",
      pais: "Brazil",
    });
    expect(typeof corpo.data.em).toBe("string");

    expect(updates).toHaveLength(1);
    const metadata = (updates[0] as { metadata: Record<string, unknown> }).metadata;
    expect(metadata.proxy_saida).toMatchObject({ ip: "203.0.113.9", cidade: "Curitiba", uf: "Paraná", pais: "Brazil" });
    // O proxy gravado continua no metadata — a medição não sobrescreve a config.
    expect(metadata.proxy).toBeTruthy();
    // A medição fica presa ao proxy medido.
    expect(metadata.proxy_saida).toMatchObject({ scheme: "http", servidor: `127.0.0.1:${portaProxy}`, usuario: null });

    // O teste que passa entra na auditoria — sem a senha.
    expect(audit).toHaveBeenCalledTimes(1);
    const registro = vi.mocked(audit).mock.calls[0]?.[0];
    expect(registro).toMatchObject({
      action: "channel.proxy_tested",
      resourceId: canal,
      organizationId: org,
      metadata: { servidor: `127.0.0.1:${portaProxy}`, esquema: "http", ip: "203.0.113.9" },
    });
    expect(JSON.stringify(registro)).not.toMatch(/senha/);
  });

  it("proxy salvo DURANTE a medição não é desfeito pela gravação do resultado", async () => {
    const novo = proxyParaGravar({ scheme: "http", servidor: "198.51.100.20:3128", usuario: null, senha: null });
    duranteAMedicao = () => {
      linha.metadata = { ...(linha.metadata as Record<string, unknown>), proxy: novo, outra_chave: "do PATCH" };
    };

    const res = await POST(req(), contexto);
    expect(res.status).toBe(200);

    const metadata = (updates[0] as { metadata: Record<string, unknown> }).metadata;
    expect(metadata.proxy).toEqual(novo);
    expect(metadata.outra_chave).toBe("do PATCH");
    // E a medição gravada diz de qual proxy ela é: o cartão não a mostra para o novo.
    expect(metadata.proxy_saida).toMatchObject({ servidor: `127.0.0.1:${portaProxy}` });
  });

  it("tráfego que NÃO saiu pelo proxy: 422 e NADA é gravado", async () => {
    respostaDoProxy = { status: "success", query: "198.51.100.7", country: "Brazil" };

    const res = await POST(req(), contexto);
    expect(res.status).toBe(422);

    const corpo = await res.json();
    expect(corpo.error.message).toContain("O tráfego não saiu pelo proxy");
    expect(corpo.error.details).toMatchObject({ motivo: "nao_passou_pelo_proxy", ip_observado: "198.51.100.7" });
    expect(updates).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("cidade desconhecida: passa e guarda só o IP — sem palpite", async () => {
    respostaDoProxy = { status: "success", query: "203.0.113.9" };

    const res = await POST(req(), contexto);
    expect(res.status).toBe(200);

    const corpo = await res.json();
    expect(corpo.data).toMatchObject({ ok: true, ip: "203.0.113.9", cidade: null, uf: null, pais: null });
    expect((updates[0] as { metadata: { proxy_saida: Record<string, unknown> } }).metadata.proxy_saida)
      .toMatchObject({ ip: "203.0.113.9", cidade: null });
  });

  it("proxy recusando a credencial: 422 `proxy_recusou` e nada gravado", async () => {
    statusDoProxy = 407;
    respostaDoProxy = {};

    const res = await POST(req(), contexto);

    expect(res.status).toBe(422);
    expect((await res.json()).error.details).toMatchObject({ motivo: "proxy_recusou" });
    expect(updates).toHaveLength(0);
  });

  it("destino do proxy recusado: 422 `destino_recusado`, sem chamar o eco", async () => {
    vi.mocked(destinoConferidoDoProxy).mockResolvedValueOnce({ recusa: "rede_interna" });

    const res = await POST(req(), contexto);

    expect(res.status).toBe(422);
    const corpo = await res.json();
    expect(corpo.error.details).toMatchObject({ motivo: "destino_recusado" });
    expect(corpo.error.message).toContain("não pôde ser usado");
    expect(echoAtendido).toBe(0);
    expect(updates).toHaveLength(0);
  });

  it("número sem proxy (nem próprio, nem da empresa): 422 `sem_proxy`, sem chamar o eco", async () => {
    linha.metadata = {};

    const res = await POST(req(), contexto);

    expect(res.status).toBe(422);
    expect((await res.json()).error.details).toMatchObject({ motivo: "sem_proxy" });
    expect(echoAtendido).toBe(0);
    expect(updates).toHaveLength(0);
  });

  it("o proxy padrão da EMPRESA também é medido (a régua é a do #5829)", async () => {
    linha.metadata = {};
    settings = {
      proxy: proxyParaGravar({ scheme: "http", servidor: `127.0.0.1:${portaProxy}`, usuario: null, senha: null }),
    };

    const res = await POST(req(), contexto);

    expect(res.status).toBe(200);
    expect((await res.json()).data.cidade).toBe("Curitiba");
  });

  it("canal de outra organização: 404, nada medido e nada gravado", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: { id: org, idioma: "pt-BR" },
      org: { orgId: canal, role: "admin" },
    } as Awaited<ReturnType<typeof requireRole>>);

    const res = await POST(req(), contexto);

    expect(res.status).toBe(404);
    expect(echoAtendido).toBe(0);
    expect(updates).toHaveLength(0);
  });

  it("id que não é UUID: 422 antes de tocar no banco", async () => {
    const res = await POST(req(), { params: Promise.resolve({ id: "nao-e-uuid" }) });

    expect(res.status).toBe(422);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
