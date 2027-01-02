import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/grupos/servico", async (orig) => ({
  ...(await orig<typeof import("@/lib/grupos/servico")>()),
  criarDepsDeGrupos: vi.fn(() => ({})),
  listarGruposComCausa: vi.fn(),
  alternarGrupo: vi.fn(),
  definirControleDeEntradaPorApi: vi.fn(),
  definirLigarGruposNovos: vi.fn(),
  definirIaDoGrupo: vi.fn(),
  liberarLeituraDeGrupos: vi.fn(),
}));

import { requireRole } from "@/lib/auth/require-role";
import {
  alternarGrupo,
  definirControleDeEntradaPorApi,
  definirIaDoGrupo,
  definirLigarGruposNovos,
  GrupoError,
  liberarLeituraDeGrupos,
  listarGruposComCausa,
} from "@/lib/grupos/servico";
import { GET, PUT } from "./route";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESS = "22222222-2222-4222-8222-222222222222";
const ctx = { params: Promise.resolve({ id: SESS }) };
const autorizado = () =>
  vi.mocked(requireRole).mockResolvedValue({ ok: true, user: { id: "u1" }, org: { orgId: ORG, role: "manager" } } as never);

beforeEach(() => vi.clearAllMocks());

describe("grupos do número", () => {
  it("atendente não liga grupo (a rota exige gerente)", async () => {
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) } as never);
    const res = await PUT(new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ group_chat_id: "1@g.us", enabled: true }) }), ctx);
    expect(res.status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith("manager", expect.anything());
    expect(alternarGrupo).not.toHaveBeenCalled();
  });
  it("lista os grupos com a organização da sessão, nunca do body", async () => {
    autorizado();
    vi.mocked(listarGruposComCausa).mockResolvedValue({
      grupos: [{ chatId: "1@g.us", subject: "A", enabled: false, enabledAt: null, presente: true, iaResponde: false }],
      causa: null,
      ligarGruposNovos: false,
      controleDeEntradaPorApi: false,
    });
    const res = await GET(new NextRequest("http://x"), ctx);
    expect(res.status).toBe(200);
    // #5849 — `meta` passou a existir sempre, com a chave por número; a CAUSA
    // é que continua ausente quando não há causa medida.
    // #6346 — o interruptor por número do controle de entrada por API entra no
    // mesmo `meta`, desligado por padrão.
    const corpo = (await res.json()) as {
      meta: { ligar_grupos_novos: boolean; controle_de_entrada_por_api: boolean; causa?: unknown };
    };
    expect(corpo.meta).toEqual({
      ligar_grupos_novos: false,
      controle_de_entrada_por_api: false,
    });
    expect(listarGruposComCausa).toHaveBeenCalledWith(expect.anything(), { organizationId: ORG, channelSessionId: SESS });
  });
  it("#5365: lista vazia com ignore.groups ligado devolve a CAUSA em meta, sem culpar o número", async () => {
    autorizado();
    vi.mocked(listarGruposComCausa).mockResolvedValue({
      grupos: [],
      causa: {
        codigo: "ignore_groups_ligado",
        mensagem: "A sessão deste número está com ignore.groups ligado no canal: os grupos não são lidos.",
        passos: ["desligue", "reinicie"],
        doc: "docs/grupos-vazio-ignore-groups.md",
      },
      ligarGruposNovos: false,
      controleDeEntradaPorApi: false,
    });
    const res = await GET(new NextRequest("http://x"), ctx);
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: unknown[]; meta: { causa: { codigo: string } } };
    expect(corpo.data).toEqual([]);
    expect(corpo.meta.causa.codigo).toBe("ignore_groups_ligado");
  });
  it("liga um grupo", async () => {
    autorizado();
    vi.mocked(alternarGrupo).mockResolvedValue({ enabled: true });
    const res = await PUT(new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ group_chat_id: "1@g.us", subject: "A", enabled: true, organization_id: "outra" }) }), ctx);
    expect(res.status).toBe(200);
    expect(alternarGrupo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ organizationId: ORG, groupChatId: "1@g.us", ligar: true, actorUserId: "u1" }));
  });
  it("filtro não confirmado vira 502 e o grupo não fica ligado", async () => {
    autorizado();
    vi.mocked(alternarGrupo).mockRejectedValue(new GrupoError("filtro_nao_confirmado"));
    const res = await PUT(new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ group_chat_id: "1@g.us", enabled: true }) }), ctx);
    expect(res.status).toBe(502);
  });
  it("WhatsApp fora do ar na listagem vira 502 com envelope de erro, não 500 cru", async () => {
    autorizado();
    vi.mocked(listarGruposComCausa).mockRejectedValue(new Error("groups_422"));
    const res = await GET(new NextRequest("http://x"), ctx);
    expect(res.status).toBe(502);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("channel_unavailable");
    expect(corpo.error.message).toMatch(/não respondeu/);
  });
  it("body inválido é 400", async () => {
    autorizado();
    const res = await PUT(new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ group_chat_id: "5568@c.us", enabled: "sim" }) }), ctx);
    expect(res.status).toBe(400);
  });

  // ── #2729 — a chave POR GRUPO "Permitir que a IA responda neste grupo" ────
  it("#2729: libera a IA num grupo, sem tocar no filtro do WhatsApp", async () => {
    autorizado();
    vi.mocked(definirIaDoGrupo).mockResolvedValue({ ia_responde: true });
    const res = await PUT(
      new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ group_chat_id: "1@g.us", ia_responde: true }) }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(definirIaDoGrupo).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ organizationId: ORG, groupChatId: "1@g.us", iaResponde: true, actorUserId: "u1" }));
    expect(alternarGrupo).not.toHaveBeenCalled();
    // O mesmo `organization_id` forjado no body que o teste acima prova ignorado.
    expect(vi.mocked(definirIaDoGrupo).mock.calls[0]![1]).not.toHaveProperty("organization_id");
  });

  it("#2729: grupo desligado é 409 — não há chave para liberar", async () => {
    autorizado();
    vi.mocked(definirIaDoGrupo).mockRejectedValue(new GrupoError("grupo_desligado"));
    const res = await PUT(
      new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ group_chat_id: "1@g.us", ia_responde: true }) }),
      ctx,
    );
    expect(res.status).toBe(409);
  });

  it("#2729: body sem nada para alterar é 400", async () => {
    autorizado();
    const res = await PUT(
      new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ group_chat_id: "1@g.us" }) }),
      ctx,
    );
    expect(res.status).toBe(400);
    expect(alternarGrupo).not.toHaveBeenCalled();
    expect(definirIaDoGrupo).not.toHaveBeenCalled();
  });

  // ── #5365 — "Liberar a leitura de grupos" pela própria aba ────────────────
  it("#5365: liberar a leitura de grupos usa a organização da sessão e não liga grupo nenhum", async () => {
    autorizado();
    vi.mocked(liberarLeituraDeGrupos).mockResolvedValue({ leitura_liberada: true, registrada_no_crm: true });
    const res = await PUT(
      new NextRequest("http://x", {
        method: "PUT",
        body: JSON.stringify({ liberar_leitura: true, organization_id: "outra" }),
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { leitura_liberada: true, registrada_no_crm: true } });
    expect(liberarLeituraDeGrupos).toHaveBeenCalledWith(expect.anything(), {
      organizationId: ORG,
      channelSessionId: SESS,
      actorUserId: "u1",
      requestId: expect.any(String),
    });
    expect(alternarGrupo).not.toHaveBeenCalled();
    expect(definirIaDoGrupo).not.toHaveBeenCalled();
  });

  it("#5365: o canal não confirmou a liberação → 502, sem 500 cru", async () => {
    autorizado();
    vi.mocked(liberarLeituraDeGrupos).mockRejectedValue(new GrupoError("filtro_nao_confirmado"));
    const res = await PUT(
      new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ liberar_leitura: true }) }),
      ctx,
    );
    expect(res.status).toBe(502);
  });
});

