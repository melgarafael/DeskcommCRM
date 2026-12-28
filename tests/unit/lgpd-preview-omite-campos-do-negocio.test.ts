/**
 * A prévia da solicitação LGPD não mostra os campos personalizados do negócio (#6578).
 *
 * `GET /api/v1/lgpd/requests/[id]/preview` mostra ao admin uma AMOSTRA do que o
 * export levaria, e promete "CPF never returned": por isso a ficha do contato
 * sai por lista do que mostra, sem os campos personalizados. Quando a cópia do
 * titular passou a trazer `custom_fields` dos negócios (é ali que a equipe
 * guarda CPF e NIF), a amostra de negócios, repassada inteira, os entregava
 * crus — inclusive ao super-admin que entra em modo leitura.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { GET } from "@/app/api/v1/lgpd/requests/[id]/preview/route";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { collectExportData } from "@/lib/lgpd/export-collector";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/lgpd/export-collector", () => ({ collectExportData: vi.fn() }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: vi.fn(async () => ({ valor: null })) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const PEDIDO = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { idioma: "pt-BR" },
    org: { orgId: ORG },
  } as unknown as Awaited<ReturnType<typeof requireRole>>);
  const pedido = { id: PEDIDO, contact_id: "contact-a", external_customer_id: null, request_type: "access" };
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: pedido, error: null }),
  };
  vi.mocked(createAdminClient).mockReturnValue({ from: () => chain } as unknown as ReturnType<
    typeof createAdminClient
  >);
  vi.mocked(collectExportData).mockResolvedValue({
    no_local_footprint: false,
    generated_at: "2026-12-18T10:00:00Z",
    contact: null,
    conversations: [],
    messages_count_total: 0,
    messages_recent: [],
    leads: [
      {
        id: "negocio-a",
        pipeline_id: "funil-a",
        stage_id: "etapa-a",
        title: "Compra do João",
        custom_fields: { cpf: "CPF-DO-TITULAR-12345678900", nif: "NIF-DO-TITULAR-123456789" },
        // Se um dia o coletor voltar a buscá-la, a prévia também não a mostra.
        description: "DESCRICAO-DO-NEGOCIO",
        status: "open",
        value_cents: 120000,
        currency: "EUR",
        created_at: "2026-12-02T00:00:00Z",
      },
    ],
    orders: [],
    activities: [],
    audit_log_extract: [],
    consents: [],
  } as unknown as Awaited<ReturnType<typeof collectExportData>>);
});

it("a amostra de negócios sai sem custom_fields nem description, como a ficha do contato", async () => {
  const res = await GET(new NextRequest(`http://localhost/api/v1/lgpd/requests/${PEDIDO}/preview`), {
    params: Promise.resolve({ id: PEDIDO }),
  });
  expect(res.status).toBe(200);
  const texto = await res.text();
  expect(texto).not.toContain("CPF-DO-TITULAR");
  expect(texto).not.toContain("NIF-DO-TITULAR");
  expect(texto).not.toContain("DESCRICAO-DO-NEGOCIO");
  const { data } = JSON.parse(texto) as { data: { sample: { leads: Array<Record<string, unknown>> } } };
  // Controle: o negócio continua na amostra, com o que ela mostra.
  expect(data.sample.leads).toEqual([
    expect.objectContaining({ id: "negocio-a", title: "Compra do João", status: "open", value_cents: 120000 }),
  ]);
  expect(data.sample.leads[0]).not.toHaveProperty("custom_fields");
  expect(data.sample.leads[0]).not.toHaveProperty("description");
});
