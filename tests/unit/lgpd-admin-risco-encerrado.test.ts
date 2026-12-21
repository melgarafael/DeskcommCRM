/**
 * O PEDIDO LGPD ENCERRADO NÃO TEM RISCO DE PRAZO NO ADMIN (#6752).
 *
 * `computeRiskLevel` classifica pelo prazo, sem olhar o status. Um pedido já
 * encerrado (`completed`, `failed` ou `refused`) com `due_at` no passado saía
 * como `expired` na API e entrava no filtro `risk_level`, que é o mesmo que o
 * link "ver vencidos" abre. Encerrado não tem prazo correndo: o valor exposto
 * é `"ok"` e o filtro por risco nunca o devolve, inclusive `risk_level=ok`.
 *
 * Controle: um pedido ABERTO vencido continua `expired` e só ele aparece em
 * `risk_level=expired`.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  createAdmin: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: mocks.requireAdmin,
  falhaDaEscritaDePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdmin }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

import { GET } from "@/app/api/v1/admin/lgpd/requests/route";

const AGORA = new Date("2026-12-21T12:00:00.000Z");
const PRAZO_VENCIDO = "2026-12-10T00:00:00.000Z";
const PRAZO_FUTURO = "2026-12-25T00:00:00.000Z";
const RECEBIDO = "2026-12-01T00:00:00.000Z";

interface LinhaLgpd {
  id: string;
  organization_id: string;
  request_type: string;
  status: string;
  received_at: string;
  due_at: string;
  completed_at: string | null;
  contact_id: string | null;
  external_customer_id: string | null;
  attempts: number;
  emergency: boolean;
  scope: string;
  error_message: string | null;
  organizations: { display_name: string; slug: string };
}

function linha(id: string, status: string, due_at: string, received_at = RECEBIDO): LinhaLgpd {
  return {
    id,
    organization_id: "org-1",
    request_type: "data_request",
    status,
    received_at,
    due_at,
    completed_at: null,
    contact_id: null,
    external_customer_id: null,
    attempts: 0,
    emergency: false,
    scope: "contact",
    error_message: null,
    organizations: { display_name: "Org Um", slug: "org-um" },
  };
}

// O dataset cobre os três estados encerrados e dois controles abertos.
const linhas: LinhaLgpd[] = [
  linha("aberto-vencido", "received", PRAZO_VENCIDO),
  linha("aberto-no-prazo", "processing", PRAZO_FUTURO, "2026-12-20T00:00:00.000Z"),
  linha("encerrado-concluido", "completed", PRAZO_VENCIDO),
  linha("encerrado-falhou", "failed", PRAZO_VENCIDO),
  linha("encerrado-recusado", "refused", PRAZO_VENCIDO),
];

function clienteDaLista() {
  const consulta: Record<string, unknown> = {};
  for (const metodo of ["select", "order", "limit", "eq", "or", "gt"]) {
    consulta[metodo] = () => consulta;
  }
  consulta.then = (
    onOk: (valor: unknown) => unknown,
    onErr?: (erro: unknown) => unknown,
  ) => Promise.resolve({ data: linhas, error: null }).then(onOk, onErr);
  return { from: () => consulta };
}

interface Corpo {
  data: Array<{ id: string; status: string; risk_level: string }>;
  meta: { has_more: boolean; cursor: string | null };
}

async function listar(query: string): Promise<Corpo> {
  const resposta = await GET(
    new NextRequest(`http://localhost/api/v1/admin/lgpd/requests${query}`),
  );
  expect(resposta.status).toBe(200);
  return (await resposta.json()) as Corpo;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  mocks.requireAdmin.mockResolvedValue({
    user: { id: "admin-1", email: "admin@teste", idioma: "pt-BR" },
    platformAdmin: { user_id: "admin-1", scope: "full", mfa_required: false },
  });
  mocks.createAdmin.mockReturnValue(clienteDaLista());
  mocks.audit.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("GET /api/v1/admin/lgpd/requests: risco de pedido encerrado", () => {
  it("sem filtro, o aberto vencido é expired e todo encerrado é ok", async () => {
    const corpo = await listar("");
    const porId = new Map(corpo.data.map((r) => [r.id, r]));

    expect(porId.get("aberto-vencido")?.risk_level).toBe("expired");
    expect(porId.get("aberto-no-prazo")?.risk_level).toBe("ok");
    for (const id of ["encerrado-concluido", "encerrado-falhou", "encerrado-recusado"]) {
      expect(porId.get(id)?.risk_level, id).toBe("ok");
    }
    expect(corpo.meta).toEqual({ has_more: false, cursor: null });
  });

  it("risk_level=expired devolve só o aberto vencido e nunca um encerrado", async () => {
    const corpo = await listar("?risk_level=expired");
    expect(corpo.data.map((r) => r.id)).toEqual(["aberto-vencido"]);
    expect(corpo.data[0]?.risk_level).toBe("expired");
    expect(corpo.meta).toEqual({ has_more: false, cursor: null });
  });

  it("risk_level=ok não devolve encerrado, mesmo com risk_level exposto ok", async () => {
    const corpo = await listar("?risk_level=ok");
    expect(corpo.data.map((r) => r.id)).toEqual(["aberto-no-prazo"]);
    for (const id of ["encerrado-concluido", "encerrado-falhou", "encerrado-recusado"]) {
      expect(corpo.data.map((r) => r.id)).not.toContain(id);
    }
    expect(corpo.meta).toEqual({ has_more: false, cursor: null });
  });
});
