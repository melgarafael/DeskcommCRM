// @vitest-environment node
/**
 * #5296 (saída 3) — POST /api/v1/contacts/import/etiquetas-do-whatsapp.
 *
 * A rota lê as etiquetas do WhatsApp Business pela conexão pareada e soma cada
 * uma aos contatos que já existem, reusando a MESMA união da saída 2
 * (`uniaoDeEtiquetas` / `acrescentarEtiquetasAoContato`) — não há segunda régua
 * de etiqueta nesta feature.
 *
 * O que este arquivo prova é a FRONTEIRA: quem pode pedir, o que é recusado
 * antes de falar com o aparelho (canal de outro tenant, canal que não expõe
 * etiqueta, número desconectado), o resumo que a tela lê e as duas garantias
 * que não podem depender do provedor: contato de outra organização nunca é
 * tocado e conversa sem contato no CRM não é criada aqui.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { getAdapter } from "@/lib/channels";
import { validateBearerToken } from "@/lib/mcp/auth";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { POST } from "./route";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/mcp/auth", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  validateBearerToken: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// O seam chega pronto: a coluna do identificador e o DEFAULT vêm do módulo
// real (nomear provider num arquivo de `app/` é o que o lint de canal proíbe).
vi.mock("@/lib/channels", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveSessionRef: vi.fn(() => "sessao-pareada-1"),
  getAdapter: vi.fn(),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "44444444-4444-4444-8444-444444444444";
const USER = "11111111-1111-4111-8111-111111111111";
const CANAL = "33333333-3333-4333-8333-333333333333";
const TELEFONE = "+5511998887777";
const TELEFONE_ALHEIO = "+5511991112222";

interface Linha {
  id: string;
  organization_id: string;
  phone_number: string | null;
  tags: string[] | null;
  is_merged_into: string | null;
  is_anonymized: boolean;
  [k: string]: unknown;
}

interface Estado {
  contatos: Linha[];
  updates: Array<{ filtros: Array<[string, unknown]>; patch: Record<string, unknown> }>;
  rpcsDoServico: Array<{ nome: string; params: Record<string, unknown> }>;
  criados: number;
}

function contato(id: string, extra: Partial<Linha> = {}): Linha {
  return {
    id,
    organization_id: ORG,
    phone_number: null,
    tags: [],
    is_merged_into: null,
    is_anonymized: false,
    ...extra,
  };
}

/** `.from(...)` com PREDICADO: a linha só casa quando todo filtro bate. */
function banco(estado: Estado, sessao: { provider?: string | null; status?: string | null } | null) {
  function builder(tabela: string) {
    const filtros: Array<[string, unknown]> = [];
    const filtrosIn: Array<[string, unknown[]]> = [];
    let patch: Record<string, unknown> | null = null;
    // Conversa sem contato no CRM continua sem contato: `insert` aqui é defeito,
    // não caminho — a contagem é o que a rota promete.
    let insercoes = 0;
    const linhas = () => (tabela === "contacts" ? estado.contatos : []);
    const casa = (l: Record<string, unknown>) =>
      filtros.every(([c, v]) => l[c] === v) && filtrosIn.every(([c, vs]) => vs.includes(l[c]));

    const q = {
      select: () => q,
      insert: () => {
        insercoes += 1;
        estado.criados += 1;
        return q;
      },
      update: (valor: Record<string, unknown>) => {
        patch = valor;
        return q;
      },
      eq: (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return q;
      },
      is: (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return q;
      },
      not: () => q,
      in: (coluna: string, valores: unknown[]) => {
        filtrosIn.push([coluna, valores]);
        return q;
      },
      maybeSingle: async () => ({ data: linhas().find(casa) ?? null, error: null }),
      then: (comOk: (v: unknown) => unknown, comErro: (e: unknown) => unknown) => {
        if (patch) estado.updates.push({ filtros: [...filtros], patch });
        const alvos = linhas().filter(casa);
        if (patch) for (const linha of alvos) Object.assign(linha, patch);
        void insercoes;
        return Promise.resolve({ data: alvos, error: null }).then(comOk, comErro);
      },
    };
    return q;
  }

  const sessaoQuery = {
    select: () => sessaoQuery,
    eq: () => sessaoQuery,
    maybeSingle: async () => ({ data: sessao, error: null }),
  };

  vi.mocked(createAdminClient).mockReturnValue({
    from: (tabela: string) => (tabela === "channel_sessions" ? sessaoQuery : builder(tabela)),
    rpc: async (nome: string, params: Record<string, unknown>) => {
      estado.rpcsDoServico.push({ nome, params });
      return { data: null, error: null };
    },
  } as never);
  vi.mocked(createClient).mockResolvedValue({
    from: builder,
    rpc: async () => ({ data: null, error: null }),
  } as never);
}

