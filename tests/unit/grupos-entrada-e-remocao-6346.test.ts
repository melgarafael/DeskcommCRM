// @vitest-environment node
/**
 * Rotas de controle de entrada em grupo (#6346), do pedido à decisão, com o
 * WAHA de mentira (fetch falso) e o banco de mentira:
 *
 *  - lê pendentes (com `@lid` separado do telefone provado pelo `pn`);
 *  - aprova pelo telefone mesmo quando o membro é `@lid`;
 *  - NA DÚVIDA NÃO AGE: telefone sem pedido, ou dígitos do `@lid` usados como
 *    telefone, devolvem 409 e deixam o pedido pendente — nunca chama recusa;
 *  - recusa só por `requester_id` explícito que está na fila (id velho/errado
 *    não recusa ninguém);
 *  - remove pelo telefone conferido, mesmo com o participante em `@lid`; sem
 *    confirmação ninguém é removido;
 *  - liga/desliga aprovação de entrada e confirma relendo;
 *  - portão duplo: sessão negada não toca no WhatsApp; token `dsk_…` entra
 *    pelo `resolveAuthDual` com o escopo certo.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  requireRoleMock,
  createAdminClientMock,
  requireSupportWriteMock,
  resolveAuthDualMock,
  tetoMock,
  auditMock,
} = vi.hoisted(() => ({
  requireRoleMock: vi.fn(),
  createAdminClientMock: vi.fn(),
  requireSupportWriteMock: vi.fn(),
  resolveAuthDualMock: vi.fn(),
  tetoMock: vi.fn(),
  auditMock: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: requireRoleMock }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: createAdminClientMock }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: requireSupportWriteMock }));
vi.mock("@/lib/audit", () => ({ audit: auditMock }));
vi.mock("@/lib/api/auth-dual", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/api/auth-dual")>();
  return { ...real, resolveAuthDual: resolveAuthDualMock, tetoDeEscritaDoToken: tetoMock };
});

import { GET as lerPedidos } from "@/app/api/v1/channel-sessions/[id]/groups/join-requests/route";
import { POST as aprovarPedido } from "@/app/api/v1/channel-sessions/[id]/groups/join-requests/approve/route";
import { POST as recusarPedido } from "@/app/api/v1/channel-sessions/[id]/groups/join-requests/reject/route";
import { POST as remover } from "@/app/api/v1/channel-sessions/[id]/groups/participants/remove/route";
import {
  GET as lerAprovacao,
  PUT as definirAprovacao,
} from "@/app/api/v1/channel-sessions/[id]/groups/membership-approval/route";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const SESSAO = "00000000-0000-4000-8000-0000000000bb";
const GRUPO = "120363000000000000@g.us";

interface Chamada {
  metodo: string;
  url: string;
  corpo: unknown;
}

let pendentes: Array<Record<string, unknown>> = [];
let participantes: Array<Record<string, unknown>> = [];
let aprovacaoLigada = false;
let metadataDaSessao: Record<string, unknown> = {};
let chamadas: Chamada[] = [];
/** Os `eq` da leitura de `channel_sessions`: é o que prende a sessão à organização. */
let filtrosDaSessao: Array<[string, unknown]> = [];

function json(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
}

