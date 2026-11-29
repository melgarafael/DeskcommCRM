import { describe, expect, it, vi } from "vitest";

import {
  motivoCreateSchema,
  motivoPatchSchema,
  registrarMotivoDoEncerramento,
  resolverMotivoDoEncerramento,
} from "./motivos-de-encerramento";

const ORG = "11111111-1111-4111-8111-111111111111";
const ATIVO = "22222222-2222-4222-8222-222222222222";
const OUTRO = "33333333-3333-4333-8333-333333333333";

/** Cliente falso: devolve os motivos ATIVOS da organização pedida. */
function clienteCom(ativos: string[]) {
  const filtros: Record<string, unknown> = {};
  const consulta = {
    select: () => consulta,
    eq: (col: string, v: unknown) => {
      filtros[col] = v;
      return filtros.is_active !== undefined
        ? Promise.resolve({ data: ativos.map((id) => ({ id })), error: null })
        : consulta;
    },
  };
  return { from: vi.fn(() => consulta) as never, filtros };
}

describe("resolverMotivoDoEncerramento", () => {
  it("sem motivo ativo cadastrado: encerrar como sempre, mesmo pela tela", async () => {
    const c = clienteCom([]);
    await expect(
      resolverMotivoDoEncerramento(c, {
        organizationId: ORG,
        reasonId: undefined,
        cobrarObrigatorio: true,
        requestId: "r",
      }),
    ).resolves.toBeNull();
  });

  it("com motivo ativo, a pessoa na tela é obrigada a escolher", async () => {
    const c = clienteCom([ATIVO]);
    await expect(
      resolverMotivoDoEncerramento(c, {
        organizationId: ORG,
        reasonId: null,
        cobrarObrigatorio: true,
        requestId: "r",
      }),
    ).rejects.toMatchObject({ status: 422, code: "close_reason_required" });
  });

  it("token e automação não são cobrados (não há diálogo para escolher)", async () => {
    const c = clienteCom([ATIVO]);
    await expect(
      resolverMotivoDoEncerramento(c, {
        organizationId: ORG,
        reasonId: undefined,
        cobrarObrigatorio: false,
        requestId: "r",
      }),
    ).resolves.toBeNull();
  });

  it("aceita motivo ativo da própria organização, filtrando pela organização", async () => {
    const c = clienteCom([ATIVO]);
    await expect(
      resolverMotivoDoEncerramento(c, {
        organizationId: ORG,
        reasonId: ATIVO,
        cobrarObrigatorio: true,
        requestId: "r",
      }),
    ).resolves.toBe(ATIVO);
    expect(c.filtros.organization_id).toBe(ORG);
  });

  it("recusa id que não é motivo ativo da organização (outra org, desativado)", async () => {
    const c = clienteCom([ATIVO]);
    await expect(
      resolverMotivoDoEncerramento(c, {
        organizationId: ORG,
        reasonId: OUTRO,
        cobrarObrigatorio: false,
        requestId: "r",
      }),
    ).rejects.toMatchObject({ status: 422, code: "close_reason_invalid" });
  });
});

describe("registrarMotivoDoEncerramento", () => {
  it("grava por episódio e é idempotente pela chave (organização, conversa, revisão)", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    await registrarMotivoDoEncerramento(
      { from: () => ({ upsert }) } as never,
      {
        organizationId: ORG,
        conversationId: "c",
        serviceRevision: 3,
        reasonId: ATIVO,
        closedByUserId: "u",
      },
    );
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ service_revision: 3, reason_id: ATIVO, organization_id: ORG }),
      { onConflict: "organization_id,conversation_id,service_revision", ignoreDuplicates: true },
    );
  });

  it("falha ao gravar não lança: a conversa já fechou", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: { message: "x" } });
    await expect(
      registrarMotivoDoEncerramento({ from: () => ({ upsert }) } as never, {
        organizationId: ORG,
        conversationId: "c",
        serviceRevision: 1,
        reasonId: ATIVO,
        closedByUserId: null,
      }),
    ).resolves.toBeUndefined();
  });
});

describe("schemas do catálogo", () => {
  it("nome entre 1 e 60 caracteres", () => {
    expect(motivoCreateSchema.safeParse({ name: "Venda concluída" }).success).toBe(true);
    expect(motivoCreateSchema.safeParse({ name: "  " }).success).toBe(false);
    expect(motivoCreateSchema.safeParse({ name: "x".repeat(61) }).success).toBe(false);
  });

  it("patch exige ao menos um campo", () => {
    expect(motivoPatchSchema.safeParse({}).success).toBe(false);
    expect(motivoPatchSchema.safeParse({ is_active: false }).success).toBe(true);
  });
});
