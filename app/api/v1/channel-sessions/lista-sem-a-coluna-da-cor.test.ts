/**
 * A LISTA DE NÚMEROS NUM BANCO SEM A COLUNA DA COR (#5469).
 *
 * ─── O defeito que este arquivo impede ─────────────────────────────────────
 *
 * `label_color` chegou com a migration 9665. Neste projeto o código vai por
 * deploy e a migration é passo separado — já aconteceu de a versão nova subir
 * antes dela. Nesse estado, um `select` que cita a coluna volta 42703, e a
 * rota, se tratasse como erro comum, devolveria 500: TODAS as telas que leem
 * números (Inbox, seletor, Conexões, barra lateral) diriam "nenhum número
 * conectado" numa organização com WhatsApp no ar — e o operador parearia de
 * novo um número que já existe.
 *
 * ─── O que se mede ─────────────────────────────────────────────────────────
 *
 * A rota tem de repetir a consulta SEM a coluna e entregar a lista de antes
 * (sem cor, e o rótulo cai na derivada do id), sinalizando `schema_outdated`.
 * No banco COM a coluna, a escolha vem junto e não há aviso.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({ id: "11111111-1111-4111-8111-111111111111" })),
  mfaEmDivida: vi.fn(async () => false),
}));
vi.mock("@/lib/auth/require-role", () => ({
  orgAtivaDaApi: vi.fn(async () => ({
    ok: true,
    org: { orgId: "22222222-2222-4222-8222-222222222222" },
  })),
  requireRole: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import { createClient } from "@/lib/supabase/server";
import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";

import { GET } from "./route";

const CANAL = "44444444-4444-4444-8444-444444444444";

/** Builder em que o `select` decide o resultado, como o Postgres faria. */
function banco(opcoes: { temColunaDaCor: boolean; erroDeArquivado?: boolean }) {
  const colunasConsultadas: string[] = [];
  const builder: Record<string, unknown> = {
    select: (colunas: string) => {
      colunasConsultadas.push(colunas);
      return builder;
    },
    eq: () => builder,
    in: () => builder,
    is: () => builder,
    order: async () => {
      const colunas = colunasConsultadas.at(-1) ?? "";
      if (opcoes.erroDeArquivado)
        return {
          data: null,
          error: {
            code: "42703",
            message: "column channel_sessions_1.archived_at does not exist",
          },
        };
      if (!opcoes.temColunaDaCor && colunas.includes("label_color"))
        return {
          data: null,
          error: {
            code: "42703",
            message: "column channel_sessions_1.label_color does not exist",
          },
        };
      return {
        data: [
          {
            id: CANAL,
            // A doutrina de restrição de canal proíbe NOMEAR um provider fora
            // de `lib/channels/`; o dublê pede a lista canônica.
            provider: PROVIDERS_DE_MENSAGEM[0],
            display_name: "Comercial",
            phone_number: null,
            status: "WORKING",
            metadata: {},
            created_at: "2026-12-05T12:00:00.000Z",
            ...(opcoes.temColunaDaCor ? { label_color: "#cf3716" } : {}),
          },
        ],
        error: null,
      };
    },
  };
  vi.mocked(createClient).mockResolvedValue({ from: () => builder } as never);
  return colunasConsultadas;
}

function pedido() {
  return new NextRequest("http://localhost/api/v1/channel-sessions");
}

beforeEach(() => vi.clearAllMocks());

describe("GET /api/v1/channel-sessions e a coluna da cor (#5469)", () => {
  it("banco sem `label_color` ainda lista os números, sem a cor e com aviso de schema", async () => {
    const colunas = banco({ temColunaDaCor: false });

    const response = await GET(pedido());
    const corpo = (await response.json()) as {
      data: Array<Record<string, unknown>>;
      meta?: { schema_outdated?: boolean };
    };

    expect(response.status).toBe(200);
    expect(corpo.data).toHaveLength(1);
    expect(corpo.data[0]).toMatchObject({ id: CANAL, display_name: "Comercial" });
    // A lista é a de antes: o rótulo cai na cor derivada do id.
    expect(corpo.data[0]).not.toHaveProperty("label_color");
    expect(corpo.meta?.schema_outdated).toBe(true);
    // A primeira tentativa citou a coluna; a segunda, não.
    expect(colunas.some((c) => c.includes("label_color"))).toBe(true);
    expect(colunas.at(-1)).not.toContain("label_color");
  });

  it("banco com a coluna entrega a cor escolhida e não avisa schema", async () => {
    banco({ temColunaDaCor: true });

    const response = await GET(pedido());
    const corpo = (await response.json()) as {
      data: Array<Record<string, unknown>>;
      meta?: { schema_outdated?: boolean };
    };

    expect(response.status).toBe(200);
    expect(corpo.data[0]).toMatchObject({ id: CANAL, label_color: "#cf3716" });
    expect(corpo.meta?.schema_outdated).toBeUndefined();
  });
});
