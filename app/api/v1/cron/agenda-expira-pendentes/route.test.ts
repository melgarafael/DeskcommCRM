/**
 * O pedido que ninguém decidiu solta o horário — e só ele.
 *
 * O que este arquivo protege, em ordem de gravidade:
 *
 * 1. Cancelar um compromisso CONFIRMADO seria o pior desfecho possível desta
 *    rota: cliente com horário marcado perde o horário sozinho, sem ninguém
 *    saber. Por isso a guarda aparece duas vezes (na leitura e no UPDATE) e
 *    tem teste nas duas.
 * 2. O prazo é POR ORGANIZAÇÃO. Um corte único no SQL seria mais simples e
 *    aplicaria o prazo errado a metade dos tenants.
 * 3. Rodada sem efeito não audita (lei do CLAUDE.md).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "segredo", INTERNAL_CRON_SECRET: "" } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { audit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";

const ORG_RAPIDA = "11111111-1111-4111-8111-111111111111";
const ORG_LENTA = "22222222-2222-4222-8222-222222222222";
const ORG_PRAZO_MINIMO = "33333333-3333-4333-8333-333333333333";

const hAtras = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

/** Captura o que o UPDATE recebeu, incluindo os filtros encadeados. */
function admin(pendentes: Array<Record<string, unknown>>, capturado: Record<string, unknown>) {
  return {
    from(tabela: string) {
      if (tabela === "organizations") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                { id: ORG_RAPIDA, settings: { agenda: { confirmation_delay_minutes: 10, unknown_protection_minutes: 1440, pending_expires_after_minutes: 60 } } },
                { id: ORG_PRAZO_MINIMO, settings: { agenda: { confirmation_delay_minutes: 10, unknown_protection_minutes: 1440, pending_expires_after_minutes: 15 } } },
                // Sem o campo: cai no default de 1440 (24h).
                { id: ORG_LENTA, settings: { agenda: { confirmation_delay_minutes: 10, unknown_protection_minutes: 1440 } } },
              ],
            }),
          }),
        };
      }
      // calendar_appointments
      return {
        select: () => {
          let cursor: string | undefined;
          let cutoff: string | undefined;
          const leitura = {
            eq: (col: string, val: string) => {
              ((capturado.selectEq ??= []) as unknown[]).push({ col, val });
              return leitura;
            },
            order: () => leitura,
            lte: (coluna: string, valor: string) => {
              if (coluna === "created_at") cutoff = valor;
              return leitura;
            },
            or: (filtro: string) => {
              ((capturado.cursores ??= []) as string[]).push(filtro);
              cursor = filtro.split("id.gt.")[1]?.slice(0, -1);
              return leitura;
            },
            limit: async (limite: number) => {
              const corte = cutoff;
              const candidatos = corte === undefined ? pendentes : pendentes.filter((p) => String(p.created_at) <= corte);
              const inicio = cursor ? candidatos.findIndex((p) => p.id === cursor) + 1 : 0;
              return { data: candidatos.slice(inicio, inicio + limite), error: null };
            },
          };
          return leitura;
        },
        update: (patch: Record<string, unknown>) => {
          capturado.patch = patch;
          return {
            in: (_c: string, ids: string[]) => {
              capturado.ids = [...((capturado.ids as string[] | undefined) ?? []), ...ids];
              ((capturado.lotes ??= []) as string[][]).push(ids);
              const escrita = {
                eq: (col: string, val: string) => {
                  ((capturado.updateEq ??= []) as unknown[]).push({ col, val });
                  return escrita;
                },
                select: async () => (capturado.falharNoLote === (capturado.lotes as string[][]).length
                  ? { data: null, error: { message: "database unavailable" } }
                  : { data: ids.map((id) => ({ id })), error: null }),
              };
              return escrita;
            },
          };
        },
      };
    },
  };
}

function req() {
  return new NextRequest("http://localhost/x", {
    headers: { authorization: "Bearer segredo" },
  });
}

beforeEach(() => vi.clearAllMocks());

