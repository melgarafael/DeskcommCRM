/**
 * O MODO "IA COM O DONO" NA ROTA (#3967, fatia 1) — e a escrita por CHAVE (#6122).
 *
 * O que este arquivo mede: o CONTRATO DE ESCRITA da rota. O ponto da issue é que
 * a conversa ganha a IA sem perder o dono, então o teste não olha só a resposta
 * 200 — ele olha o PEDIDO que a rota manda para `fn_conversation_patch`:
 *
 *   - grava `metadata.ai_com_dono` e `bot_silenced_until`, e MAIS NADA;
 *   - NÃO carrega cópia do resto do jsonb — é a ausência dela que impede a rota
 *     de desfazer a chave que outro módulo gravou entre a leitura e a escrita
 *     (o defeito medido na #6122: a troca de setor apagava `ai_com_dono`);
 *   - não toca `assigned_to_user_id`/`assignee_kind`/`assigned_at`/`status`/
 *     contadores — é a ausência de escrita que prova "a conversa não perdeu o
 *     dono nem saiu da fila";
 *   - não chama `fn_conversation_assign` (o `release`/claim da RPC) em nenhum
 *     caminho.
 *
 * A preservação do que os OUTROS módulos gravaram não se prova aqui (o dublê não
 * é o Postgres): ela mora em
 * `tests/invariants/conversa-metadata-escrita-por-chave.test.ts`, com a função
 * de verdade. Aqui se prova o que a rota PEDE.
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * - Voltar a montar `metadata` a partir da leitura (`{ ...conv.metadata, ... }`):
 *   "não carrega cópia do resto do jsonb" acusa.
 * - Acrescentar `assigned_to_user_id: null` às colunas: "escreve SÓ a chave e o
 *   silêncio" acusa.
 * - Trocar `bot_silenced_until: null` por `SILENCIO_DURAVEL` no ramo de ligar:
 *   "ligar limpa o silêncio" acusa (e é o que faria o gate calar a IA).
 * - Remover a recusa de conversa sem dono: o caso 409 acusa.
 * - Remover a recusa de contato travado: os três casos de trava acusam.
 * - Remover a régua de dono do ligar: "agent que NÃO é o dono" acusa.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

import { POST } from "./route";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const EU = "22222222-2222-4222-8222-222222222222";
const OUTRO = "33333333-3333-4333-8333-333333333333";
const CONVERSA = "44444444-4444-4444-8444-444444444444";

interface Linha {
  id?: string;
  contact_id?: string | null;
  status?: string;
  assigned_to_user_id?: string | null;
  assignee_kind?: string | null;
  bot_silenced_until?: string | null;
  metadata?: unknown;
  contacts?: { force_human: boolean | null; ai_opt_out: boolean | null; is_blocked: boolean | null } | null;
}

/** O pedido que a rota manda para `fn_conversation_patch` (migration 9715). */
type PedidoDoPatch = {
  p_organization_id?: string;
  p_conversation_id?: string;
  p_metadata_set?: Record<string, unknown>;
  p_metadata_remove?: string[];
  p_columns?: Record<string, unknown>;
  p_expect?: Record<string, unknown> | null;
};

/**
 * Dublê do client de request. Guarda o PEDIDO do patch em `patch` — é dele que
 * saem as asserções de "só isto foi escrito". `rpc` existe também para provar
 * que a rota NÃO passa por `fn_conversation_assign`.
 *
 * Não há `update` no dublê de propósito: se a rota voltar a escrever o objeto
 * inteiro por PATCH, o teste quebra em vez de passar medindo o payload errado.
 */
function duble(linha: Linha | null) {
  const estado = { patch: null as PedidoDoPatch | null, rpc: [] as string[] };
  const base: Record<string, unknown> = {};
  base.select = () => base;
  base.eq = () => base;
  base.maybeSingle = async () => ({ data: linha, error: null });
  const client = {
    from: () => base,
    rpc: async (nome: string, pedido?: PedidoDoPatch) => {
      estado.rpc.push(nome);
      if (nome !== "fn_conversation_patch") return { data: null, error: null };
      estado.patch = pedido ?? null;
      if (!linha) return { data: null, error: null };
      // A função de verdade grava SÓ as chaves nomeadas; o dublê faz o mesmo,
      // para a resposta da rota sair com o metadata que o banco devolveria.
      const metadata: Record<string, unknown> = {
        ...((linha.metadata as Record<string, unknown> | null) ?? {}),
        ...(pedido?.p_metadata_set ?? {}),
      };
      for (const chave of pedido?.p_metadata_remove ?? []) delete metadata[chave];
      return { data: { ...linha, ...(pedido?.p_columns ?? {}), metadata }, error: null };
    },
  };
  vi.mocked(createClient).mockResolvedValue(client as never);
  return estado;
}

