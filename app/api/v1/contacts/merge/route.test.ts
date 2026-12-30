/**
 * POST /api/v1/contacts/merge: juntar a ficha de um grupo com a de uma pessoa é
 * recusado, e quem opera lê o motivo no aviso da tela (#7271).
 *
 * Quem recusa é `fn_mesclar_contatos` (tests/invariants/fusao-recusa-grupo-com-pessoa.test.ts).
 * Aqui se prova o caminho do rótulo do banco até o texto do aviso.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, audit, avisos } = vi.hoisted(() => ({
  rpc: vi.fn(),
  audit: vi.fn(),
  avisos: { error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: avisos }));
vi.mock("@/lib/audit", () => ({ audit }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/api/auth-dual", () => ({
  tetoDeEscritaDoToken: async () => null,
  resolveAuthDual: async () => ({
    ok: true,
    via: "session",
    organizationId: "22222222-2222-4222-8222-222222222222",
    actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
    supabase: { rpc },
  }),
}));

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { ApiError } from "@/lib/api/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { POST } from "./route";

const MOTIVO =
  "Não dá para juntar a ficha de um grupo do WhatsApp com a de uma pessoa: as conversas dos dois ficariam misturadas, e juntar não tem desfazer.";

const juntar = () =>
  POST(
    new NextRequest("http://localhost/api/v1/contacts/merge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        primary_contact_id: "33333333-3333-4333-8333-333333333333",
        secondary_contact_ids: ["44444444-4444-4444-8444-444444444444"],
      }),
    }),
  );

beforeEach(() => vi.clearAllMocks());

describe("juntar grupo com pessoa", () => {
  it("responde 422 com o motivo, que chega ao aviso da tela, e não registra junção", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "grupo_com_pessoa" } });

    const res = await juntar();
    const { error } = (await res.json()) as { error: { code: string; message: string } };

    expect(res.status).toBe(422);
    expect(error).toMatchObject({ code: "validation_failed", message: MOTIVO });
    expect(audit).not.toHaveBeenCalled();

    showApiError(new ApiError(res.status, error.code, undefined, "req", error.message));
    const textos = Object.values(avisos).flatMap((f) => f.mock.calls.map((c) => c[0]));
    expect(textos).toEqual([MOTIVO]);
  });

  it.each(["es", "en", "fr", "uk"] as const)("o motivo tem tradução em %s", (idioma) => {
    expect(traduzir(MOTIVO, idioma)).not.toBe(MOTIVO);
  });

  it("controle: a junção aceita pelo banco responde 200 e é registrada", async () => {
    rpc.mockResolvedValue({
      data: { contato_id: "x", contatos_mesclados: [], repontado: {}, nao_repontado: {}, atividades_emitidas: 0 },
      error: null,
    });

    expect((await juntar()).status).toBe(200);
    expect(audit).toHaveBeenCalledTimes(1);
  });
});