describe("agenda-expira-pendentes", () => {
  it("expira o que passou do prazo DAQUELA organização, e mantém o resto", async () => {
    const capturado: Record<string, unknown> = {};
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [
          // 2h de vida numa org com prazo de 1h → expira.
          { id: "a", organization_id: ORG_RAPIDA, created_at: hAtras(2), starts_at: hAtras(-48) },
          // 2h de vida numa org com prazo de 24h (default) → fica.
          { id: "b", organization_id: ORG_LENTA, created_at: hAtras(2), starts_at: hAtras(-48) },
          // 30h de vida na org lenta → expira.
          { id: "c", organization_id: ORG_LENTA, created_at: hAtras(30), starts_at: hAtras(-48) },
        ],
        capturado,
      ) as never,
    );

    const { POST } = await import("./route");
    const body = (await (await POST(req())).json()) as { data: Record<string, number> };

    expect(body.data).toMatchObject({ examinados: 3, expirados: 2, mantidos: 1 });
    expect(capturado.ids).toEqual(["a", "c"]);
  });

  it("expires a due request after a full page of requests that are still within their deadline", async () => {
    const capturado: Record<string, unknown> = {};
    const old = hAtras(3);
    const pendentes = Array.from({ length: 500 }, (_, index) => ({
      id: `older-${String(index).padStart(3, "0")}`,
      organization_id: ORG_LENTA,
      created_at: old,
      starts_at: hAtras(-48),
    }));
    pendentes.push({ id: "short-deadline", organization_id: ORG_RAPIDA, created_at: old, starts_at: hAtras(-48) });
    vi.mocked(createAdminClient).mockReturnValue(admin(pendentes, capturado) as never);

    const { POST } = await import("./route");
    const body = (await (await POST(req())).json()) as { data: Record<string, number> };

    expect(body.data).toMatchObject({ examinados: 501, expirados: 1, mantidos: 500 });
    expect(capturado.ids).toEqual(["short-deadline"]);
    expect((capturado.cursores as string[])[0]).toBe(`created_at.gt.${old},and(created_at.eq.${old},id.gt.older-499)`);
  });

  it("excludes requests younger than the shortest possible deadline and includes the exact boundary", async () => {
    const capturado: Record<string, unknown> = {};
    const pendentes = [
      { id: "boundary", organization_id: ORG_PRAZO_MINIMO, created_at: hAtras(15 / 60), starts_at: hAtras(-48) },
      { id: "recent", organization_id: ORG_PRAZO_MINIMO, created_at: hAtras(14 / 60), starts_at: hAtras(-48) },
    ];
    vi.mocked(createAdminClient).mockReturnValue(admin(pendentes, capturado) as never);

    const { POST } = await import("./route");
    const body = (await (await POST(req())).json()) as { data: Record<string, number> };

    expect(body.data).toMatchObject({ examinados: 1, expirados: 1, mantidos: 0 });
    expect(capturado.ids).toEqual(["boundary"]);
  });

  it("limits each expiration round and writes IDs in bounded batches", async () => {
    const capturado: Record<string, unknown> = {};
    const pendentes = Array.from({ length: 501 }, (_, index) => ({
      id: `due-${String(index).padStart(3, "0")}`,
      organization_id: ORG_RAPIDA,
      created_at: hAtras(3),
      starts_at: hAtras(-48),
    }));
    vi.mocked(createAdminClient).mockReturnValue(admin(pendentes, capturado) as never);

    const { POST } = await import("./route");
    const body = (await (await POST(req())).json()) as { data: Record<string, number> };

    expect(body.data).toMatchObject({ examinados: 500, expirados: 500, mantidos: 0 });
    expect(capturado.ids).toEqual(pendentes.slice(0, 500).map((p) => p.id));
    expect((capturado.lotes as string[][]).map((lote) => lote.length)).toEqual([100, 100, 100, 100, 100]);
  });

  it("reports a failed write and audits earlier successful batches", async () => {
    const capturado: Record<string, unknown> = { falharNoLote: 2 };
    const pendentes = Array.from({ length: 101 }, (_, index) => ({
      id: `due-${String(index).padStart(3, "0")}`,
      organization_id: ORG_RAPIDA,
      created_at: hAtras(3),
      starts_at: hAtras(-48),
    }));
    vi.mocked(createAdminClient).mockReturnValue(admin(pendentes, capturado) as never);

    const { POST } = await import("./route");
    const result = await POST(req());

    expect(result.status).toBe(500);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "agenda.pendente_expirado",
      metadata: { expirados: 100, examinados: 101 },
    }));
  });

  it("a leitura pede só pendentes, e o UPDATE repete a guarda", async () => {
    const capturado: Record<string, unknown> = {};
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [{ id: "a", organization_id: ORG_RAPIDA, created_at: hAtras(5), starts_at: hAtras(-48) }],
        capturado,
      ) as never,
    );

    const { POST } = await import("./route");
    await POST(req());

    // Se alguém confirmar entre a leitura e a escrita, o UPDATE não alcança a
    // linha. Sem este `.eq` o compromisso recém-confirmado seria cancelado.
    // E só compromisso LOCAL (migration 9392): o pendente de um sistema externo
    // expira lá, e cancelá-lo aqui divergiria de quem manda nele.
    const guarda = [
      { col: "status", val: "pending" },
      { col: "authority", val: "local" },
    ];
    expect(capturado.selectEq).toEqual([...guarda, ...guarda]);
    expect(capturado.updateEq).toEqual(guarda);
    expect((capturado.patch as Record<string, string>).status).toBe("cancelled");
    // A constraint real exige cancelled_at com status cancelled (o 500 de produção).
    expect((capturado.patch as Record<string, string>).cancelled_at).toEqual(expect.any(String));
  });

  it("rodada que não expirou nada NÃO audita", async () => {
    const capturado: Record<string, unknown> = {};
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [{ id: "b", organization_id: ORG_LENTA, created_at: hAtras(1), starts_at: hAtras(-48) }],
        capturado,
      ) as never,
    );

    const { POST } = await import("./route");
    const body = (await (await POST(req())).json()) as { data: Record<string, number> };

    expect(body.data.expirados).toBe(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("rodada que expirou audita", async () => {
    const capturado: Record<string, unknown> = {};
    vi.mocked(createAdminClient).mockReturnValue(
      admin(
        [{ id: "a", organization_id: ORG_RAPIDA, created_at: hAtras(9), starts_at: hAtras(-48) }],
        capturado,
      ) as never,
    );

    const { POST } = await import("./route");
    await POST(req());

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "agenda.pendente_expirado" }),
    );
  });

  it("sem o segredo, 403 — e não lê nada", async () => {
    vi.mocked(createAdminClient).mockReturnValue(admin([], {}) as never);
    const { POST } = await import("./route");
    const res = await POST(new NextRequest("http://localhost/x"));
    expect(res.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