function instalarFetchFalso() {
  vi.stubGlobal("fetch", async (entrada: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof entrada === "string" ? entrada : entrada.toString();
    const metodo = (init?.method ?? "GET").toUpperCase();
    const corpo = init?.body ? (JSON.parse(String(init.body)) as unknown) : null;
    chamadas.push({ metodo, url, corpo });
    const caminho = new URL(url).pathname;

    if (caminho.endsWith("/settings/security/membership-approval")) {
      if (metodo === "PUT") {
        const pedido = corpo as { newMembersApprovalRequired: boolean };
        aprovacaoLigada = pedido.newMembersApprovalRequired;
      }
      return json({ newMembersApprovalRequired: aprovacaoLigada });
    }
    if (caminho.endsWith("/participants/join-requests")) return json(pendentes);
    if (caminho.endsWith("/participants/join-requests/approve")) {
      const ids = (corpo as { participants: Array<{ id: string }> }).participants.map((p) => p.id);
      return json(ids.map((id) => ({ requesterId: id, success: true })));
    }
    if (caminho.endsWith("/participants/join-requests/reject")) {
      const ids = (corpo as { participants: Array<{ id: string }> }).participants.map((p) => p.id);
      return json(ids.map((id) => ({ requesterId: id, success: true })));
    }
    if (caminho.endsWith("/participants/v2")) return json(participantes);
    if (caminho.endsWith("/participants/remove")) return json({ ok: true });
    throw new Error(`URL inesperada no WAHA falso: ${metodo} ${url}`);
  });
}

function adminFalso() {
  const sessao = { id: SESSAO, organization_id: ORG, provider: "waha", waha_session_name: "s1" };
  return {
    from(tabela: string) {
      if (tabela !== "channel_sessions") throw new Error(`tabela inesperada: ${tabela}`);
      return {
        select: () => {
          const consulta = {
            eq(coluna: string, valor: unknown) {
              filtrosDaSessao.push([coluna, valor]);
              return consulta;
            },
            maybeSingle: async () => ({
              data: { ...sessao, metadata: metadataDaSessao },
              error: null,
            }),
          };
          return consulta;
        },
        update: (valores: { metadata: Record<string, unknown> }) => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: async () => {
                  metadataDaSessao = valores.metadata;
                  return { data: { id: SESSAO }, error: null };
                },
              }),
            }),
          }),
        }),
      };
    },
  };
}