const chamar = (corpo: unknown = { ligado: true }) =>
  POST(
    new NextRequest(`http://localhost/api/v1/conversations/${CONVERSA}/ia-com-dono`, {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "content-type": "application/json" },
    }),
    { params: Promise.resolve({ id: CONVERSA }) },
  );

function sessao(role = "agent") {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: EU, idioma: "pt-BR" },
    org: { orgId: ORG, role },
  } as Awaited<ReturnType<typeof requireRole>>);
}

const comDono = (extra: Linha = {}): Linha => ({
  id: CONVERSA,
  contact_id: "55555555-5555-4555-8555-555555555555",
  status: "claimed",
  assigned_to_user_id: EU,
  assignee_kind: "user",
  bot_silenced_until: "infinity",
  metadata: { handoff_tecnico: { chamado: "T-1" } },
  contacts: { force_human: false, ai_opt_out: false, is_blocked: false },
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  sessao();
});

describe("ia-com-dono: ligar", () => {
  it("grava metadata.ai_com_dono e limpa o silêncio — e MAIS NADA (o dono fica)", async () => {
    const estado = duble(comDono());
    const res = await chamar({ ligado: true });
    const corpo = await res.json();

    expect(res.status).toBe(200);
    expect(corpo.data.ai_com_dono).toBe(true);
    // O dono é o mesmo antes e depois: a resposta o devolve por nome.
    expect(corpo.data.dono_preservado).toBe(EU);

    const pedido = estado.patch!;
    expect(pedido.p_metadata_set).toEqual({ ai_com_dono: true });
    expect(pedido.p_metadata_remove).toEqual([]);
    expect(pedido.p_columns).toEqual({ bot_silenced_until: null });
    expect(pedido.p_expect ?? null).toBeNull();
    expect(pedido.p_organization_id).toBe(ORG);
    expect(pedido.p_conversation_id).toBe(CONVERSA);
  });

  it("NÃO chama fn_conversation_assign: nenhum release, nenhum claim", async () => {
    const estado = duble(comDono());
    await chamar({ ligado: true });
    expect(estado.rpc).toEqual(["fn_conversation_patch"]);
  });

  it("NÃO carrega cópia do resto do jsonb — a chave dos outros não vai junto", async () => {
    const estado = duble(
      comDono({
        metadata: {
          handoff_tecnico: { chamado: "T-9" },
          devolucao_ao_rodizio: { devolucoes: 2 },
          ai_com_dono: false,
        },
      }),
    );
    await chamar({ ligado: true });

    // Se a rota voltasse a mandar o objeto inteiro, ele viria aqui — e o módulo
    // que escrevesse no meio do caminho perderia a chave. O pedido só tem a
    // NOSSA chave.
    expect(estado.patch!.p_metadata_set).toEqual({ ai_com_dono: true });
    expect(JSON.stringify(estado.patch)).not.toContain("handoff_tecnico");
    expect(JSON.stringify(estado.patch)).not.toContain("devolucao_ao_rodizio");
  });

  it("a resposta traz o metadata que o BANCO devolveu (o resto continua lá)", async () => {
    duble(
      comDono({
        metadata: { handoff_tecnico: { chamado: "T-9" }, devolucao_ao_rodizio: { devolucoes: 2 } },
      }),
    );
    const res = await chamar({ ligado: true });
    const corpo = await res.json();

    expect(corpo.data.conversation.metadata).toEqual({
      handoff_tecnico: { chamado: "T-9" },
      devolucao_ao_rodizio: { devolucoes: 2 },
      ai_com_dono: true,
    });
  });

  it("recusa conversa SEM dono (não há o que preservar) e não escreve", async () => {
    const estado = duble(comDono({ assigned_to_user_id: null, assignee_kind: null }));
    const res = await chamar({ ligado: true });
    const corpo = await res.json();

    expect(res.status).toBe(409);
    expect(corpo.error.message).toContain("não tem atendente");
    expect(estado.patch).toBeNull();
  });
});

