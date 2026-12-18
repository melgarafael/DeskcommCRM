import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { openSharedContactConversation } from "@/lib/messaging/open-shared-contact-conversation";
import { audit } from "@/lib/audit";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";

import { POST } from "./route";

/**
 * POST /api/v1/conversations/open-with-contact — a conversa que "Iniciar
 * conversa" abre nasce de QUEM CLICOU (#3479).
 *
 * ═══ O que esta rota deixava passar ═══
 *
 * Ela garante a conversa (cria pelo `fn_service_begin`, que INSERTA com
 * `assigned_to_user_id` nulo, ou reabre a fechada) e devolvia o id. O diálogo do
 * Inbox pedia o `claim` logo depois; a tabela de Contatos, o quadro do funil e o
 * cartão de contato NÃO pediam. Com `visibility_mode = 'own'` a conversa sem dono
 * é invisível a Atendente nenhum, então essas telas abriam um Inbox vazio — e o
 * diálogo do Inbox traduzia o mesmo estado em "está com outro atendente", sobre
 * uma conversa sem dono.
 *
 * ═══ O que se mede aqui, e o que NÃO se mede ═══
 *
 * Dublê, não banco: o que a rota DECIDE (pedir o claim, para quem, em que modo de
 * identidade) é o que este arquivo vigia. Que o banco então deixe a assinatura
 * acontecer é invariante de Postgres de verdade:
 * `tests/invariants/assumir-conversa-livre-no-modo-own.test.ts`. Os dois lados
 * são necessários — a rota certa sobre um RPC que recusa continua quebrada, e o
 * RPC certo que a rota não chama também.
 */

const ORG_A = "aaaaaaaa-0000-4000-8000-000000000001";
const USER = "aaaaaaaa-3333-4000-8000-000000000003";
const CONV = "aaaaaaaa-1111-4000-8000-000000000001";
const CONTATO = "aaaaaaaa-5555-4000-8000-000000000009";
const CONVERSA_DA_ORG = { id: CONV, organization_id: ORG_A, contact_id: CONTATO };

type Rpc = { nome: string; params: Record<string, unknown> };

/**
 * O dublê do cliente: registra os RPC e responde o que o caso pedir.
 * `leitura` é o que a RLS devolve à sessão ao ler a conversa aberta: por
 * padrão nada (o Atendente em "Só os seus" não enxerga a conversa sem dono).
 */
function clienteFake(
  resposta: { data: unknown; error: { message: string } | null },
  leitura: { data: unknown; error: { message: string } | null } = { data: null, error: null },
): {
  cliente: SupabaseClient;
  rpcs: Rpc[];
  leituras: string[];
} {
  const rpcs: Rpc[] = [];
  const leituras: string[] = [];
  const cliente = {
    from: (tabela: string) => {
      leituras.push(tabela);
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        maybeSingle: async () => leitura,
      };
      return consulta;
    },
    rpc: async (nome: string, params: Record<string, unknown>) => {
      rpcs.push({ nome, params });
      if (nome === "emit_event") return { data: null, error: null };
      return resposta;
    },
  } as unknown as SupabaseClient;
  return { cliente, rpcs, leituras };
}

function authzDeSessao(cliente: SupabaseClient) {
  return {
    ok: true as const,
    organizationId: ORG_A,
    // Como `resolveAuthDual` monta a sessão de verdade: o ator NÃO traz
    // `role`; o papel vem em `papelDaSessao`.
    actor: { type: "user" as const, id: USER },
    supabase: cliente,
    idioma: "pt-BR" as const,
    via: "session" as const,
    papelDaSessao: "agent" as const,
  };
}

function authzDeToken(cliente: SupabaseClient) {
  return {
    ...authzDeSessao(cliente),
    actor: { type: "api_token" as const, id: "aaaaaaaa-7777-4000-8000-000000000001", role: "agent" as const },
    via: "token" as const,
    papelDaSessao: undefined,
    scopes: ["mcp:write"],
  };
}

