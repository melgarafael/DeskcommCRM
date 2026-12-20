/**
 * A AÇÃO `criar` DO VOCABULÁRIO DE ETIQUETAS (issue #5012, fatia 1).
 *
 * ─── O que esta fatia resolve ────────────────────────────────────────────────
 *
 * Até aqui a etiqueta só nascia no primeiro uso: quando alguém a aplicava numa
 * conversa, num contato ou num negócio, ou quando um agente rodava `add_tag`.
 * Quem queria preparar "Atacado", em verde, antes de a equipe começar não tinha
 * por onde. `ACOES_DE_VOCABULARIO` (`lib/schemas/tags.ts:28`) listava só
 * renomear/juntar/excluir/definir_cor.
 *
 * ─── Por que `definir_cor` no banco, e não migration nova ───────────────────
 *
 * `fn_vocabulario_de_tags_operar` já ACRESCENTA ao vocabulário curado
 * (`organizations.settings.tags`) o nome que ainda não está lá, com a cor
 * pedida, quando a ação é `definir_cor`. Não há tabela nem coluna nova: a rota
 * continua a mesma, com o mesmo portão (`manager` + MFA), a mesma auditoria e a
 * mesma validação de cor. O que a fatia acrescenta é a AÇÃO `criar` — nome +
 * cor, sem destino — com a recusa do nome que já existe (em qualquer caixa) ANTES
 * de chamar a operação, para não repintar calado uma etiqueta que o operador
 * talvez nem soubesse que existia.
 *
 * No head sem esta fatia, `acao: "criar"` cai em `acao_invalida`: este arquivo é
 * o RED que vira GREEN quando `criar` entra no vocabulário.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { vocabularioDeTagsSchema } from "@/lib/schemas/tags";
import { createClient } from "@/lib/supabase/server";
import { GET, POST } from "@/app/api/v1/tags/vocabulario/route";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ mfaEmDivida: vi.fn().mockResolvedValue(false) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn().mockResolvedValue(null) }));

/** A mensagem da primeira recusa — é ela que a rota devolve em `details`. */
const recusa = (entrada: unknown): string | null => {
  const r = vocabularioDeTagsSchema.safeParse(entrada);
  if (r.success) return null;
  return r.error.issues[0]?.message ?? "";
};

describe("vocabularioDeTagsSchema — `criar` é nome e cor, sem destino (#5012)", () => {
  it("⭐ aceita `criar` com nome e cor, e a cor sai normalizada", () => {
    expect(vocabularioDeTagsSchema.parse({ acao: "criar", tag: "Atacado", cor: "#22C55E" })).toEqual({
      acao: "criar",
      tag: "Atacado",
      cor: "#22c55e",
    });
  });

  it("`criar` sem cor, ou com `cor: null`, é cor_obrigatoria", () => {
    // Sem cor o banco não acrescenta a etiqueta ao vocabulário curado: a ação
    // diria que criou quando não criou nada.
    expect(recusa({ acao: "criar", tag: "Atacado" })).toBe("cor_obrigatoria");
    expect(recusa({ acao: "criar", tag: "Atacado", cor: null })).toBe("cor_obrigatoria");
  });

  it("`criar` com cor malformada é cor_invalida", () => {
    for (const ruim of ["verde", "#12345", "rgb(0,0,0)"]) {
      expect(recusa({ acao: "criar", tag: "Atacado", cor: ruim }), ruim).toBe("cor_invalida");
    }
  });

  it("`criar` não renomeia: destino junto é destino_invalido_para_acao", () => {
    expect(recusa({ acao: "criar", tag: "Atacado", destino: "Atacado2", cor: "#22c55e" })).toBe(
      "destino_invalido_para_acao",
    );
  });

  it("`criar` segue a régua do nome: vazio é tag_obrigatoria e acima de 60 é tag_longa_demais", () => {
    expect(recusa({ acao: "criar", tag: "   ", cor: "#22c55e" })).toBe("tag_obrigatoria");
    expect(recusa({ acao: "criar", tag: "x".repeat(61), cor: "#22c55e" })).toBe("tag_longa_demais");
  });

  it("a ação nova não abre a porta para as inexistentes", () => {
    expect(recusa({ acao: "criarzinha", tag: "Atacado", cor: "#22c55e" })).toBe("acao_invalida");
  });
});

/** O vocabulário falso: a página/rota lê e a operação grava no MESMO array. */
let vocabulario: Array<{ tag: string; cor: string | null }> = [];
const rpc = vi.fn();