describe("#5849 — a chave por número 'Ligar grupos novos automaticamente'", () => {
  it("GET devolve a chave em meta, junto da organização da sessão", async () => {
    autorizado();
    vi.mocked(listarGruposComCausa).mockResolvedValue({ grupos: [], causa: null, ligarGruposNovos: true, controleDeEntradaPorApi: false });
    const res = await GET(new NextRequest("http://x"), ctx);
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { meta: { ligar_grupos_novos: boolean } };
    expect(corpo.meta.ligar_grupos_novos).toBe(true);
  });

  it("#6346: GET devolve o interruptor de controle de entrada por API em meta (desligado por padrão)", async () => {
    autorizado();
    vi.mocked(listarGruposComCausa).mockResolvedValue({ grupos: [], causa: null, ligarGruposNovos: false, controleDeEntradaPorApi: true });
    const res = await GET(new NextRequest("http://x"), ctx);
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { meta: { controle_de_entrada_por_api: boolean } };
    expect(corpo.meta.controle_de_entrada_por_api).toBe(true);
  });

  it("#6346: PUT com `controle_de_entrada_por_api` chama o serviço com o ator logado e NÃO alterna grupo", async () => {
    autorizado();
    vi.mocked(definirControleDeEntradaPorApi).mockResolvedValue({ controle_de_entrada_por_api: true, registrado: true });
    const res = await PUT(
      new NextRequest("http://x", {
        method: "PUT",
        body: JSON.stringify({ controle_de_entrada_por_api: true }),
      }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { controle_de_entrada_por_api: true, registrado: true } });
    expect(definirControleDeEntradaPorApi).toHaveBeenCalledWith(expect.anything(), {
      organizationId: ORG,
      channelSessionId: SESS,
      ligado: true,
      actorUserId: "u1",
      requestId: expect.any(String),
    });
    expect(alternarGrupo).not.toHaveBeenCalled();
    expect(definirLigarGruposNovos).not.toHaveBeenCalled();
  });

  it("#6346: `controle_de_entrada_por_api` junto de `group_chat_id` é 400 — um corpo, um gesto", async () => {
    autorizado();
    const res = await PUT(
      new NextRequest("http://x", {
        method: "PUT",
        body: JSON.stringify({ controle_de_entrada_por_api: true, group_chat_id: "1@g.us", enabled: true }),
      }),
      ctx,
    );
    expect(res.status).toBe(400);
    expect(definirControleDeEntradaPorApi).not.toHaveBeenCalled();
    expect(alternarGrupo).not.toHaveBeenCalled();
  });

  it("PUT com `ligar_grupos_novos` chama o serviço com o ator logado, e NÃO alterna grupo", async () => {
    autorizado();
    vi.mocked(definirLigarGruposNovos).mockResolvedValue({ ligar_grupos_novos: true, registrado: true });
    const res = await PUT(
      new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ ligar_grupos_novos: true }) }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(definirLigarGruposNovos).toHaveBeenCalledWith(expect.anything(), {
      organizationId: ORG,
      channelSessionId: SESS,
      ligado: true,
      actorUserId: "u1",
      requestId: expect.any(String),
    });
    expect(alternarGrupo).not.toHaveBeenCalled();
    expect(liberarLeituraDeGrupos).not.toHaveBeenCalled();
    const corpo = (await res.json()) as { data: { ligar_grupos_novos: boolean; registrado: boolean } };
    expect(corpo.data).toEqual({ ligar_grupos_novos: true, registrado: true });
  });

  it("PUT com `ligar_grupos_novos: false` desliga sem confundir com ligar grupo", async () => {
    autorizado();
    vi.mocked(definirLigarGruposNovos).mockResolvedValue({ ligar_grupos_novos: false, registrado: true });
    const res = await PUT(
      new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ ligar_grupos_novos: false }) }),
      ctx,
    );
    expect(res.status).toBe(200);
    expect(vi.mocked(definirLigarGruposNovos).mock.calls[0]![1]).toMatchObject({ ligado: false });
    expect(alternarGrupo).not.toHaveBeenCalled();
  });

  it("corpo com os dois gestos ao mesmo tempo é 400 — um corpo, um gesto", async () => {
    autorizado();
    const res = await PUT(
      new NextRequest("http://x", {
        method: "PUT",
        body: JSON.stringify({ ligar_grupos_novos: true, group_chat_id: "1@g.us", enabled: true }),
      }),
      ctx,
    );
    expect(res.status).toBe(400);
    expect(definirLigarGruposNovos).not.toHaveBeenCalled();
    expect(alternarGrupo).not.toHaveBeenCalled();
  });

  it("#5365: canal sem confirmar o filtro → 502 (a chave não fica ligada)", async () => {
    autorizado();
    vi.mocked(definirLigarGruposNovos).mockRejectedValue(new GrupoError("filtro_nao_confirmado"));
    const res = await PUT(
      new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ ligar_grupos_novos: true }) }),
      ctx,
    );
    expect(res.status).toBe(502);
  });

  it("atendente não liga a chave (a rota exige gerente)", async () => {
    vi.mocked(requireRole).mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) } as never);
    const res = await PUT(
      new NextRequest("http://x", { method: "PUT", body: JSON.stringify({ ligar_grupos_novos: true }) }),
      ctx,
    );
    expect(res.status).toBe(403);
    expect(definirLigarGruposNovos).not.toHaveBeenCalled();
  });
});