function estadoNovo(contatos: Linha[] = []): Estado {
  return { contatos, updates: [], rpcsDoServico: [], criados: 0 };
}

function adaptador(
  etiquetas: Array<{ id: string; nome: string; tipo: number | null; ativa: boolean | null }>,
  chatsPorEtiqueta: Record<string, string[]>,
) {
  return {
    listLabels: vi.fn(async () => etiquetas),
    listLabelChats: vi.fn(async (entrada: { labelId: string }) => chatsPorEtiqueta[entrada.labelId] ?? []),
  };
}

function requisicao(corpo: unknown = { channel_session_id: CANAL }): NextRequest {
  return new NextRequest("http://localhost/api/v1/contacts/import/etiquetas-do-whatsapp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: {
      id: USER,
      email: "operador@example.com",
      full_name: "Operador",
      avatar_url: null,
      is_platform_admin: false,
      idioma: "pt-BR",
      organizations: [{ organization_id: ORG, organization_name: "Org", role: "agent" }],
    },
    org: { orgId: ORG, name: "Org", role: "agent" },
  });
});

describe("POST /api/v1/contacts/import/etiquetas-do-whatsapp", () => {
  it("a rota fica só para a sessão da tela: token recebe 403 e o aparelho nem é consultado", async () => {
    const estado = estadoNovo([contato("aaaaaaaa-1111-4111-8111-111111111111", { phone_number: TELEFONE })]);
    banco(estado, { provider: null, status: "WORKING" });
    const um = adaptador([{ id: "1", nome: "Cliente", tipo: null, ativa: true }], { "1": [`${TELEFONE.slice(1)}@c.us`] });
    vi.mocked(getAdapter).mockReturnValue(um as never);
    vi.mocked(validateBearerToken).mockResolvedValue({
      organizationId: ORG,
      role: "admin",
      actor: { type: "api_token", id: "tok-1", role: "admin" },
      apiTokenId: "tok-1",
      scopes: ["mcp:read", "mcp:write"],
    } as never);
    const req = new NextRequest("http://localhost/api/v1/contacts/import/etiquetas-do-whatsapp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer dsk_abc_def" },
      body: JSON.stringify({ channel_session_id: CANAL }),
    });

    const resposta = await POST(req);

    expect(resposta.status).toBe(403);
    expect((um as unknown as { listLabels: ReturnType<typeof vi.fn> }).listLabels).not.toHaveBeenCalled();
    expect(estado.updates).toHaveLength(0);
  });

  it("canal de outra organização responde 404 e o aparelho nem é consultado", async () => {
    const estado = estadoNovo();
    banco(estado, null);
    const um = adaptador([], {});
    vi.mocked(getAdapter).mockReturnValue(um as never);

    const resposta = await POST(requisicao());

    expect(resposta.status).toBe(404);
    expect((um as unknown as { listLabels: ReturnType<typeof vi.fn> }).listLabels).not.toHaveBeenCalled();
    expect(estado.updates).toHaveLength(0);
  });

  it("canal que não expõe etiqueta responde 409 sem falar com o transporte", async () => {
    const estado = estadoNovo();
    banco(estado, { provider: "canal-teste", status: "WORKING" });
    vi.mocked(getAdapter).mockReturnValue({ listPhonebook: vi.fn() } as never);

    const resposta = await POST(requisicao());

    expect(resposta.status).toBe(409);
    expect((await resposta.json()).error.code).toBe("channel_without_labels");
  });

  it("número desconectado responde 409 antes de qualquer leitura", async () => {
    const estado = estadoNovo();
    banco(estado, { provider: "canal-teste", status: "FAILED" });
    const um = adaptador([], {});
    vi.mocked(getAdapter).mockReturnValue(um as never);

    const resposta = await POST(requisicao());

    expect(resposta.status).toBe(409);
    expect((await resposta.json()).error.code).toBe("channel_not_working");
    expect(um.listLabels).not.toHaveBeenCalled();
  });

  it("soma as etiquetas ao contato que existe, preserva as antigas e não toca outra organização", async () => {
    const estado = estadoNovo([
      contato("aaaaaaaa-1111-4111-8111-111111111111", { phone_number: TELEFONE, tags: ["vip"] }),
      contato("bbbbbbbb-1111-4111-8111-111111111111", {
        organization_id: OUTRA_ORG,
        phone_number: TELEFONE_ALHEIO,
        tags: [],
      }),
    ]);
    banco(estado, { provider: "canal-teste", status: "WORKING" });
    const um = adaptador(
      [
        { id: "1", nome: "interessados", tipo: 5, ativa: true },
        { id: "2", nome: "clientes", tipo: 5, ativa: true },
      ],
      { "1": [`${TELEFONE.replace("+", "")}@c.us`], "2": [`${TELEFONE.replace("+", "")}@c.us`, "5511991112222@c.us"] },
    );
    vi.mocked(getAdapter).mockReturnValue(um as never);

    const resposta = await POST(requisicao());
    const corpo = (await resposta.json()) as { data: Record<string, number> };

    expect(resposta.status).toBe(200);
    // Um UPDATE só por contato, com a união inteira — a régua da saída 2.
    expect(estado.updates).toHaveLength(1);
    expect(estado.updates[0]!.patch.tags).toEqual(["vip", "interessados", "clientes"]);
    expect(corpo.data).toMatchObject({
      etiquetas_lidas: 2,
      etiquetas_importadas: 2,
      conversas_lidas: 3,
      contatos_com_etiqueta: 1,
      etiquetas_acrescentadas: 2,
      // A conversa do número alheio não é contato DESTA organização.
      sem_contato: 1,
    });
    expect(estado.contatos.find((c) => c.organization_id === OUTRA_ORG)!.tags).toEqual([]);
    // O evento sai pelo client de serviço, uma vez por contato alterado.
    expect(estado.rpcsDoServico.map((r) => r.nome)).toEqual(["emit_event"]);
  });

  it("etiqueta que o contato já tem não gera UPDATE nem evento", async () => {
    const estado = estadoNovo([
      contato("aaaaaaaa-1111-4111-8111-111111111111", { phone_number: TELEFONE, tags: ["interessados"] }),
    ]);
    banco(estado, { provider: "canal-teste", status: "WORKING" });
    vi.mocked(getAdapter).mockReturnValue(
      adaptador([{ id: "1", nome: "Interessados", tipo: 5, ativa: true }], {
        "1": [`${TELEFONE.replace("+", "")}@c.us`],
      }) as never,
    );

    const resposta = await POST(requisicao());
    const corpo = (await resposta.json()) as { data: Record<string, number> };

    expect(resposta.status).toBe(200);
    expect(estado.updates).toHaveLength(0);
    expect(estado.rpcsDoServico).toHaveLength(0);
    expect(corpo.data.contatos_com_etiqueta).toBe(0);
    expect(corpo.data.etiquetas_acrescentadas).toBe(0);
  });

  it("lista embutida do WhatsApp e etiqueta desligada não são lidas", async () => {
    const estado = estadoNovo([contato("aaaaaaaa-1111-4111-8111-111111111111", { phone_number: TELEFONE })]);
    banco(estado, { provider: "canal-teste", status: "WORKING" });
    const um = adaptador(
      [
        { id: "1", nome: "Unread", tipo: 1, ativa: true },
        { id: "2", nome: "Desligada", tipo: 5, ativa: false },
        { id: "3", nome: "Interessados", tipo: 5, ativa: true },
      ],
      { "3": [`${TELEFONE.replace("+", "")}@c.us`] },
    );
    vi.mocked(getAdapter).mockReturnValue(um as never);

    const resposta = await POST(requisicao());
    const corpo = (await resposta.json()) as { data: Record<string, number> };

    expect(corpo.data.etiquetas_lidas).toBe(3);
    expect(corpo.data.etiquetas_importadas).toBe(1);
    expect(um.listLabelChats).toHaveBeenCalledTimes(1);
    expect(um.listLabelChats).toHaveBeenCalledWith(expect.objectContaining({ labelId: "3" }));
  });

  it("conversa @lid conta em `sem_contato` mesmo quando todo telefone tem contato", async () => {
    // O @c.us TEM ficha: o único "sem contato" possível é o @lid. Grupo não
    // entra aqui porque o cliente do transporte já o corta antes da rota
    // (`conversasDaEtiqueta`, coberto em lib/waha/client-etiquetas.test.ts).
    const estado = estadoNovo([contato("aaaaaaaa-1111-4111-8111-111111111111", { phone_number: TELEFONE })]);
    banco(estado, { provider: "canal-teste", status: "WORKING" });
    vi.mocked(getAdapter).mockReturnValue(
      adaptador([{ id: "1", nome: "interessados", tipo: 5, ativa: true }], {
        "1": [`${TELEFONE.replace("+", "")}@c.us`, "123456789012345@lid"],
      }) as never,
    );

    const resposta = await POST(requisicao());
    const corpo = (await resposta.json()) as { data: Record<string, number> };

    expect(corpo.data.conversas_lidas).toBe(2);
    expect(corpo.data.contatos_com_etiqueta).toBe(1);
    expect(corpo.data.sem_contato).toBe(1);
    expect(estado.criados).toBe(0);
    expect(estado.updates).toHaveLength(1);
  });

  it("a passada fica no log de auditoria, uma vez, com o resumo", async () => {
    const estado = estadoNovo([
      contato("aaaaaaaa-1111-4111-8111-111111111111", { phone_number: TELEFONE, tags: [] }),
    ]);
    banco(estado, { provider: "canal-teste", status: "WORKING" });
    vi.mocked(getAdapter).mockReturnValue(
      adaptador([{ id: "1", nome: "interessados", tipo: 5, ativa: true }], {
        "1": [`${TELEFONE.replace("+", "")}@c.us`],
      }) as never,
    );

    const resposta = await POST(requisicao());

    expect(resposta.status).toBe(200);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "contacts.imported",
        actorUserId: USER,
        organizationId: ORG,
        metadata: expect.objectContaining({
          origem: "etiquetas_do_whatsapp",
          channel_session_id: CANAL,
          contatos_com_etiqueta: 1,
          etiquetas_acrescentadas: 1,
        }),
      }),
    );
  });

  it("contato anonimizado não recebe etiqueta e conta como sem contato", async () => {
    const estado = estadoNovo([
      contato("aaaaaaaa-1111-4111-8111-111111111111", { phone_number: TELEFONE, is_anonymized: true }),
    ]);
    banco(estado, { provider: "canal-teste", status: "WORKING" });
    vi.mocked(getAdapter).mockReturnValue(
      adaptador([{ id: "1", nome: "interessados", tipo: 5, ativa: true }], {
        "1": [`${TELEFONE.replace("+", "")}@c.us`],
      }) as never,
    );

    const resposta = await POST(requisicao());
    const corpo = (await resposta.json()) as { data: Record<string, number> };

    expect(estado.updates).toHaveLength(0);
    expect(corpo.data.sem_contato).toBe(1);
  });

  it("falha do provedor vira 502 com frase de tentar de novo — não 500 cru", async () => {
    const estado = estadoNovo();
    banco(estado, { provider: "canal-teste", status: "WORKING" });
    vi.mocked(getAdapter).mockReturnValue({
      listLabels: vi.fn(async () => {
        throw new Error("labels_422");
      }),
      listLabelChats: vi.fn(async () => []),
    } as never);

    const resposta = await POST(requisicao());

    expect(resposta.status).toBe(502);
    expect((await resposta.json()).error.code).toBe("channel_unavailable");
  });
});