describe("ia-com-dono: desligar", () => {
  it("remove a chave do metadata e devolve o silêncio durável (estado de hoje)", async () => {
    const estado = duble(comDono({ bot_silenced_until: null, metadata: { ai_com_dono: true } }));
    const res = await chamar({ ligado: false });
    const corpo = await res.json();

    expect(res.status).toBe(200);
    expect(corpo.data.ai_com_dono).toBe(false);

    const pedido = estado.patch!;
    // Desligar REMOVE a chave: quem nunca ligou tem o mesmo jsonb de antes.
    expect(pedido.p_metadata_remove).toEqual(["ai_com_dono"]);
    expect(pedido.p_metadata_set).toEqual({});
    expect(pedido.p_columns).toEqual({ bot_silenced_until: "infinity" });
    expect(corpo.data.conversation.metadata).toEqual({});
  });

  it("desligar não exige dono (é o caminho de saída, não de entrada)", async () => {
    const estado = duble(comDono({ assigned_to_user_id: null, assignee_kind: null }));
    const res = await chamar({ ligado: false });

    expect(res.status).toBe(200);
    expect(estado.patch!.p_metadata_remove).toEqual(["ai_com_dono"]);
  });

  it("desligar não apaga a chave dos outros módulos", async () => {
    const estado = duble(comDono({ metadata: { ai_com_dono: true, handoff_tecnico: { chamado: "T-1" } } }));
    const res = await chamar({ ligado: false });
    const corpo = await res.json();

    expect(res.status).toBe(200);
    expect(estado.patch!.p_metadata_remove).toEqual(["ai_com_dono"]);
    expect(JSON.stringify(estado.patch)).not.toContain("handoff_tecnico");
    expect(corpo.data.conversation.metadata).toEqual({ handoff_tecnico: { chamado: "T-1" } });
  });
});

describe("ia-com-dono: recusas (trava do contato e conversa encerrada)", () => {
  it.each([
    ["force_human", { force_human: true, ai_opt_out: false, is_blocked: false }, "humano obrigatório"],
    ["ai_opt_out", { force_human: false, ai_opt_out: true, is_blocked: false }, "não falar com a IA"],
    ["is_blocked", { force_human: false, ai_opt_out: false, is_blocked: true }, "bloqueado"],
  ])("contato com %s: 409 e nada é escrito", async (_nome, contato, trecho) => {
    const estado = duble(comDono({ contacts: contato }));
    const res = await chamar({ ligado: true });
    const corpo = await res.json();

    expect(res.status).toBe(409);
    expect(corpo.error.message).toContain(trecho);
    expect(estado.patch).toBeNull();
  });

  it.each([
    ["closed", { status: "closed" }],
    ["archived", { status: "archived" }],
  ])("conversa %s: 409 e nada é escrito", async (_nome, extra) => {
    const estado = duble(comDono(extra));
    const res = await chamar({ ligado: true });

    expect(res.status).toBe(409);
    expect(estado.patch).toBeNull();
  });

  it("conversa inexistente: 404", async () => {
    duble(null);
    const res = await chamar({ ligado: true });
    expect(res.status).toBe(404);
  });

  it("corpo inválido: 400 e nada é escrito", async () => {
    const estado = duble(comDono());
    const res = await chamar({ ligado: "sim" });

    expect(res.status).toBe(400);
    expect(estado.patch).toBeNull();
  });
});

describe("ia-com-dono: permissões da casa", () => {
  it("requireSupportWrite roda ANTES de tudo e barra a escrita em impersonação", async () => {
    const estado = duble(comDono());
    vi.mocked(requireSupportWrite).mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }) as never,
    );

    const res = await chamar({ ligado: true });

    expect(res.status).toBe(403);
    expect(requireRole).not.toHaveBeenCalled();
    expect(estado.patch).toBeNull();
  });

  it("agent que NÃO é o dono não liga a IA na conversa do colega: 403 e nada é escrito", async () => {
    const estado = duble(comDono({ assigned_to_user_id: OUTRO }));
    const res = await chamar({ ligado: true });
    const corpo = await res.json();

    expect(res.status).toBe(403);
    expect(corpo.error.code).toBe("forbidden");
    expect(estado.patch).toBeNull();
  });

  it.each(["manager", "admin"])("%s liga a IA na conversa de outro atendente (o dono fica)", async (role) => {
    sessao(role);
    const estado = duble(comDono({ assigned_to_user_id: OUTRO }));
    const res = await chamar({ ligado: true });
    const corpo = await res.json();

    expect(res.status).toBe(200);
    expect(corpo.data.dono_preservado).toBe(OUTRO);
    expect(estado.patch!.p_columns).toEqual({ bot_silenced_until: null });
  });

  it("agent que não é o dono DESLIGA (como o pausar): 200", async () => {
    const estado = duble(comDono({ assigned_to_user_id: OUTRO, metadata: { ai_com_dono: true } }));
    const res = await chamar({ ligado: false });

    expect(res.status).toBe(200);
    expect(estado.patch!.p_columns).toEqual({ bot_silenced_until: "infinity" });
  });

  it("viewer não escreve (requireRole 'agent' recusa)", async () => {
    const estado = duble(comDono());
    vi.mocked(requireRole).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden_role" } }), { status: 403 }),
    } as unknown as Awaited<ReturnType<typeof requireRole>>);

    const res = await chamar({ ligado: true });

    expect(res.status).toBe(403);
    expect(estado.patch).toBeNull();
  });
});
