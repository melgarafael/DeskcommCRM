/**
 * GET /api/v1/conversations/{id}/group-members (#5879) — a lista de quem a
 * equipe pode mencionar num grupo.
 *
 * O que estes casos prendem:
 *   - a leitura da conversa é filtrada pela organização ativa (defesa em
 *     profundidade além da RLS);
 *   - o próprio número da conexão fica fora da lista;
 *   - o nome vem do contato do CRM, e quem não é contato vem sem nome;
 *   - conversa que não é grupo é recusada; canal que não sabe mencionar
 *     responde lista vazia; WhatsApp fora do ar é 503 com código próprio
 *     (o compositor segue enviando texto), nunca 500.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
const { participantesDoGrupo } = vi.hoisted(() => ({ participantesDoGrupo: vi.fn() }));
// O canal de teste "canal-que-menciona" é o que sabe mencionar; a regra real de
// qual canal é esse mora na tabela de capacidade (`lib/channels/mencao-em-grupo`).
vi.mock("@/lib/channels/mencao-em-grupo", () => ({
  canalMencionaEmGrupo: (p: string | null | undefined) => p === "canal-que-menciona",
}));
vi.mock("@/lib/channels", () => ({
  CHANNEL_SESSION_REF_COLUMNS: "provider, sessao_ref",
  resolveSessionRef: (s: { sessao_ref: string }) => s.sessao_ref,
  getAdapter: () => ({ participantesDoGrupo }),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const GRUPO = "120363000000000001@g.us";

interface Montagem {
  isGroup?: boolean;
  provider?: string;
  meuTelefone?: string | null;
  contatos?: Array<Record<string, unknown>>;
  vistosNoGrupo?: Array<{ lid: string | null; group_sender: unknown }>;
  erroVistosNoGrupo?: { message: string } | null;
}

function fakeSupabase(m: Montagem) {
  const filtros: Array<{ tabela: string; coluna: string; valor: unknown }> = [];
  const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  return {
    filtros,
    rpcCalls,
    cliente: {
      rpc: async (fn: string, params: Record<string, unknown>) => {
        rpcCalls.push({ fn, params });
        return {
          data: m.vistosNoGrupo ?? [],
          error: m.erroVistosNoGrupo ?? null,
        };
      },
      from: (tabela: string) => {
        let dentro: [string, unknown[]] | null = null;
        const q: Record<string, unknown> = {
          select: () => q,
          eq: (coluna: string, valor: unknown) => {
            filtros.push({ tabela, coluna, valor });
            return q;
          },
          in: (coluna: string, valores: unknown[]) => {
            dentro = [coluna, valores];
            return q;
          },
          is: () => q,
          limit: async () => ({
            data: (m.contatos ?? []).filter((c) => !dentro || dentro[1].includes(c[dentro[0]])),
            error: null,
          }),
          maybeSingle: async () => ({
            data: {
              id: CONVERSA,
              is_group: m.isGroup ?? true,
              group_chat_id: (m.isGroup ?? true) ? GRUPO : null,
              channel_sessions: {
                provider: m.provider ?? "canal-que-menciona",
                sessao_ref: "s1",
                phone_number: m.meuTelefone === undefined ? "+5511900000000" : m.meuTelefone,
              },
            },
            error: null,
          }),
        };
        return q;
      },
    },
  };
}

async function chamar(m: Montagem = {}) {
  const fake = fakeSupabase(m);
  vi.mocked(createClient).mockResolvedValue(fake.cliente as never);
  const { GET } = await import("./route");
  const res = await GET(new NextRequest(`http://x/api/v1/conversations/${CONVERSA}/group-members`), {
    params: Promise.resolve({ id: CONVERSA }),
  });
  return { res, corpo: (await res.json()) as { data?: unknown; error?: { code: string } }, fake };
}

beforeEach(() => {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: USER, idioma: "pt-BR" },
    org: { orgId: ORG, role: "agent" },
  } as never);
  participantesDoGrupo.mockReset();
  participantesDoGrupo.mockResolvedValue([
    { jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001" },
    { jid: "20000000000002@lid", lid: "20000000000002", phone: "+5511900000002" },
    // O próprio número da conexão:
    { jid: "99999999999999@lid", lid: "99999999999999", phone: "+5511900000000" },
  ]);
});

describe("GET group-members", () => {
  it("lista os participantes, com o nome do CRM e sem o próprio número", async () => {
    const { res, corpo, fake } = await chamar({
      contatos: [{ organization_id: ORG, wa_lid: "10000000000001", name: "Ana Souza", display_name: null, phone_number: null }],
    });
    expect(res.status).toBe(200);
    expect(corpo.data).toEqual([
      { jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001", name: "Ana Souza" },
      { jid: "20000000000002@lid", lid: "20000000000002", phone: "+5511900000002", name: null },
    ]);
    expect(participantesDoGrupo).toHaveBeenCalledWith({ sessionRef: "s1", groupChatId: GRUPO });
    expect(fake.filtros).toContainEqual({ tabela: "conversations", coluna: "organization_id", valor: ORG });
  });

  it("conversa que não é grupo: 422", async () => {
    const { res, corpo } = await chamar({ isGroup: false });
    expect(res.status).toBe(422);
    expect(corpo.error?.code).toBe("nao_e_grupo");
    expect(participantesDoGrupo).not.toHaveBeenCalled();
  });

  it("canal que não sabe mencionar: lista vazia, sem ir ao transporte", async () => {
    const { res, corpo } = await chamar({ provider: "canal-sem-mencao" });
    expect(res.status).toBe(200);
    expect(corpo.data).toEqual([]);
    expect(participantesDoGrupo).not.toHaveBeenCalled();
  });

  it("WhatsApp fora do ar: 503 `canal_indisponivel`, nunca 500", async () => {
    participantesDoGrupo.mockRejectedValue(new Error("transporte_502"));
    const { res, corpo } = await chamar();
    expect(res.status).toBe(503);
    expect(corpo.error?.code).toBe("canal_indisponivel");
  });

  it("quem não pode responder não lê a lista (o papel é o de quem escreve)", async () => {
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }),
    } as never);
    const { res } = await chamar();
    expect(res.status).toBe(403);
    expect(vi.mocked(requireRole).mock.calls.at(-1)?.[0]).toBe("agent");
  });

  it("grupo com mais de 10 participantes: o último recebe o nome visto no grupo (#7250)", async () => {
    const lista = Array.from({ length: 15 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, "0");
      const lid = `100000000000${n}`;
      return { jid: `${lid}@lid`, lid, phone: `+55119000000${n}` };
    });
    participantesDoGrupo.mockResolvedValue(lista);

    const { res, corpo, fake } = await chamar({
      vistosNoGrupo: [
        {
          lid: "10000000000015",
          group_sender: { lid: "10000000000015", phone: null, name: "Zeca do Grupo" },
        },
      ],
    });
    expect(res.status).toBe(200);
    const membros = corpo.data as Array<{ lid: string | null; name: string | null }>;
    expect(membros).toHaveLength(15);
    expect(membros[0]).toMatchObject({ lid: "10000000000015", name: "Zeca do Grupo" });
    expect(fake.rpcCalls).toHaveLength(1);
    expect(fake.rpcCalls[0]).toMatchObject({
      fn: "fn_grupo_remetentes_vistos",
      params: { p_organization_id: ORG, p_conversation_id: CONVERSA },
    });
  });

  it("precedência: contato do CRM > contato pelo telefone visto > nome visto no grupo > null; pontuação é ignorada (#7250)", async () => {
    participantesDoGrupo.mockResolvedValue([
      { jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001" },
      { jid: "20000000000002@lid", lid: "20000000000002", phone: null },
      { jid: "30000000000003@lid", lid: "30000000000003", phone: "+5511900000003" },
      { jid: "40000000000004@lid", lid: "40000000000004", phone: "+5511900000004" },
    ]);

    const { res, corpo } = await chamar({
      contatos: [
        { organization_id: ORG, wa_lid: "10000000000001", name: "Ana do CRM", display_name: null, phone_number: null },
        { organization_id: ORG, wa_lid: null, name: "Bia pelo Telefone", display_name: null, phone_number: "+5511988887777" },
      ],
      vistosNoGrupo: [
        { lid: "10000000000001", group_sender: { lid: "10000000000001", phone: null, name: "Ana Perfil" } },
        { lid: "20000000000002", group_sender: { lid: "20000000000002", phone: "+5511988887777", name: "Bia Perfil" } },
        { lid: "30000000000003", group_sender: { lid: "30000000000003", phone: null, name: "Caio Perfil" } },
        { lid: "40000000000004", group_sender: { lid: "40000000000004", phone: null, name: "..." } },
      ],
    });
    expect(res.status).toBe(200);
    expect(corpo.data).toEqual([
      { jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001", name: "Ana do CRM" },
      { jid: "20000000000002@lid", lid: "20000000000002", phone: null, name: "Bia pelo Telefone" },
      { jid: "30000000000003@lid", lid: "30000000000003", phone: "+5511900000003", name: "Caio Perfil" },
      { jid: "40000000000004@lid", lid: "40000000000004", phone: "+5511900000004", name: null },
    ]);
  });

  it("falha na leitura dos nomes vistos no grupo falha aberta (200 com name: null) (#7250)", async () => {
    const { res, corpo } = await chamar({
      erroVistosNoGrupo: { message: "rpc timeout" },
    });
    expect(res.status).toBe(200);
    expect(corpo.data).toEqual([
      { jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001", name: null },
      { jid: "20000000000002@lid", lid: "20000000000002", phone: "+5511900000002", name: null },
    ]);
  });
});