const linha = (v: { tag: string; cor: string | null }) => ({
  tag: v.tag,
  uso_em_contatos: 0,
  uso_em_leads: 0,
  uso_em_conversas: 0,
  em_regras: 0,
  cor: v.cor,
  descricao: null,
  no_vocabulario: true,
});

function criar(corpo: unknown) {
  return POST(
    new NextRequest("http://localhost/api/v1/tags/vocabulario", {
      method: "POST",
      body: JSON.stringify(corpo),
      headers: { "Content-Type": "application/json" },
    }),
  );
}

beforeEach(() => {
  vocabulario = [];
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "fn_vocabulario_de_tags_pagina") {
      const busca = String(args?.p_busca ?? "").trim().toLowerCase();
      const itens = vocabulario.filter((v) => v.tag.toLowerCase().includes(busca)).map(linha);
      return { data: { total: itens.length, items: itens }, error: null };
    }
    if (fn === "fn_vocabulario_de_tags_operar") {
      // O ramo que JÁ existe no banco: `definir_cor` acrescenta o nome ausente
      // ao vocabulário curado com a cor pedida (e, num nome existente, só troca
      // a cor dele).
      if (args?.p_acao === "definir_cor") {
        const tag = String(args?.p_tag ?? "");
        const cor = args?.p_cor == null ? null : String(args.p_cor);
        const existente = vocabulario.find((v) => v.tag.toLowerCase() === tag.toLowerCase());
        if (existente) existente.cor = cor;
        else if (cor !== null) vocabulario.push({ tag, cor });
        return { data: { acao: "definir_cor", alterou: true }, error: null };
      }
      return { data: { acao: String(args?.p_acao ?? "") }, error: null };
    }
    return { data: null, error: null };
  });
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "usuario-do-teste" },
    org: { orgId: "org-do-teste", role: "manager" },
  } as never);
  vi.mocked(createClient).mockResolvedValue({ rpc } as never);
});

describe("POST /api/v1/tags/vocabulario — `criar` (#5012)", () => {
  it("⭐ `criar` grava a etiqueta com nome e cor antes de qualquer uso", async () => {
    const resposta = await criar({ acao: "criar", tag: " Atacado ", cor: "#22C55E" });
    expect(resposta.status, await resposta.clone().text()).toBe(200);

    const corpo = await resposta.json();
    expect(corpo.data.acao).toBe("criar");
    expect(rpc).toHaveBeenCalledWith("fn_vocabulario_de_tags_operar", {
      p_org: "org-do-teste",
      p_acao: "definir_cor",
      p_tag: "Atacado",
      p_destino: null,
      p_cor: "#22c55e",
    });
    // Antes de qualquer conversa, contato, negócio ou regra: só o vocabulário.
    expect(vocabulario).toEqual([{ tag: "Atacado", cor: "#22c55e" }]);
  });

  it("⭐ nome repetido (em outra caixa) é recusado com tag_ja_existe e não escreve nada", async () => {
    vocabulario = [{ tag: "atacado", cor: null }];
    const resposta = await criar({ acao: "criar", tag: "ATACADO", cor: "#22c55e" });
    expect(resposta.status).toBe(422);
    expect((await resposta.json()).error.code).toBe("tag_ja_existe");
    expect(rpc.mock.calls.map((c) => c[0])).not.toContain("fn_vocabulario_de_tags_operar");
    expect(vocabulario).toEqual([{ tag: "atacado", cor: null }]);
  });

  it("falha na conferência do nome não cria às cegas", async () => {
    rpc.mockImplementationOnce(async () => ({ data: null, error: { message: "queda" } }));
    const resposta = await criar({ acao: "criar", tag: "Atacado", cor: "#22c55e" });
    expect(resposta.status).toBe(500);
    expect(rpc.mock.calls.map((c) => c[0])).not.toContain("fn_vocabulario_de_tags_operar");
  });

  it("⭐ a listagem de sugestões (GET ?busca=) mostra a etiqueta criada, com a cor", async () => {
    const criada = await criar({ acao: "criar", tag: "Atacado", cor: "#cf3716" });
    expect(criada.status, await criada.clone().text()).toBe(200);

    const listagem = await GET(new NextRequest("http://localhost/api/v1/tags/vocabulario?busca=ata"));
    expect(listagem.status, await listagem.clone().text()).toBe(200);
    const corpo = await listagem.json();
    expect(corpo.data).toContainEqual(
      expect.objectContaining({ tag: "Atacado", cor: "#cf3716", no_vocabulario: true }),
    );
  });
});
