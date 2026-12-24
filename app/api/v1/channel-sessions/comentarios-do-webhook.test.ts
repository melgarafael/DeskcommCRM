/**
 * A LISTA DE CANAIS ENTREGA A MARCA DE WEBHOOK SOCIAL DESATUALIZADO (#6317).
 *
 * O editor de regras usa `useChannelSessions`, e a rota remove o `metadata`
 * interno por segurança. Em vez de expor a metadata crua, a rota entrega só o
 * derivado: para canal social, se a assinatura já foi criada com a lista atual
 * de eventos (`metadata.social_webhook_events`). Sem a marca, o editor não tem
 * como avisar que o gatilho de comentário depende de clicar em "Ressincronizar
 * webhook" em Conexões › Redes sociais.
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
import { CHANNEL_PROVIDER_SOCIAL } from "@/lib/channels/capabilities";
import { EVENTOS_DO_WEBHOOK_SOCIAL } from "@/lib/channels/social/store";

import { GET } from "./route";

const CANAL = "44444444-4444-4444-8444-444444444444";

function banco(metadata: Record<string, unknown> | null) {
  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: () => builder,
    in: () => builder,
    is: () => builder,
    order: async () => ({
      data: [
        {
          id: CANAL,
          provider: CHANNEL_PROVIDER_SOCIAL,
          display_name: "Instagram · marca",
          phone_number: null,
          status: "WORKING",
          metadata,
          created_at: "2026-12-05T12:00:00.000Z",
        },
      ],
      error: null,
    }),
  };
  vi.mocked(createClient).mockResolvedValue({ from: () => builder } as never);
}

beforeEach(() => vi.clearAllMocks());

describe("GET /api/v1/channel-sessions entrega a marca do webhook social", () => {
  it("conexão social sem a lista atual de eventos vem marcada", async () => {
    banco({ social_webhook_id: "wh-antigo" });
    const response = await GET(new NextRequest("http://localhost/api/v1/channel-sessions"));
    const corpo = (await response.json()) as {
      data: Array<{ webhook_social_desatualizado?: boolean }>;
    };
    expect(corpo.data[0]?.webhook_social_desatualizado).toBe(true);
  });

  it("conexão social com a lista atual não vem marcada", async () => {
    banco({ social_webhook_events: [...EVENTOS_DO_WEBHOOK_SOCIAL] });
    const response = await GET(new NextRequest("http://localhost/api/v1/channel-sessions"));
    const corpo = (await response.json()) as {
      data: Array<{ webhook_social_desatualizado?: boolean }>;
    };
    expect(corpo.data[0]?.webhook_social_desatualizado).toBe(false);
  });

  it("canal de comentário do YouTube não vem marcado: ele não assina webhook", async () => {
    banco({ canal_de_comentarios: true, social_platform: "youtube" });
    const response = await GET(new NextRequest("http://localhost/api/v1/channel-sessions"));
    const corpo = (await response.json()) as {
      data: Array<{ webhook_social_desatualizado?: boolean }>;
    };
    expect(corpo.data[0]?.webhook_social_desatualizado).toBeUndefined();
  });
});