function requisicao(): NextRequest {
  return new NextRequest("http://localhost/api/v1/conversations/open-with-contact", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contact_id: CONTATO }),
  });
}

const mResolve = vi.mocked(resolveAuthDual);
const mTeto = vi.mocked(tetoDeEscritaDoToken);
const mSuporte = vi.mocked(requireSupportWrite);
const mAbrir = vi.mocked(openSharedContactConversation);

beforeEach(() => {
  vi.clearAllMocks();
  mSuporte.mockResolvedValue(null);
  mTeto.mockResolvedValue(null);
  mAbrir.mockResolvedValue({ conversation_id: CONV, contact_id: CONTATO });
});

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: vi.fn(),
  tetoDeEscritaDoToken: vi.fn(),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/inbox/atividade-de-comando", () => ({ registrarTrocaDeComando: vi.fn(async () => undefined) }));
vi.mock("@/lib/messaging/open-shared-contact-conversation", () => ({
  openSharedContactConversation: vi.fn(),
}));

describe("#3479 — abrir a conversa assume a conversa SEM dono", () => {
  it("⭐ a sessão do navegador pede o claim da conversa que acabou de abrir", async () => {
    const { cliente, rpcs } = clienteFake({ data: [CONVERSA_DA_ORG], error: null });
    mResolve.mockResolvedValue(authzDeSessao(cliente));

    const res = await POST(requisicao());
    expect(res.status).toBe(200);

    expect(rpcs).toHaveLength(2);
    expect(rpcs[0]?.nome).toBe("fn_conversation_assign");
    expect(rpcs[0]?.params).toMatchObject({
      p_organization_id: ORG_A,
      p_conversation_id: CONV,
      p_to_user_id: USER,
      p_reason: "claim",
      p_enforce_expected: true,
    });
    // `expected_assignee` NÃO vai: é o contrato de "assuma se estiver livre".
    // Mandá-lo (mesmo nulo) mudaria o significado do pedido para quem lê o RPC.
    expect(rpcs[0]?.params).not.toHaveProperty("p_expected_assignee");
    expect(rpcs[1]?.nome).toBe("emit_event");
    expect(audit).toHaveBeenCalledOnce();
    expect(registrarTrocaDeComando).toHaveBeenCalledOnce();
    // #4019 + #3216: "Iniciar conversa" só preenche card SEM responsável. Quem
    // decide é o banco, pelo motivo `claim` — o pedido não leva o 8º argumento.
    expect(rpcs[0]?.params).not.toHaveProperty("p_negocio_so_sem_dono");
  });

  it("o cliente é o da SESSÃO, nunca o admin que abriu a conversa", async () => {
    // Quem assume é quem clicou: o `changed_by` de
    // `conversation_assignment_events` é `auth.uid()`, e pelo admin ele seria
    // nulo — o registro perderia o autor exatamente no caminho do #3479.
    const { cliente, rpcs } = clienteFake({ data: [CONVERSA_DA_ORG], error: null });
    mResolve.mockResolvedValue(authzDeSessao(cliente));

    await POST(requisicao());
    expect(rpcs).toHaveLength(2);
    expect(mAbrir).toHaveBeenCalledOnce();
  });

  it("token de servidor NÃO assume em nome de ninguém", async () => {
    const { cliente, rpcs } = clienteFake({ data: [CONVERSA_DA_ORG], error: null });
    mResolve.mockResolvedValue(authzDeToken(cliente));

    const res = await POST(requisicao());
    expect(res.status).toBe(200);
    expect(rpcs).toHaveLength(0);
  });

  it("conversa que já tinha dono (zero linhas) não vira erro nem muda a resposta", async () => {
    const { cliente, rpcs } = clienteFake({ data: [], error: null });
    mResolve.mockResolvedValue(authzDeSessao(cliente));

    const res = await POST(requisicao());
    expect(res.status).toBe(200);
    expect(rpcs).toHaveLength(1);
    await expect(res.json()).resolves.toMatchObject({
      data: { conversation_id: CONV, contact_id: CONTATO },
    });
  });

  it("falha do claim não derruba a abertura (a conversa já existe)", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const { cliente } = clienteFake({ data: null, error: { message: "boom" } });
    mResolve.mockResolvedValue(authzDeSessao(cliente));

    const res = await POST(requisicao());
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ data: { conversation_id: CONV } });
    expect(erro).toHaveBeenCalled();
    erro.mockRestore();
  });

  it("canal escolhido desligado/fora do ar recusa com o motivo, sem criar e sem assumir", async () => {
    // #3483: a recusa nasce ANTES do `fn_service_begin` (é o que o dublê
    // representa aqui), então não há conversa para assumir nem para navegar —
    // e o corpo precisa dizer POR QUE, não devolver 200 com a tela parada.
    const { cliente, rpcs } = clienteFake({ data: [CONVERSA_DA_ORG], error: null });
    mResolve.mockResolvedValue(authzDeSessao(cliente));
    mAbrir.mockRejectedValue(new Error("session_unavailable"));

    const res = await POST(requisicao());

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      error: {
        code: "state_conflict",
        message: "Este canal está desligado ou fora do ar. Reative a conexão ou escolha outro canal.",
      },
    });
    // Sem conversa aberta não há claim: nenhum RPC sai da sessão.
    expect(rpcs).toHaveLength(0);
  });
});


