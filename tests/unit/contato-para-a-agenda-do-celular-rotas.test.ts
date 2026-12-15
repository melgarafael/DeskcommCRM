/**
 * As duas ROTAS da agenda do celular (#5011) — o que a lib não prova sozinha:
 * organização, anonimizado, as fichas que a lista esconde, o teto e o papel.
 *
 * O banco é um dublê que APLICA os filtros que a rota encadeia (`eq`/`is`/`in`)
 * sobre linhas em memória. Assim, tirar um filtro da rota muda o que volta, e o
 * teste fica vermelho — em vez de só conferir que um método foi chamado.
 */
import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const deps = vi.hoisted(() => ({
  papel: { atual: "agent" as string },
  support: vi.fn(),
  audit: vi.fn(),
  from: vi.fn(),
}));

const RANK: Record<string, number> = { viewer: 1, agent: 2, manager: 3, admin: 4 };

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async (min: string) =>
    RANK[deps.papel.atual]! >= RANK[min]!
      ? {
          ok: true,
          user: { id: "22222222-2222-4222-8222-222222222222", idioma: "pt-BR" },
          org: { orgId: ORG },
        }
      : { ok: false, response: new Response(null, { status: 403 }) },
  ),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: deps.support }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: deps.from }) }));

import { GET } from "@/app/api/v1/contacts/[id]/para-a-agenda-do-celular/route";
import { POST } from "@/app/api/v1/contacts/para-a-agenda-do-celular/route";

const ORG = "11111111-1111-4111-8111-111111111111";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;

type Linha = Record<string, unknown>;
const pessoa = (n: number, extra: Linha = {}): Linha => ({
  id: id(n),
  organization_id: ORG,
  kind: "person",
  is_merged_into: null,
  is_anonymized: false,
  name: `Pessoa ${n}`,
  display_name: null,
  phone_number: `+5511990000${String(n).padStart(3, "0")}`,
  email: null,
  ...extra,
});

const LINHAS: Linha[] = [
  pessoa(1),
  pessoa(2, { organization_id: OUTRA_ORG, name: "De Outra Empresa" }),
  pessoa(3, { is_anonymized: true, name: "Cliente Anonimizado #1", phone_number: null }),
  pessoa(4, { kind: "whatsapp_group", name: "Grupo da Família" }),
  pessoa(5, { is_merged_into: id(1), name: "Lápide da Fusão" }),
  pessoa(6),
];

/** Query builder que filtra `LINHAS` pelos filtros encadeados. */
function tabela() {
  const filtros: Array<(l: Linha) => boolean> = [];
  const linhas = () => LINHAS.filter((l) => filtros.every((f) => f(l)));
  const q = {
    select: () => q,
    eq: (col: string, v: unknown) => (filtros.push((l) => l[col] === v), q),
    is: (col: string, v: unknown) => (filtros.push((l) => l[col] === v), q),
    in: (col: string, vs: unknown[]) => (filtros.push((l) => vs.includes(l[col])), q),
    maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
    then: (ok: (r: { data: Linha[]; error: null }) => unknown) => ok({ data: linhas(), error: null }),
  };
  return q;
}

const ficha = (n: number) =>
  GET(new NextRequest(`http://localhost/api/v1/contacts/${id(n)}/para-a-agenda-do-celular`), {
    params: Promise.resolve({ id: id(n) }),
  });

const lote = (ids: string[]) =>
  POST(
    new NextRequest("http://localhost/api/v1/contacts/para-a-agenda-do-celular", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    }),
  );

const cartoes = (texto: string) => texto.match(/BEGIN:VCARD/g)?.length ?? 0;

// Let the real client encode the filter. A query builder mock never sees the
// 8 KiB request limit that also applies to the CSV importer.
function contactGateway(failOnRequest?: number) {
  const urls: URL[] = [];
  const db = createClient("http://localhost", "test", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
        urls.push(url);
        if (Buffer.byteLength(url.pathname + url.search) > 8192) {
          return new Response("URI too long", { status: 414 });
        }
        if (urls.length === failOnRequest) {
          return Response.json({ message: "Failed to read contacts" }, { status: 400 });
        }
        // Return each batch in reverse order to exercise selection order across batches.
        const ids = url.searchParams.get("id")!.slice(4, -1).split(",");
        return Response.json(ids.reverse().map((id) => ({ id, name: id })));
      },
    },
  });
  deps.from.mockImplementation((table: string) => db.from(table));
  return urls;
}

