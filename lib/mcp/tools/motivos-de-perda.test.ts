import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { audit } from "@/lib/audit";
import { rotulosDaCaixaDeMotivos } from "@/lib/leads/motivos-de-perda-do-funil";
import { catalogEntry } from "@/lib/mcp/tools/catalog";

import type { McpContext } from "../types";
import { crmUpdatePipelineLostReasons as ferramenta } from "./motivos-de-perda";

const ORG = "22222222-2222-4222-8222-222222222222";
const FUNIL = "33333333-3333-4333-8333-333333333333";
const LIDO_EM = "2026-12-30T12:00:00.123456+00:00";

/** Um funil só, que responde como o PostgREST: `null` quando algum filtro não casa. */
function banco(settings: unknown, opcoes: { mudouNoMeio?: boolean; erroNaLeitura?: string } = {}) {
  const funil: Record<string, unknown> = {
    id: FUNIL,
    organization_id: ORG,
    settings,
    updated_at: LIDO_EM,
  };
  const gravacoes: Array<Record<string, unknown>> = [];
  const from = () => {
    let patch: Record<string, unknown> | null = null;
    const filtros: Array<[string, unknown]> = [];
    const chain = {
      select: () => chain,
      update: (p: Record<string, unknown>) => ((patch = p), chain),
      eq: (c: string, v: unknown) => (filtros.push([c, v]), chain),
      maybeSingle: async () => {
        if (!patch && opcoes.erroNaLeitura)
          return { data: null, error: { message: opcoes.erroNaLeitura } };
        const casa = filtros.every(([c, v]) => funil[c] === v);
        if (!patch) {
          const data = casa ? { settings: funil.settings, updated_at: funil.updated_at } : null;
          if (opcoes.mudouNoMeio) funil.updated_at = "2026-12-30T12:00:01+00:00";
          return { data, error: null };
        }
        if (!casa) return { data: null, error: null };
        gravacoes.push(patch);
        return { data: { id: FUNIL }, error: null };
      },
    };
    return chain;
  };
  const ctx = (organizationId = ORG) =>
    ({
      organizationId,
      role: "admin",
      actor: { type: "user", id: "user-1", role: "admin" },
      apiTokenId: "tok-1",
      requestId: "req-1",
      supabase: { from },
    }) as unknown as McpContext;
  return { ctx, gravacoes };
}

const entrada = z.object(ferramenta.inputSchema);
const chamar = (args: Record<string, unknown>, ctx: McpContext) =>
  ferramenta.handler(entrada.parse({ pipeline_id: FUNIL, ...args }), ctx);

describe("crm_update_pipeline_lost_reasons", () => {
  beforeEach(() => vi.mocked(audit).mockClear());

  it("acrescenta e remove sem tocar nos outros motivos nem no resto da configuração", async () => {
    const { ctx, gravacoes } = banco({
      fields: [{ key: "plano" }],
      lost_reasons: ["Preço", { label: "Fraude", categoria: "Risco" }, " Sem timing "],
    });
    const r = await chamar(
      { adicionar: [{ label: "Sem orçamento" }], remover: ["Preço", "Nunca existiu"] },
      ctx(),
    );

    expect(gravacoes).toEqual([
      {
        settings: {
          fields: [{ key: "plano" }],
          // O rótulo com espaço fica como está: o banco compara por igualdade exata.
          lost_reasons: [{ label: "Fraude", categoria: "Risco" }, " Sem timing ", "Sem orçamento"],
        },
      },
    ]);
    expect(r).toEqual({
      pipeline_id: FUNIL,
      motivos_de_perda: [
        { label: "Fraude", categoria: "Risco" },
        { label: " Sem timing " },
        { label: "Sem orçamento" },
      ],
      nao_encontrados: ["Nunca existiu"],
    });
  });

  it("motivo que já existe troca de categoria, e sem categoria nova fica como estava", async () => {
    const { ctx, gravacoes } = banco({
      lost_reasons: ["Preço", { label: "Fraude", categoria: "Risco" }],
    });
    await chamar({ adicionar: [{ label: "Preço", categoria: "Nós" }, { label: "Fraude" }] }, ctx());
    expect(gravacoes[0]).toEqual({
      settings: {
        lost_reasons: [
          { label: "Preço", categoria: "Nós" },
          { label: "Fraude", categoria: "Risco" },
        ],
      },
    });
  });

  it("repetir o pedido não grava nem audita de novo", async () => {
    const { ctx, gravacoes } = banco({ lost_reasons: ["Preço"] });
    await chamar({ adicionar: [{ label: "Preço" }], remover: ["Outro"] }, ctx());
    expect(gravacoes).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("audita a contagem, sem o texto dos motivos", async () => {
    const { ctx } = banco({});
    await chamar({ adicionar: [{ label: "Fora do perfil" }] }, ctx());
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "pipeline.config_updated",
        organizationId: ORG,
        resourceId: FUNIL,
        actorApiTokenId: "tok-1",
        metadata: { via: "mcp", lost_reasons_count: 1 },
      }),
    );
    expect(JSON.stringify(vi.mocked(audit).mock.calls)).not.toContain("Fora do perfil");
  });

  it("funil de outra organização é 404 e nada é gravado", async () => {
    const { ctx, gravacoes } = banco({ lost_reasons: [] });
    await expect(chamar({ adicionar: [{ label: "x" }] }, ctx("outra-org"))).rejects.toMatchObject({
      status: 404,
    });
    expect(gravacoes).toEqual([]);
  });

  it("funil alterado entre a leitura e a gravação é 409, sem gravar por cima", async () => {
    const { ctx, gravacoes } = banco({ lost_reasons: [] }, { mudouNoMeio: true });
    await expect(chamar({ adicionar: [{ label: "x" }] }, ctx())).rejects.toMatchObject({
      status: 409,
    });
    expect(gravacoes).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("falha do banco é 500 sem o texto do banco", async () => {
    const { ctx } = banco({}, { erroNaLeitura: "relation secreta" });
    const erro = await chamar({ adicionar: [{ label: "x" }] }, ctx()).catch((e: Error) => e);
    expect(erro).toMatchObject({ status: 500 });
    expect((erro as Error).message).not.toContain("relation secreta");
  });

  it("recusa pedido vazio, motivo nas duas listas e mais de 50 motivos", async () => {
    const cheio = banco({ lost_reasons: Array.from({ length: 50 }, (_, i) => `m${i}`) });
    for (const args of [
      {},
      { adicionar: [{ label: "a" }], remover: ["a"] },
      { adicionar: [{ label: "novo" }] },
    ]) {
      await expect(chamar(args, cheio.ctx())).rejects.toMatchObject({ status: 422 });
    }
    expect(cheio.gravacoes).toEqual([]);
  });

  it("recusa vírgula no motivo, que a tela de Funis partiria em dois", () => {
    expect(rotulosDaCaixaDeMotivos("Caro, sem verba")).toHaveLength(2);
    const com = (label: string) =>
      entrada.safeParse({ pipeline_id: FUNIL, adicionar: [{ label }] }).success;
    expect(com("Caro, sem verba")).toBe(false);
    expect(com("Caro e sem verba")).toBe(true);
  });

  it("é de administrador e o turno do assistente não a monta", () => {
    expect(ferramenta).toMatchObject({
      category: "write",
      requiresRole: "admin",
      requiresScope: "mcp:write",
    });
    expect(catalogEntry(ferramenta.name)).toMatchObject({ category: "write", apenasHumano: true });
  });
});