it("número sem conta volta como 422 com motivo legível, sem assumir conversa", async () => {
  const { cliente, rpcs } = clienteFake({ data: null, error: null });
  mResolve.mockResolvedValue(authzDeSessao(cliente));
  mAbrir.mockRejectedValue(new Error("numero_sem_whatsapp"));
  const response = await POST(requisicao());
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ error: { code: "numero_sem_whatsapp", message: "Este número não tem WhatsApp." } });
  expect(rpcs).toHaveLength(0);
});

describe("abrir a conversa NÃO assume quem já enxerga (a IA não é calada)", () => {
  it("⭐ a RLS mostra a conversa à sessão: abre sem assumir", async () => {
    // Todo modo em que a conversa sem dono já aparece (padrão, "Todas",
    // setor do Atendente, gestor/admin): a leitura pela sessão devolve a linha.
    const { cliente, rpcs, leituras } = clienteFake(
      { data: [CONVERSA_DA_ORG], error: null },
      { data: { id: CONV }, error: null },
    );
    mResolve.mockResolvedValue(authzDeSessao(cliente));

    const res = await POST(requisicao());
    expect(res.status).toBe(200);
    expect(leituras).toEqual(["conversations"]);
    expect(rpcs).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("sessão real (papel em `papelDaSessao`, ator sem `role`) que não enxerga: assume", async () => {
    const { cliente, rpcs, leituras } = clienteFake({ data: [CONVERSA_DA_ORG], error: null });
    mResolve.mockResolvedValue(authzDeSessao(cliente));

    await POST(requisicao());
    expect(leituras).toEqual(["conversations"]);
    expect(rpcs[0]?.nome).toBe("fn_conversation_assign");
    expect(audit).toHaveBeenCalledOnce();
  });

  it("erro ao ler pela sessão conta como 'não enxerga': assume, como no #3479", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const { cliente, rpcs } = clienteFake(
      { data: [CONVERSA_DA_ORG], error: null },
      { data: null, error: { message: "boom" } },
    );
    mResolve.mockResolvedValue(authzDeSessao(cliente));

    const res = await POST(requisicao());
    expect(res.status).toBe(200);
    expect(rpcs[0]?.nome).toBe("fn_conversation_assign");
    erro.mockRestore();
  });

  it("token de servidor nem lê a conversa", async () => {
    const { cliente, leituras } = clienteFake({ data: [CONVERSA_DA_ORG], error: null });
    mResolve.mockResolvedValue(authzDeToken(cliente));

    await POST(requisicao());
    expect(leituras).toHaveLength(0);
  });
});
