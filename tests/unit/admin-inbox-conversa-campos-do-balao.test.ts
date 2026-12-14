/**
 * #6171 — o Inbox do admin entrega ao balão o que as regras do fio leem.
 *
 * `AdminThread` aplica `semBaloesVazios()` e o `MessageBubble` decide o aviso de
 * mídia com `estadoDaMidiaAusente()`. Se a rota não seleciona `metadata`,
 * `media_storage_path`, `reply_to_message_id` e `revoked_at`, as regras trabalham
 * com o campo faltando: a imagem guardada no Storage dizia "o arquivo não está no
 * CRM" e a linha vazia que cita outra sumia (prova de tela no head 789e355f04).
 *
 * O dublê devolve SÓ as colunas que a rota pediu — a mesma coisa que o PostgREST
 * faz —, e o resultado passa pelas duas regras de verdade.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/v1/admin/inbox/conversations/[id]/route";
import { semBaloesVazios } from "@/lib/inbox/baloes-vazios";
import { estadoDaMidiaAusente } from "@/lib/inbox/midia-ausente";
import type { Message } from "@/lib/types/messaging";

const TENANT = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";

const base = {
  conversation_id: CONVERSA,
  organization_id: TENANT,
  status: "sent",
  body: null,
  media_url: null,
  media_storage_path: null,
  media_mime: null,
  metadata: null,
  reply_to_message_id: null,
  revoked_at: null,
  sent_via: "crm",
  sent_at: "2026-01-01T12:00:00Z",
  created_at: "2026-01-01T12:00:00Z",
};

/** A linha completa no banco; a rota só recebe o que selecionar. */
const LINHAS: Record<string, unknown>[] = [
  {
    ...base,
    id: "a0000000-0000-4000-8000-000000000001",
    direction: "outbound",
    type: "image",
    media_mime: "image/jpeg",
    media_storage_path: `${TENANT}/${CONVERSA}/a1.jpg`,
  },
  {
    ...base,
    id: "a0000000-0000-4000-8000-000000000002",
    direction: "inbound",
    type: "image",
    metadata: { media_status: "pendente" },
  },
  {
    ...base,
    id: "a0000000-0000-4000-8000-000000000003",
    direction: "inbound",
    type: "text",
    body: "",
    reply_to_message_id: "a0000000-0000-4000-8000-000000000001",
  },
];

const state = vi.hoisted(() => ({ audit: vi.fn(async () => {}) }));

vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdmin: async () => ({ user: { id: "11111111-1111-4111-8111-111111111111" } }),
}));
vi.mock("@/lib/audit", () => ({ audit: state.audit }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      let colunas: string[] = [];
      const chain = {
        select: (cols: string) => {
          colunas = cols.split(/[\s,]+/).filter(Boolean);
          return chain;
        },
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === "conversations") {
            return { data: { id: CONVERSA, organization_id: TENANT, contact_id: null }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve: (v: unknown) => unknown) => {
          expect(table).toBe("messages");
          const projetadas = LINHAS.map((linha) =>
            Object.fromEntries(colunas.filter((c) => c in linha).map((c) => [c, linha[c]])),
          );
          return Promise.resolve(resolve({ data: projetadas, error: null }));
        },
      };
      return chain;
    },
  }),
}));

async function mensagensDaRota(): Promise<Message[]> {
  const res = await GET(new NextRequest(`http://localhost/api/v1/admin/inbox/conversations/${CONVERSA}`), {
    params: Promise.resolve({ id: CONVERSA }),
  });
  expect(res.status).toBe(200);
  return (await res.json()).data.messages as Message[];
}

async function mensagemDaRota(id: string): Promise<Message> {
  const m = (await mensagensDaRota()).find((x) => x.id === id);
  if (!m) throw new Error(`a rota não devolveu ${id}`);
  return m;
}

beforeEach(() => state.audit.mockClear());

describe("Inbox do admin — as colunas que o balão e o fio leem", () => {
  it("imagem de saída guardada no Storage não ganha o aviso de arquivo ausente", async () => {
    const imagem = await mensagemDaRota("a0000000-0000-4000-8000-000000000001");
    expect(imagem.media_storage_path).toBe(`${TENANT}/${CONVERSA}/a1.jpg`);
    expect(estadoDaMidiaAusente(imagem)).toBeNull();
  });

  it("imagem ainda pendente diz que está vindo, não que sumiu", async () => {
    const pendente = await mensagemDaRota("a0000000-0000-4000-8000-000000000002");
    expect(estadoDaMidiaAusente(pendente)).toBe("trazendo");
  });

  it("linha vazia que cita outra continua no fio", async () => {
    const fio = semBaloesVazios(await mensagensDaRota());
    expect(fio.map((m) => m.id)).toContain("a0000000-0000-4000-8000-000000000003");
  });

  it("segue auditando a leitura como platform admin", async () => {
    await mensagensDaRota();
    expect(state.audit).toHaveBeenCalledWith(
      expect.objectContaining({ actingAsPlatformAdmin: true, bypassedRls: true, organizationId: TENANT }),
    );
  });
});