function requisicao(url: string, init?: { method?: string; body?: unknown; bearer?: string }): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init?.bearer) headers.authorization = `Bearer ${init.bearer}`;
  return new NextRequest(url, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

const ctx = { params: Promise.resolve({ id: SESSAO }) };
const chamadasDe = (sufixo: string) => chamadas.filter((c) => new URL(c.url).pathname.endsWith(sufixo));

beforeEach(() => {
  vi.stubEnv("WAHA_API_BASE_URL", "http://waha.teste");
  vi.stubEnv("WAHA_API_KEY", "chave-de-teste");
  pendentes = [
    {
      requesterId: "10000000000001@lid",
      requesterPn: "5531988887777@c.us",
      requestMethod: "invite_link",
      timestamp: 1700000000,
    },
    {
      requesterId: "10000000000002@lid",
      requesterPn: null,
      requestMethod: "admin_add",
      timestamp: null,
    },
  ];
  participantes = [
    { id: "10000000000001@lid", pn: "5531988887777@c.us", role: "member" },
    { id: "10000000000009@lid", pn: "5531966665555@c.us", role: "member" },
  ];
  aprovacaoLigada = false;
  metadataDaSessao = {};
  chamadas = [];
  filtrosDaSessao = [];
  instalarFetchFalso();

  const admin = adminFalso();
  requireRoleMock.mockReset();
  requireRoleMock.mockResolvedValue({ ok: true, org: { orgId: ORG }, user: { id: "u-1" } });
  createAdminClientMock.mockReset();
  createAdminClientMock.mockReturnValue(admin);
  requireSupportWriteMock.mockReset();
  requireSupportWriteMock.mockResolvedValue(null);
  resolveAuthDualMock.mockReset();
  resolveAuthDualMock.mockResolvedValue({
    ok: true,
    organizationId: ORG,
    actor: { type: "user", id: "u-token" },
    supabase: admin,
    via: "token",
    apiTokenId: "tok-1",
  });
  tetoMock.mockReset();
  tetoMock.mockResolvedValue(null);
  auditMock.mockReset();
  auditMock.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function urlDoGrupo(sufixo: string): string {
  return `http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/${sufixo}?group_chat_id=${encodeURIComponent(GRUPO)}`;
}

describe("GET pendentes", () => {
  it("lista os pedidos com @lid e telefone separados (pn só vira telefone quando existe)", async () => {
    const res = await lerPedidos(requisicao(urlDoGrupo("join-requests")), ctx);
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as {
      data: { pedidos: Array<{ requester_id: string; lid: string; phone: string | null; request_method: string }> };
    };
    expect(requireRoleMock).toHaveBeenCalledWith("manager", {
      requestId: expect.any(String),
      resource: "channel_session_groups",
    });
    expect(corpo.data.pedidos).toEqual([
      {
        requester_id: "10000000000001@lid",
        requester_pn: "5531988887777@c.us",
        lid: "10000000000001",
        phone: "+5531988887777",
        request_method: "invite_link",
        timestamp: 1700000000,
      },
      {
        requester_id: "10000000000002@lid",
        requester_pn: null,
        lid: "10000000000002",
        phone: null,
        request_method: "admin_add",
        timestamp: null,
      },
    ]);
    expect(chamadas).toHaveLength(1);
    expect(new URL(chamadas[0]!.url).pathname).toBe(`/api/s1/groups/${encodeURIComponent(GRUPO)}/participants/join-requests`);
  });

  it("sessão negada pelo requireRole devolve a resposta dele e não chama o WhatsApp", async () => {
    requireRoleMock.mockResolvedValueOnce({ ok: false, response: json({ error: { code: "forbidden_role" } }, 403) });
    const res = await lerPedidos(requisicao(urlDoGrupo("join-requests")), ctx);
    expect(res.status).toBe(403);
    expect(chamadas).toEqual([]);
  });
});

describe("POST aprovar pelo telefone", () => {
  it("aprova o pedido @lid conferindo o telefone provado pelo pn", async () => {
    const res = await aprovarPedido(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/approve`, {
        method: "POST",
        body: { group_chat_id: GRUPO, phone: "+55 (31) 98888-7777" },
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { aprovado: { requester_id: string; lid: string; phone: string } } };
    expect(corpo.data.aprovado).toMatchObject({
      requester_id: "10000000000001@lid",
      lid: "10000000000001",
      phone: "+5531988887777",
    });
    // O corpo que vai ao WAHA leva o @lid — nunca o telefone como id.
    expect(chamadasDe("/join-requests/approve")).toHaveLength(1);
    expect(chamadasDe("/join-requests/approve")[0]!.corpo).toEqual({
      participants: [{ id: "10000000000001@lid" }],
    });
    expect(chamadasDe("/join-requests/reject")).toEqual([]);
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.group_join_request_approved",
        metadata: expect.objectContaining({ requester_id: "10000000000001@lid", como: "telefone_conferido" }),
      }),
    );
  });

  it("NA DÚVIDA NÃO AGE: dígitos do @lid não são telefone; o pedido fica pendente e nada é recusado", async () => {
    const res = await aprovarPedido(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/approve`, {
        method: "POST",
        // Os 14 dígitos do requesterId @lid do segundo pedido. Se o código
        // lesse o @lid como telefone, aprovaria/recusaria a pessoa errada.
        body: { group_chat_id: GRUPO, phone: "10000000000002" },
      }),
      ctx,
    );
    expect(res.status).toBe(409);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("pedido_nao_encontrado");
    expect(corpo.error.message).toContain("Nada foi recusado");
    expect(chamadasDe("/join-requests/approve")).toEqual([]);
    expect(chamadasDe("/join-requests/reject")).toEqual([]);
    // A fila continua intacta: os dois pedidos seguem pendentes.
    expect(pendentes).toHaveLength(2);
  });

  it("telefone que não confere com nenhum pendente devolve 409 e não chama approve nem reject", async () => {
    const res = await aprovarPedido(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/approve`, {
        method: "POST",
        body: { group_chat_id: GRUPO, phone: "5541999998888" },
      }),
      ctx,
    );
    expect(res.status).toBe(409);
    expect(chamadasDe("/join-requests/approve")).toEqual([]);
    expect(chamadasDe("/join-requests/reject")).toEqual([]);
    expect(pendentes).toHaveLength(2);
  });

  it("dois pendentes com o mesmo telefone = ambíguo: 409 e não decide nenhum", async () => {
    pendentes.push({
      requesterId: "10000000000003@lid",
      requesterPn: "5531988887777@c.us",
      requestMethod: "invite_link",
      timestamp: 1700000001,
    });
    const res = await aprovarPedido(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/approve`, {
        method: "POST",
        body: { group_chat_id: GRUPO, phone: "5531988887777" },
      }),
      ctx,
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("pedido_ambiguo");
    expect(chamadasDe("/join-requests/approve")).toEqual([]);
    expect(chamadasDe("/join-requests/reject")).toEqual([]);
  });

  it("token dsk_… entra pelo resolveAuthDual com mcp:write e aprova a automação", async () => {
    // #6346 (decisão B) — a chave só opera depois que um Gerente ligou o
    // controle de entrada por API NESTE número (`metadata` da conexão).
    metadataDaSessao = { controle_de_entrada_por_api: true };
    const res = await aprovarPedido(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/approve`, {
        method: "POST",
        bearer: "dsk_teste",
        body: { group_chat_id: GRUPO, phone: "5531988887777" },
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(requireRoleMock).not.toHaveBeenCalled();
    expect(resolveAuthDualMock).toHaveBeenCalledWith(
      expect.any(NextRequest),
      expect.objectContaining({
        resource: "channel_session_groups",
        role: "manager",
        scope: "mcp:write",
      }),
    );
    expect(tetoMock).toHaveBeenCalledWith(expect.objectContaining({ apiTokenId: "tok-1" }), "channel_session_groups", expect.any(String));
    expect(chamadasDe("/join-requests/approve")).toHaveLength(1);
    expect(chamadasDe("/join-requests/reject")).toEqual([]);
  });
});

describe("POST recusar explicitamente", () => {
  it("recusa somente o requester_id pedido, que está na lista de pendentes", async () => {
    const res = await recusarPedido(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/reject`, {
        method: "POST",
        body: { group_chat_id: GRUPO, requester_id: "10000000000002@lid" },
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { recusado: { requester_id: string; phone: string | null } } };
    expect(corpo.data.recusado.requester_id).toBe("10000000000002@lid");
    expect(corpo.data.recusado.phone).toBeNull();
    expect(chamadasDe("/join-requests/reject")).toHaveLength(1);
    expect(chamadasDe("/join-requests/reject")[0]!.corpo).toEqual({
      participants: [{ id: "10000000000002@lid" }],
    });
    expect(chamadasDe("/join-requests/approve")).toEqual([]);
  });

  it("requester_id que não está mais pendente = 409 e nenhuma recusa", async () => {
    const res = await recusarPedido(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/reject`, {
        method: "POST",
        body: { group_chat_id: GRUPO, requester_id: "10000000000099@lid" },
      }),
      ctx,
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("pedido_nao_encontrado");
    expect(chamadasDe("/join-requests/reject")).toEqual([]);
    expect(chamadasDe("/join-requests/approve")).toEqual([]);
  });
});

describe("POST remover participante pelo telefone", () => {
  it("remove o participante @lid quando o pn confere com o telefone", async () => {
    const res = await remover(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/participants/remove`, {
        method: "POST",
        body: { group_chat_id: GRUPO, phone: "5531988887777" },
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: { removido: { jid: string; lid: string; phone: string } } };
    expect(corpo.data.removido).toEqual({
      jid: "10000000000001@lid",
      lid: "10000000000001",
      phone: "+5531988887777",
    });
    expect(chamadasDe("/participants/remove").length).toBe(1);
    expect(chamadasDe("/participants/remove")[0]!.corpo).toEqual({
      participants: [{ id: "10000000000001@lid" }],
    });
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: "channel.group_participant_removed" }),
    );
  });

  it("telefone sem participante confirmado = 409 e NINGUÉM é removido", async () => {
    const res = await remover(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/participants/remove`, {
        method: "POST",
        body: { group_chat_id: GRUPO, phone: "10000000000009" },
      }),
      ctx,
    );
    expect(res.status).toBe(409);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("participante_nao_confirmado");
    expect(corpo.error.message).toContain("Ninguém foi removido");
    expect(chamadasDe("/participants/remove")).toEqual([]);
    expect(participantes).toHaveLength(2);
  });
});

describe("POST remover: telefone repetido", () => {
  it("dois participantes com o mesmo telefone = ambíguo: 409 e NINGUÉM é removido", async () => {
    participantes.push({ id: "10000000000003@lid", pn: "5531988887777@c.us", role: "member" });
    const res = await remover(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/participants/remove`, {
        method: "POST",
        body: { group_chat_id: GRUPO, phone: "5531988887777" },
      }),
      ctx,
    );
    expect(res.status).toBe(409);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("participante_ambiguo");
    expect(corpo.error.message).toContain("Ninguém foi removido");
    expect(chamadasDe("/participants/remove")).toEqual([]);
    expect(auditMock).not.toHaveBeenCalled();
  });
});

