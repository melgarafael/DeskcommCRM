import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { collectExportData } from "@/lib/lgpd/export-collector";
import { createAdminClient } from "@/lib/supabase/admin";
import { clienteSqlDoColetor } from "@/tests/helpers/coletor-em-sql";

/**
 * O pedido de LGPD que chega só com o id externo do cliente (webhooks da
 * Nuvemshop) busca os pedidos por `orders.customer_external_id`. Essa coluna é
 * escrita por vários conectores, cada um com o id do cliente NA SUA plataforma:
 * o mesmo número em plataformas diferentes é outra pessoa, e a cópia do titular
 * não pode trazer o pedido dela.
 */

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`,
});
afterAll(() => pool.end());

const ORG = randomUUID();

beforeAll(async () => {
  vi.mocked(createAdminClient).mockReturnValue(clienteSqlDoColetor(pool) as never);
  await pool.query(
    "insert into organizations (id, slug, legal_name, display_name) values ($1::uuid, $1::text, 'Loja', 'Loja')",
    [ORG],
  );
  for (const [provedor, idDoPedido] of [
    ["nuvemshop", "ns-1"],
    ["yampi", "y-1"],
    ["external", "loja_integrada:1"],
  ]) {
    await pool.query(
      "insert into orders (organization_id, external_id, external_provider, customer_external_id, status, total_cents, ordered_at) values ($1, $2, $3, '77', 'paid', 1000, now())",
      [ORG, idDoPedido, provedor],
    );
  }
});

it("só entram os pedidos da Nuvemshop com o id do cliente pedido", async () => {
  const dados = await collectExportData({
    organizationId: ORG,
    requestId: randomUUID(),
    contactId: null,
    externalCustomerId: "77",
  });
  expect(dados.orders.map((o) => [o.external_provider, o.external_id])).toEqual([
    ["nuvemshop", "ns-1"],
  ]);
});
