import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/require-role", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.requireRole);
vi.mock("@/lib/hotelaria/modulo", async (original) => ({
  ...(await original<object>()),
  ...(await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.modulo,
}));
vi.mock("@/lib/audit", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.audit);
vi.mock("@/lib/impersonate/support", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.suporte);
vi.mock("@/lib/supabase/admin", async () => (await import("@/tests/helpers/porta-da-hotelaria")).dublesDaPorta.admin);
vi.mock("@/lib/webhooks/secrets", async (original) => {
  const { dublesDaPorta } = await import("@/tests/helpers/porta-da-hotelaria");
  return { ...(await original<object>()), encryptWebhookSecret: dublesDaPorta.cifrar, decryptWebhookSecret: dublesDaPorta.decifrar };
});

import { autenticarEntrega, HEADER_SEGREDO_DA_HOTELARIA } from "@/lib/hotelaria/autenticacao";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { corpoDe, hotelGravado, ORG_A, ORG_B, params, pedido, porta } from "@/tests/helpers/porta-da-hotelaria";

import { POST } from "./route";

const HOTEL = "22222222-2222-4222-8222-222222222222";
const DE_OUTRA = "55555555-5555-4555-8555-555555555555";

function girar(id: string) {
  return POST(pedido(`/api/v1/hotelaria/propriedades/${id}/segredo`, "POST") as never, params(id));
}

/** O que a entrada do webhook faz com o que está gravado: decifra e compara. */
async function autentica(segredoEnviado: string): Promise<boolean> {
  const cifrado = String(porta.banco.linhas("hotelaria_propriedades").find((l) => l.id === HOTEL)!.segredo_cifrado);
  const gravado = await decryptWebhookSecret(porta.banco.cliente as never, cifrado);
  return autenticarEntrega("{}", new Headers({ [HEADER_SEGREDO_DA_HOTELARIA]: segredoEnviado }), gravado ?? "");
}

describe("POST /api/v1/hotelaria/propriedades/[id]/segredo", () => {
  beforeEach(() => {
    porta.reiniciar();
    porta.banco.semear("hotelaria_propriedades", [hotelGravado(HOTEL, ORG_A), hotelGravado(DE_OUTRA, ORG_B)]);
  });

  it("o segredo antigo deixa de autenticar no webhook; o novo autentica; audita", async () => {
    expect(await autentica("segredo-antigo")).toBe(true);
    const res = await girar(HOTEL);
    expect(res.status).toBe(200);
    const novo = (await corpoDe(res)).data!.segredo as string;
    expect(novo).toMatch(/^[0-9a-f]{64}$/);
    expect(await autentica("segredo-antigo")).toBe(false);
    expect(await autentica(novo)).toBe(true);
    expect(porta.acoesAuditadas()).toEqual(["hotelaria.secret_rotated"]);
    expect(JSON.stringify(porta.auditou.mock.calls)).not.toContain(novo);
  });

  it("hotel de outra organização → 404 e o segredo de lá não muda", async () => {
    expect((await girar(DE_OUTRA)).status).toBe(404);
    expect(porta.banco.linhas("hotelaria_propriedades").find((l) => l.id === DE_OUTRA)!.segredo_cifrado).toBe("cifrado:segredo-antigo");
  });

  it("cifra indisponível → 422 e o segredo antigo continua valendo", async () => {
    porta.cifraAtiva = false;
    expect((await girar(HOTEL)).status).toBe(422);
    expect(await autentica("segredo-antigo")).toBe(true);
  });

  it("agent → 403; hotelaria desligada → 404", async () => {
    porta.papel = "agent";
    expect((await girar(HOTEL)).status).toBe(403);
    porta.papel = "manager";
    porta.ligada.set(ORG_A, false);
    expect((await girar(HOTEL)).status).toBe(404);
    expect(porta.banco.escritas()).toHaveLength(0);
  });
});