describe("papel, escopo e organização pedidos nas escritas", () => {
  const url = (sufixo: string) => `http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/${sufixo}`;
  const ESCRITAS = [
    {
      nome: "remover",
      chamar: (bearer?: string) =>
        remover(
          requisicao(url("participants/remove"), {
            method: "POST",
            bearer,
            body: { group_chat_id: GRUPO, phone: "5531988887777" },
          }),
          ctx,
        ),
    },
    {
      nome: "recusar",
      chamar: (bearer?: string) =>
        recusarPedido(
          requisicao(url("join-requests/reject"), {
            method: "POST",
            bearer,
            body: { group_chat_id: GRUPO, requester_id: "10000000000002@lid" },
          }),
          ctx,
        ),
    },
    {
      nome: "ligar a aprovação",
      chamar: (bearer?: string) =>
        definirAprovacao(
          requisicao(url("membership-approval"), {
            method: "PUT",
            bearer,
            body: { group_chat_id: GRUPO, new_members_approval_required: true },
          }),
          ctx,
        ),
    },
  ];

  it.each(ESCRITAS)("$nome pela sessão pede Gerente e lê só a sessão desta organização", async ({ chamar }) => {
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(resolveAuthDualMock).not.toHaveBeenCalled();
    expect(requireRoleMock).toHaveBeenCalledTimes(1);
    expect(requireRoleMock).toHaveBeenCalledWith("manager", {
      requestId: expect.any(String),
      resource: "channel_session_groups",
    });
    expect(filtrosDaSessao).toEqual([
      ["organization_id", ORG],
      ["id", SESSAO],
    ]);
  });

  it.each(ESCRITAS)("$nome com a sessão recusada não toca no WhatsApp", async ({ chamar }) => {
    requireRoleMock.mockResolvedValueOnce({ ok: false, response: json({ error: { code: "forbidden_role" } }, 403) });
    const res = await chamar();
    expect(res.status).toBe(403);
    expect(chamadas).toEqual([]);
  });

  it.each(ESCRITAS)("$nome por chave pede Gerente e o escopo de escrita", async ({ chamar }) => {
    metadataDaSessao = { controle_de_entrada_por_api: true };
    const res = await chamar("dsk_teste");
    expect(res.status).toBe(200);
    expect(requireRoleMock).not.toHaveBeenCalled();
    expect(resolveAuthDualMock).toHaveBeenCalledTimes(1);
    expect(resolveAuthDualMock).toHaveBeenCalledWith(
      expect.any(NextRequest),
      expect.objectContaining({ resource: "channel_session_groups", role: "manager", scope: "mcp:write" }),
    );
    expect(filtrosDaSessao).toEqual([
      ["organization_id", ORG],
      ["id", SESSAO],
    ]);
  });
});

