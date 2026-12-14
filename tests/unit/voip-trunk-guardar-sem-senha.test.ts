import { beforeEach, describe, expect, it, vi } from "vitest";

const auditMock = vi.fn().mockResolvedValue(undefined);
const encryptKeyMock = vi.fn((plaintext: string) => ({
  ciphertext: Buffer.from(`enc:${plaintext}`),
  iv: Buffer.from("123456789012"),
  tag: Buffer.from("1234567890123456"),
  last4: plaintext.slice(-4),
}));

vi.mock("@/lib/audit", () => ({
  audit: (...args: unknown[]) => auditMock(...args),
}));

vi.mock("@/lib/crypto/aes_gcm", () => ({
  encryptKey: (plaintext: string) => encryptKeyMock(plaintext),
  bufToBytea: (buf: Buffer) => `\\x${buf.toString("hex")}`,
}));

import { guardarTrunk, nomeDoEndpoint } from "@/lib/voip/guardar-trunk";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const COLUNAS_DE_SENHA_NOT_NULL = [
  "password_encrypted",
  "password_iv",
  "password_tag",
  "password_last4",
] as const;

interface FakeAdminOpts {
  existente: boolean;
}

function makeFakeAdmin({ existente }: FakeAdminOpts) {
  const calls = {
    upsert: [] as Array<{ payload: Record<string, unknown>; options: unknown }>,
    update: [] as Array<{ payload: Record<string, unknown>; eqCol: string; eqVal: unknown }>,
  };

  const admin = {
    from: (table: string) => {
      if (table !== "voip_trunk_settings") {
        throw new Error(`Tabela inesperada no teste: ${table}`);
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: existente ? { organization_id: ORG_ID } : null,
              error: null,
            }),
          }),
        }),
        upsert: async (payload: Record<string, unknown>, options: unknown) => {
          calls.upsert.push({ payload, options });
          // Simula a regra real do PostgreSQL: INSERT ... ON CONFLICT valida NOT NULL
          // na linha proposta antes de avaliar o conflito (migration 0349).
          const faltando = COLUNAS_DE_SENHA_NOT_NULL.find((col) => payload[col] == null);
          if (faltando) {
            return {
              error: {
                code: "23502",
                message: `null value in column "${faltando}" of relation "voip_trunk_settings" violates not-null constraint`,
              },
            };
          }
          return { error: null };
        },
        update: (payload: Record<string, unknown>) => ({
          eq: async (eqCol: string, eqVal: unknown) => {
            calls.update.push({ payload, eqCol, eqVal });
            return { error: null };
          },
        }),
      };
    },
  };

  return {
    admin: admin as unknown as Parameters<typeof guardarTrunk>[0]["admin"],
    calls,
  };
}

describe("guardarTrunk (#5992)", () => {
  beforeEach(() => {
    auditMock.mockClear();
    encryptKeyMock.mockClear();
  });

  it("atualiza trunk existente sem senha usando update (preservando a senha atual sem violar NOT NULL)", async () => {
    const { admin, calls } = makeFakeAdmin({ existente: true });

    const res = await guardarTrunk({
      admin,
      orgId: ORG_ID,
      userId: USER_ID,
      host: "sip.provedor.example",
      port: 5060,
      username: "trunk_user",
      password: undefined,
      fromDomain: "provedor.example",
      isActive: false,
    });

    expect(res).toEqual({ ok: true });
    expect(calls.upsert).toHaveLength(0);
    expect(calls.update).toHaveLength(1);
    expect(calls.update[0]).toEqual({
      eqCol: "organization_id",
      eqVal: ORG_ID,
      payload: {
        host: "sip.provedor.example",
        port: 5060,
        username: "trunk_user",
        from_domain: "provedor.example",
        endpoint_name: nomeDoEndpoint(ORG_ID),
        is_active: false,
        updated_by: USER_ID,
      },
    });
    for (const col of COLUNAS_DE_SENHA_NOT_NULL) {
      expect(calls.update[0]?.payload).not.toHaveProperty(col);
    }
    expect(encryptKeyMock).not.toHaveBeenCalled();
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "voip_trunk.updated",
        metadata: expect.objectContaining({ senha_alterada: false }),
      }),
    );
  });

  it("trata senha em branco na atualização da mesma forma que senha omitida", async () => {
    const { admin, calls } = makeFakeAdmin({ existente: true });

    const res = await guardarTrunk({
      admin,
      orgId: ORG_ID,
      userId: USER_ID,
      host: "sip.provedor.example",
      port: 5061,
      username: "trunk_user",
      password: "   ",
      fromDomain: null,
      isActive: true,
    });

    expect(res).toEqual({ ok: true });
    expect(calls.upsert).toHaveLength(0);
    expect(calls.update).toHaveLength(1);
    expect(encryptKeyMock).not.toHaveBeenCalled();
  });

  it("atualiza trunk existente com nova senha cifrando e gravando as quatro colunas", async () => {
    const { admin, calls } = makeFakeAdmin({ existente: true });

    const res = await guardarTrunk({
      admin,
      orgId: ORG_ID,
      userId: USER_ID,
      host: "sip.provedor.example",
      port: 5060,
      username: "trunk_user",
      password: "nova-senha-segura",
      fromDomain: null,
      isActive: true,
    });

    expect(res).toEqual({ ok: true });
    expect(calls.upsert).toHaveLength(0);
    expect(calls.update).toHaveLength(1);
    expect(calls.update[0]?.payload.password_last4).toBe("gura");
    for (const col of COLUNAS_DE_SENHA_NOT_NULL) {
      expect(calls.update[0]?.payload[col]).toBeTruthy();
    }
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "voip_trunk.updated",
        metadata: expect.objectContaining({ senha_alterada: true }),
      }),
    );
  });

  it("cria trunk novo com senha via upsert e recusa criação sem senha", async () => {
    const { admin: adminSemSenha, calls: callsSemSenha } = makeFakeAdmin({ existente: false });
    const recusa = await guardarTrunk({
      admin: adminSemSenha,
      orgId: ORG_ID,
      userId: USER_ID,
      host: "sip.provedor.example",
      port: 5060,
      username: "trunk_user",
      password: "",
      fromDomain: null,
      isActive: true,
    });
    expect(recusa).toEqual({ ok: false, motivo: "senha_obrigatoria_na_criacao" });
    expect(callsSemSenha.upsert).toHaveLength(0);
    expect(callsSemSenha.update).toHaveLength(0);

    const { admin: adminNovo, calls: callsNovo } = makeFakeAdmin({ existente: false });
    const criado = await guardarTrunk({
      admin: adminNovo,
      orgId: ORG_ID,
      userId: USER_ID,
      host: "sip.provedor.example",
      port: 5060,
      username: "trunk_user",
      password: "senha-inicial",
      fromDomain: null,
      isActive: true,
    });
    expect(criado).toEqual({ ok: true });
    expect(callsNovo.update).toHaveLength(0);
    expect(callsNovo.upsert).toHaveLength(1);
    expect(callsNovo.upsert[0]?.payload.organization_id).toBe(ORG_ID);
    expect(callsNovo.upsert[0]?.payload.password_last4).toBe("cial");
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "voip_trunk.created",
        metadata: expect.objectContaining({ senha_alterada: true }),
      }),
    );
  });
});