beforeEach(() => {
  vi.clearAllMocks();
  deps.papel.atual = "manager";
  deps.support.mockResolvedValue(null);
  deps.from.mockImplementation(() => tabela());
});

describe("GET da ficha", () => {
  it("atendente baixa o cartão do contato da própria organização", async () => {
    deps.papel.atual = "agent";
    const res = await ficha(1);
    expect(res.status).toBe(200);
    expect(cartoes(await res.text())).toBe(1);
    expect(deps.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "contacts.exported", organizationId: ORG }),
    );
  });

  it("id de outra organização devolve 404 e não audita", async () => {
    const res = await ficha(2);
    expect(res.status).toBe(404);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("anonimizado devolve 422 e não audita", async () => {
    const res = await ficha(3);
    expect(res.status).toBe(422);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("quem só lê toma 403 antes de qualquer leitura", async () => {
    deps.papel.atual = "viewer";
    expect((await ficha(1)).status).toBe(403);
    expect(deps.from).not.toHaveBeenCalled();
  });
});

describe("POST do lote", () => {
  it("é do piso do export: atendente toma 403 sem leitura, gerente baixa", async () => {
    deps.papel.atual = "agent";
    expect((await lote([id(1)])).status).toBe(403);
    expect(deps.from).not.toHaveBeenCalled();

    deps.papel.atual = "manager";
    expect((await lote([id(1)])).status).toBe(200);
  });

  it("só a organização, só pessoa, só ficha viva, sem anonimizado — na ordem da seleção", async () => {
    const res = await lote([id(6), id(2), id(3), id(4), id(5), id(1)]);
    expect(res.status).toBe(200);
    const texto = await res.text();
    expect(cartoes(texto)).toBe(2);
    expect(texto.indexOf("Pessoa 6")).toBeLessThan(texto.indexOf("Pessoa 1"));
    for (const fora of ["De Outra Empresa", "Anonimizado", "Grupo da Família", "Lápide da Fusão"]) {
      expect(texto).not.toContain(fora);
    }
  });

  it("seleção só de outra organização devolve 404", async () => {
    expect((await lote([id(2)])).status).toBe(404);
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("exports 500 contacts in selection order with the same filters on every request", async () => {
    const urls = contactGateway();
    const ids = Array.from({ length: 500 }, (_, i) => id(1000 + i));
    const res = await lote(ids);

    expect(res.status).toBe(200);
    const names = Array.from((await res.text()).matchAll(/^FN:(.+)$/gm), (match) => match[1]);
    expect(names).toEqual(ids);
    for (const url of urls) {
      expect(url.searchParams.get("organization_id")).toBe(`eq.${ORG}`);
      expect(url.searchParams.get("kind")).toBe("eq.person");
      expect(url.searchParams.get("is_merged_into")).toBe("is.null");
    }
    expect(deps.audit).toHaveBeenCalledTimes(1);
  });

  it("does not return a partial file or log success when a later batch fails", async () => {
    const urls = contactGateway(2);
    const res = await lote(Array.from({ length: 200 }, (_, i) => id(1000 + i)));

    expect(urls.length).toBeGreaterThan(1);
    expect(res.status).toBe(500);
    expect(res.headers.has("Content-Disposition")).toBe(false);
    expect(await res.text()).not.toContain("BEGIN:VCARD");
    expect(deps.audit).not.toHaveBeenCalled();
  });

  it("501 ids devolvem 422 sem tocar no banco", async () => {
    const ids = Array.from({ length: 501 }, (_, i) => id(1000 + i));
    expect((await lote(ids)).status).toBe(422);
    expect(deps.from).not.toHaveBeenCalled();
  });
});