describe("GET/PUT aprovação de entrada", () => {
  it("lê o estado atual e devolve no corpo", async () => {
    aprovacaoLigada = true;
    const res = await lerAprovacao(requisicao(urlDoGrupo("membership-approval")), ctx);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { new_members_approval_required: boolean } }).data).toEqual({
      new_members_approval_required: true,
    });
  });

  it("liga a aprovação e confirma relendo: PUT e GET no mesmo gesto", async () => {
    const res = await definirAprovacao(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/membership-approval`, {
        method: "PUT",
        body: { group_chat_id: GRUPO, new_members_approval_required: true },
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { new_members_approval_required: boolean } }).data).toEqual({
      new_members_approval_required: true,
    });
    expect(chamadas.map((c) => c.metodo)).toEqual(["PUT", "GET"]);
    expect(chamadas[0]!.corpo).toEqual({ newMembersApprovalRequired: true });
    expect(aprovacaoLigada).toBe(true);
  });
});

// ── #6346 (decisão B) — "Permitir controle de entrada por API" (por NÚMERO) ──
describe("interruptor por número do controle de entrada por API", () => {
  const token = "dsk_teste";

  function chamadasPorToken(): Array<() => Promise<Response>> {
    return [
      () => lerPedidos(requisicao(urlDoGrupo("join-requests"), { bearer: token }), ctx),
      () =>
        aprovarPedido(
          requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/approve`, {
            method: "POST",
            bearer: token,
            body: { group_chat_id: GRUPO, phone: "5531988887777" },
          }),
          ctx,
        ),
      () =>
        recusarPedido(
          requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/reject`, {
            method: "POST",
            bearer: token,
            body: { group_chat_id: GRUPO, requester_id: "10000000000002@lid" },
          }),
          ctx,
        ),
      () =>
        remover(
          requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/participants/remove`, {
            method: "POST",
            bearer: token,
            body: { group_chat_id: GRUPO, phone: "5531988887777" },
          }),
          ctx,
        ),
      () => lerAprovacao(requisicao(urlDoGrupo("membership-approval"), { bearer: token }), ctx),
      () =>
        definirAprovacao(
          requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/membership-approval`, {
            method: "PUT",
            bearer: token,
            body: { group_chat_id: GRUPO, new_members_approval_required: true },
          }),
          ctx,
        ),
    ];
  }

  it("desligado por padrão: as seis rotas por chave respondem 403 'desligado' sem falar com o WhatsApp", async () => {
    for (const chamar of chamadasPorToken()) {
      const res = await chamar();
      expect(res.status).toBe(403);
      const corpo = (await res.json()) as { error: { code: string; message: string } };
      expect(corpo.error.code).toBe("controle_de_entrada_por_api_desligado");
      expect(corpo.error.message).toContain("Conexões › Grupos");
    }
    // Nada tocou o transporte, a fila está intacta e a chave não se ligou sozinha.
    expect(chamadas).toEqual([]);
    expect(aprovacaoLigada).toBe(false);
    expect(pendentes).toHaveLength(2);
    expect(participantes).toHaveLength(2);
    expect(metadataDaSessao).toEqual({});
  });

  it("ligado no metadata DESTE número: o token volta a operar (aprova pelo telefone)", async () => {
    metadataDaSessao = { controle_de_entrada_por_api: true };
    const res = await aprovarPedido(
      requisicao(`http://crm.teste/api/v1/channel-sessions/${SESSAO}/groups/join-requests/approve`, {
        method: "POST",
        bearer: token,
        body: { group_chat_id: GRUPO, phone: "5531988887777" },
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(chamadasDe("/join-requests/approve")).toHaveLength(1);
  });

  it("a sessão de gerente (a tela) não depende do interruptor: com ele desligado, lê os pendentes", async () => {
    metadataDaSessao = {};
    const res = await lerPedidos(requisicao(urlDoGrupo("join-requests")), ctx);
    expect(res.status).toBe(200);
    expect(chamadasDe("/participants/join-requests")).toHaveLength(1);
  });
});
