// @vitest-environment node
/**
 * #5649 — a planilha sobe pela tela Nova campanha e a leva fica MARCADA.
 *
 * A tela reaproveita a MESMA rota de importação de Contatos; o que ela
 * acrescenta é a etiqueta da leva, gerada uma vez por planilha, que vira o
 * recorte da campanha (`audience_filter.com_alguma_tag`). Sem a etiqueta
 * aplicada pelo SERVIDOR, o filtro não pega ninguém: o cliente não pode
 * reescrever as linhas da planilha sem perder as outras garantias da
 * importação (dedupe, telefone normalizado, teto de 20 marcadores).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";
import { POST } from "@/app/api/v1/contacts/import/route";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const LEVA = "planilha-20261205-ab12f9";

/** Só as fronteiras externas são dubladas; multipart, CSV e schemas são reais. */
function banco() {
  const gravados: Array<Record<string, unknown>> = [];
  const rpc = vi.fn(async () => ({ data: null, error: null }));
  const from = vi.fn((tabela: string) => {
    if (tabela === "organizations") {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn(async () => ({ data: { country: null }, error: null })),
      };
    }
    if (tabela === "contact_phones") {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn(async () => ({ data: [], error: null })),
      };
    }
    expect(tabela).toBe("contacts");
    const consulta = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      not: vi.fn().mockReturnThis(),
      in: vi.fn(async () => ({ data: [], error: null })),
      insert: vi.fn((linha: Record<string, unknown>) => {
        gravados.push(linha);
        return consulta;
      }),
      single: vi.fn(async () => ({ data: { id: `contato-${gravados.length}` }, error: null })),
    };
    return consulta;
  });
  vi.mocked(createClient).mockResolvedValue({ from, rpc } as never);
  return { gravados };
}

async function importar(
  linhas: string[],
  etiqueta?: string,
): Promise<{ status: number; corpo: Record<string, unknown> }> {
  const form = new FormData();
  form.set(
    "file",
    new File([["nome,telefone,tags", ...linhas].join("\n")], "contatos.csv", { type: "text/csv" }),
  );
  if (etiqueta !== undefined) form.set("tag", etiqueta);
  const resposta = await POST(
    await pedidoComTamanho("http://localhost/api/v1/contacts/import", {
      method: "POST",
      body: form,
    }),
  );
  return { status: resposta.status, corpo: (await resposta.json()) as Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: {
      id: USER,
      email: "operador@example.com",
      full_name: "Operador",
      avatar_url: null,
      is_platform_admin: false,
      idioma: "pt-BR",
      organizations: [{ organization_id: ORG, organization_name: "Org", role: "agent" }],
    },
    org: { orgId: ORG, name: "Org", role: "agent" },
  });
});

describe("#5649 — etiqueta da leva na importação de contatos", () => {
  it("grava a etiqueta da leva em TODOS os contatos da planilha e preserva as tags da coluna", async () => {
    const db = banco();
    const { status, corpo } = await importar(
      ["Ana,+5511988887777,cliente;importado", "Bia,+5511988886666,"],
      LEVA,
    );

    expect(status).toBe(200);
    expect(corpo).toMatchObject({ data: { imported: 2, skipped_duplicates: 0 } });
    expect(db.gravados).toHaveLength(2);
    expect(db.gravados[0]!.tags).toEqual([LEVA, "cliente", "importado"]);
    expect(db.gravados[1]!.tags).toEqual([LEVA]);
  });

  it("a etiqueta da leva sobrevive ao teto de 20 marcadores da planilha", async () => {
    const db = banco();
    const cheia = Array.from({ length: 20 }, (_, i) => `tag${i}`).join(";");
    const { status } = await importar([`Ana,+5511988887777,${cheia}`], LEVA);

    expect(status).toBe(200);
    const tags = db.gravados[0]!.tags as string[];
    expect(tags).toHaveLength(20);
    // Primeira da lista: se ela fosse a 21ª, a campanha ficaria vazia
    // justamente na planilha que já vinha cheia de marcadores.
    expect(tags[0]).toBe(LEVA);
  });

  it("sem etiqueta no formulário, a importação continua exatamente como antes", async () => {
    const db = banco();
    const { status } = await importar(["Ana,+5511988887777,cliente"]);

    expect(status).toBe(200);
    expect(db.gravados[0]!.tags).toEqual(["cliente"]);
  });

  it("etiqueta em branco não vira marcador vazio", async () => {
    const db = banco();
    const { status } = await importar(["Ana,+5511988887777,"], "   ");

    expect(status).toBe(200);
    expect(db.gravados[0]!.tags).toEqual([]);
    expect(audit).toHaveBeenCalledTimes(1);
  });
});
