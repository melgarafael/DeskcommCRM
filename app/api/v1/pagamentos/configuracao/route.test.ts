/**
 * O INTERRUPTOR DA EMPRESA (issue #4058, fatia 2) — PATCH
 * /api/v1/pagamentos/configuracao.
 *
 * O que se prova aqui é o Contrato do módulo opcional desligado de fábrica:
 *  - LIGAR exige `link_de_pagamento` instalado no servidor (ADR-0002) — sem a
 *    instalação as tabelas do módulo nem existem;
 *  - DESLIGAR segue livre mesmo sem o módulo: ninguém fica preso com a chave
 *    ligada;
 *  - `settings` é jsonb COMPARTILHADO: a rota mescla na própria chave e não
 *    apaga as outras;
 *  - admin é quem escreve; leitura que falha sai nomeada, nunca gravada às cegas.
 *
 * Molde: app/api/v1/hotelaria/configuracao/route.test.ts.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  role: vi.fn(),
  support: vi.fn(),
  admin: vi.fn(),
  audit: vi.fn(),
  instalado: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: deps.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.support }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/pagamentos/modulo", () => ({
  linkDePagamentoInstalado: deps.instalado,
  PAGAMENTO_NA_CONVERSA_CHAVE: "pagamento_na_conversa",
}));

import { PATCH } from "./route";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const USUARIO = "99999999-0000-4000-8000-000000000009";

type Linha = Record<string, unknown>;

/** A `organizations` em memória com o caminho que a rota percorre. */
function banco(linhas: Linha[] = []) {
  const estado = { linhas: [...linhas], escritas: [] as Linha[] };
  const client = {
    from: () => ({
      select: () => ({
        eq: (coluna: string, valor: unknown) => ({
          maybeSingle: async () => ({
            data: estado.linhas.find((l) => l[coluna] === valor) ?? null,
            error: null,
          }),
        }),
      }),
      update: (payload: Linha) => ({
        eq: (coluna: string, valor: unknown) => {
          estado.escritas.push(payload);
          const alvo = estado.linhas.filter((l) => l[coluna] === valor);
          for (const l of alvo) Object.assign(l, payload);
          return { maybeSingle: async () => ({ data: alvo[0] ?? null, error: null }) };
        },
      }),
    }),
  };
  return { client, estado };
}

function pedido(corpo: unknown) {
  return new NextRequest("http://localhost/api/v1/pagamentos/configuracao", {
    method: "PATCH",
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  }) as never;
}

let db: ReturnType<typeof banco>;

beforeEach(() => {
  vi.clearAllMocks();
  deps.support.mockResolvedValue(null);
  deps.role.mockResolvedValue({
    ok: true,
    user: { id: USUARIO, idioma: "pt-BR" },
    org: { orgId: ORG },
  });
  deps.instalado.mockResolvedValue(true);
  db = banco([{ id: ORG, settings: {} }]);
  deps.admin.mockReturnValue(db.client);
});

describe("PATCH /api/v1/pagamentos/configuracao", () => {
  it.each(["viewer", "agent", "manager"] as const)("%s → 403, sem gravar", async (papel) => {
    deps.role.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ code: "forbidden_role" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    } as never);
    void papel;
    const res = await PATCH(pedido({ ativa: true }));
    expect(res.status).toBe(403);
    expect(db.estado.escritas).toHaveLength(0);
  });

  it("admin liga: settings.pagamento_na_conversa.ativa === true SEM apagar as outras chaves; audita", async () => {
    db = banco([{ id: ORG, settings: { branding: { cor: "azul" }, pagamento_na_conversa: { outra: "fica" } } }]);
    deps.admin.mockReturnValue(db.client);
    const res = await PATCH(pedido({ ativa: true }));
    expect(res.status).toBe(200);
    const settings = db.estado.linhas[0]!.settings as Record<string, { ativa?: boolean; outra?: string }>;
    expect(settings).toEqual({
      branding: { cor: "azul" },
      pagamento_na_conversa: { outra: "fica", ativa: true },
    });
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "pagamento.modulo_da_empresa_atualizado" }),
    );
  });

  it("ligar sem o módulo instalado no servidor → 404, sem gravar", async () => {
    deps.instalado.mockResolvedValue(false);
    const res = await PATCH(pedido({ ativa: true }));
    expect(res.status).toBe(404);
    expect(db.estado.escritas).toHaveLength(0);
  });

  it("desligar segue livre mesmo sem o módulo instalado (ninguém fica preso)", async () => {
    deps.instalado.mockResolvedValue(false);
    db = banco([{ id: ORG, settings: { pagamento_na_conversa: { ativa: true } } }]);
    deps.admin.mockReturnValue(db.client);
    const res = await PATCH(pedido({ ativa: false }));
    expect(res.status).toBe(200);
    const settings = db.estado.linhas[0]!.settings as { pagamento_na_conversa: { ativa: boolean } };
    expect(settings.pagamento_na_conversa.ativa).toBe(false);
  });

  it("corpo fora do formato (ou com organization_id) → 422, sem gravar", async () => {
    expect((await PATCH(pedido({ ativa: "sim" }))).status).toBe(422);
    expect(
      (await PATCH(pedido({ ativa: true, organization_id: "33333333-3333-4333-8333-333333333333" })))
        .status,
    ).toBe(422);
    expect(db.estado.escritas).toHaveLength(0);
  });

  it("modo suporte (só leitura) é barrado antes de tudo", async () => {
    deps.support.mockResolvedValue(new Response(null, { status: 403 }));
    const res = await PATCH(pedido({ ativa: true }));
    expect(res.status).toBe(403);
    expect(deps.role).not.toHaveBeenCalled();
    expect(db.estado.escritas).toHaveLength(0);
  });
});
