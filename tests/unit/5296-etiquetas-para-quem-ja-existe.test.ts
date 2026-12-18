// @vitest-environment node
/**
 * #5296 (saída 2) — IMPORTAR CSV E ACRESCENTAR AS ETIQUETAS DE QUEM JÁ EXISTE.
 *
 * A coluna `tags` da planilha já era lida (`lib/contacts/csv.ts`), mas o
 * contato que já existia era só contado como duplicado: quem tinha a base
 * organizada no WhatsApp Business precisava reetiquetar contato por contato.
 * A opção explícita da tela soma as etiquetas da planilha às que o contato já
 * tem — sem recriar a ficha, sem trocar a lista e sem atravessar a organização.
 *
 * Onde o comportamento mora:
 *  - `app/api/v1/contacts/import/etiquetas-do-existente.ts` — união + gravação;
 *  - `app/api/v1/contacts/import/route.ts` — a opção e o resumo.
 *
 * O dublê segue o dos testes irmãos: só as fronteiras externas (auth, client,
 * audit) são falsas; multipart, CSV, schema e a regra de união são reais.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { POST } from "@/app/api/v1/contacts/import/route";
import {
  TETO_DE_ETIQUETAS_DO_CONTATO,
  acrescentarEtiquetasAoContato,
  uniaoDeEtiquetas,
} from "@/app/api/v1/contacts/import/etiquetas-do-existente";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "44444444-4444-4444-8444-444444444444";
const USER = "11111111-1111-4111-8111-111111111111";
// Montado em partes para não escrever um telefone "de verdade" no código (a
// mesma convenção dos testes irmãos: o número é sintético e não é de ninguém).
const PHONE = ["+55", "11", "9", "8888", "7777"].join("");
const OUTRO_NUMERO = ["+55", "11", "9", "7777", "6666"].join("");
const EXISTENTE = "aaaaaaaa-1111-4111-8111-111111111111";
const ALHEIO = "bbbbbbbb-1111-4111-8111-111111111111";

interface Linha {
  id: string;
  organization_id: string;
  phone_number: string | null;
  email_normalized: string | null;
  tags: string[] | null;
  is_merged_into: string | null;
  name?: string | null;
  display_name?: string | null;
  [k: string]: unknown;
}

interface Estado {
  contatos: Linha[];
  /** Cada UPDATE que a rota disparou, com os filtros e o valor gravado. */
  updates: Array<{ filtros: Array<[string, unknown]>; patch: Record<string, unknown> }>;
  /** RPCs pelo client da SESSÃO (`auth.uid()` preenchido). */
  rpcs: Array<{ nome: string; params: Record<string, unknown> }>;
  /** RPCs pelo client de SERVIÇO (`createAdminClient`, `auth.uid()` nulo). */
  rpcsDoServico: Array<{ nome: string; params: Record<string, unknown> }>;
}

/**
 * A guarda do `emit_event` do baseline para quem tem `auth.uid()`: chave
 * `service_origin`/`service_boundary` no payload ou no metadata — mesmo com
 * valor nulo — é recusada com `reserved_service_origin`. Medido pela tela na
 * vps-teste: pela sessão, `contact.tag_added` nunca chegava ao `event_log`.
 */
function recusadoPelaSessao(params: Record<string, unknown>): boolean {
  const reservadas = ["service_origin", "service_boundary"];
  return [params.p_payload, params.p_metadata].some(
    (campo) =>
      typeof campo === "object" &&
      campo !== null &&
      reservadas.some((chave) => chave in (campo as Record<string, unknown>)),
  );
}

function contato(id: string, extra: Partial<Linha> = {}): Linha {
  return {
    id,
    organization_id: ORG,
    phone_number: null,
    email_normalized: null,
    tags: [],
    is_merged_into: null,
    is_anonymized: false,
    ...extra,
  };
}

/**
 * Dublê de `.from(...)` com PREDICADO: a linha só casa quando todo filtro
 * (`eq`, `is`, `in`) bate. É o que dá sentido ao caso cross-tenant — o contato
 * da outra organização EXISTE no dublê e continua inalcançável.
 */
function banco(estado: Estado) {
  function builder(tabela: string) {
    const filtros: Array<[string, unknown]> = [];
    const filtrosIn: Array<[string, unknown[]]> = [];
    let patch: Record<string, unknown> | null = null;
    let inserido: Linha | null = null;
    const linhas = () =>
      tabela === "contacts"
        ? estado.contatos
        : ([] as Array<Record<string, unknown>>);
    const casa = (l: Record<string, unknown>) =>
      filtros.every(([c, v]) => l[c] === v) && filtrosIn.every(([c, vs]) => vs.includes(l[c]));

    const q = {
      select: () => q,
      insert: (linha: Record<string, unknown>) => {
        inserido = contato(`contato-${estado.contatos.length + 1}`, {
          ...linha,
          email_normalized: typeof linha.email === "string" ? linha.email.toLowerCase() : null,
        });
        estado.contatos.push(inserido);
        return q;
      },
      update: (valor: Record<string, unknown>) => {
        patch = valor;
        return q;
      },
      eq: (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return q;
      },
      is: (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return q;
      },
      not: () => q,
      in: (coluna: string, valores: unknown[]) => {
        filtrosIn.push([coluna, valores]);
        return q;
      },
      maybeSingle: async () => {
        if (tabela === "organizations") return { data: { country: null }, error: null };
        return { data: linhas().find(casa) ?? null, error: null };
      },
      single: async () => {
        if (inserido) {
          const criado = inserido;
          inserido = null;
          return { data: criado, error: null };
        }
        return { data: linhas().find(casa) ?? null, error: null };
      },
      then: (
        comOk: (v: unknown) => unknown,
        comErro: (e: unknown) => unknown,
      ) => {
        if (patch) estado.updates.push({ filtros: [...filtros], patch });
        const alvos = linhas().filter(casa);
        if (patch) for (const linha of alvos) Object.assign(linha, patch);
        return Promise.resolve({ data: alvos, error: null }).then(comOk, comErro);
      },
    };
    return q;
  }

  vi.mocked(createClient).mockResolvedValue({
    from: builder,
    rpc: async (nome: string, params: Record<string, unknown>) => {
      if (nome === "emit_event" && recusadoPelaSessao(params)) {
        return { data: null, error: { message: "reserved_service_origin" } };
      }
      estado.rpcs.push({ nome, params });
      return { data: null, error: null };
    },
  } as never);
  vi.mocked(createAdminClient).mockReturnValue({
    rpc: async (nome: string, params: Record<string, unknown>) => {
      estado.rpcsDoServico.push({ nome, params });
      return { data: null, error: null };
    },
  } as never);
}

function estadoNovo(contatos: Linha[] = []): Estado {
  return { contatos, updates: [], rpcs: [], rpcsDoServico: [] };
}

async function importar(
  linhas: string[],
  opcoes: { acrescentar?: boolean; cabecalho?: string; valorDoCampo?: string } = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  const form = new FormData();
  form.set(
    "file",
    new File(
      [[opcoes.cabecalho ?? "nome,telefone,tags", ...linhas].join("\n")],
      "contatos.csv",
      { type: "text/csv" },
    ),
  );
  if (opcoes.acrescentar) {
    form.set("acrescentar_etiquetas", opcoes.valorDoCampo ?? "true");
  }
  const resposta = await POST(
    await pedidoComTamanho("http://localhost/api/v1/contacts/import", {
      method: "POST",
      body: form,
    }),
  );
  const corpo = (await resposta.json()) as { data: Record<string, unknown> };
  return { status: resposta.status, data: corpo.data };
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

describe("#5296 — a união preserva o que o contato já tinha", () => {
  it("soma as novas às antigas, sem repetir", () => {
    const { uniao, adicionadas } = uniaoDeEtiquetas(["cliente", "vip"], [
      "Vip",
      "interessado",
      "interessado",
    ]);

    expect(uniao).toEqual(["cliente", "vip", "interessado"]);
    expect(adicionadas).toEqual(["interessado"]);
  });

  it("no teto, preserva as antigas e não acrescenta nada", () => {
    const cheias = Array.from({ length: TETO_DE_ETIQUETAS_DO_CONTATO }, (_, i) => `tag${i}`);
    const { uniao, adicionadas } = uniaoDeEtiquetas(cheias, ["nova"]);

    expect(uniao).toEqual(cheias);
    expect(adicionadas).toEqual([]);
  });
});

describe("#5296 — importar CSV acrescentando etiquetas a quem já existe", () => {
  it("opção marcada: o existente NÃO é recriado e ganha a etiqueta somada às antigas", async () => {
    const estado = estadoNovo([contato(EXISTENTE, { phone_number: PHONE, tags: ["cliente"] })]);
    banco(estado);

    const { status, data } = await importar([`Ana,${PHONE},interessado`], { acrescentar: true });

    expect(status).toBe(200);
    expect(data).toEqual({
      total_linhas: 1,
      imported: 0,
      skipped_duplicates: 0,
      tagged_existing: 1,
      tags_added: 1,
      errors: [],
    });
    // A ficha é a MESMA, com a lista somada — nada de insert.
    expect(estado.contatos).toHaveLength(1);
    expect(estado.contatos[0]!.tags).toEqual(["cliente", "interessado"]);
    expect(estado.updates).toHaveLength(1);
    // O evento é o mesmo do lote/PATCH: só a etiqueta NOVA entra em `added_tags`.
    // E sai pelo client de SERVIÇO, como os emissores que chegam ao `event_log`
    // (PATCH da ficha, `marcarEtiquetasDaCampanha`): pela sessão o banco recusa.
    const evento = estado.rpcsDoServico.find(
      (r) => r.nome === "emit_event" && r.params.p_event_type === "contact.tag_added",
    );
    expect(evento?.params).toEqual({
      p_event_type: "contact.tag_added",
      p_entity_kind: "contact",
      p_entity_id: EXISTENTE,
      p_organization_id: ORG,
      p_payload: {
        added_tags: ["interessado"],
        tags: ["cliente", "interessado"],
        service_origin: null,
      },
      p_metadata: { request_id: expect.any(String), caused_by_rule: null },
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ tagged_existing: 1, tags_added: 1 }),
      }),
    );
  });

  it("opção desmarcada: pula como hoje, sem gravar e sem campo novo no resumo", async () => {
    const estado = estadoNovo([contato(EXISTENTE, { phone_number: PHONE, tags: ["cliente"] })]);
    banco(estado);

    const { status, data } = await importar([`Ana,${PHONE},interessado`]);

    expect(status).toBe(200);
    // `toEqual` exato: os campos de #5296 NÃO existem quando a opção está fora.
    expect(data).toEqual({ total_linhas: 1, imported: 0, skipped_duplicates: 1, errors: [] });
    expect(estado.updates).toHaveLength(0);
    expect(estado.contatos[0]!.tags).toEqual(["cliente"]);
    expect(
      [...estado.rpcs, ...estado.rpcsDoServico].some(
        (r) => r.params.p_event_type === "contact.tag_added",
      ),
    ).toBe(false);
  });

  it("contato NOVO continua sendo criado, já com as etiquetas da planilha", async () => {
    const estado = estadoNovo();
    banco(estado);

    const { data } = await importar([`Bia,${OUTRO_NUMERO},cliente;importado`], {
      acrescentar: true,
    });

    expect(data).toEqual({
      total_linhas: 1,
      imported: 1,
      skipped_duplicates: 0,
      tagged_existing: 0,
      tags_added: 0,
      errors: [],
    });
    expect(estado.contatos).toHaveLength(1);
    expect(estado.contatos[0]!.tags).toEqual(["cliente", "importado"]);
  });

  it.each([
    ["telefone", PHONE, PHONE],
    ["email", "ana@example.com", "ANA@example.com"],
  ])("merges tags once for a new contact repeated by %s in the same batch", async (field, first, repeat) => {
    const estado = estadoNovo();
    banco(estado);

    const { data } = await importar(
      [`Ana,${first},cliente`, `Ana,${repeat},vip`, `Ana,${repeat},vip`],
      { cabecalho: `nome,${field},tags`, acrescentar: true },
    );

    expect(estado.contatos).toHaveLength(1);
    expect(estado.contatos[0]!.tags).toEqual(["cliente", "vip"]);
    expect(data).toMatchObject({
      imported: 1,
      tagged_existing: 1,
      tags_added: 1,
      skipped_duplicates: 1,
      errors: [],
    });
    expect(estado.updates).toHaveLength(1);
    const events = estado.rpcsDoServico.filter((r) => r.params.p_event_type === "contact.tag_added");
    expect(events).toHaveLength(1);
    expect(events[0]!.params).toMatchObject({
      p_entity_id: estado.contatos[0]!.id,
      p_payload: { added_tags: ["vip"], tags: ["cliente", "vip"] },
    });
  });

  it("prefers the phone inserted earlier in the batch over another contact's email", async () => {
    const estado = estadoNovo([contato(EXISTENTE, { email_normalized: "bia@example.com" })]);
    banco(estado);

    await importar([`Ana,${PHONE},,cliente`, `Ana,${PHONE},bia@example.com,vip`], {
      cabecalho: "nome,telefone,email,tags",
      acrescentar: true,
    });

    expect(estado.contatos.map((c) => c.tags)).toEqual([[], ["cliente", "vip"]]);
  });

  it("still skips repeated rows for new contacts when the option is off", async () => {
    const estado = estadoNovo();
    banco(estado);

    const { data } = await importar([`Ana,${PHONE},cliente`, `Ana,${PHONE},vip`]);

    expect(data).toEqual({ total_linhas: 2, imported: 1, skipped_duplicates: 1, errors: [] });
    expect(estado.contatos.map((c) => c.tags)).toEqual([["cliente"]]);
    expect(estado.updates).toHaveLength(0);
  });

  it("etiqueta repetida na planilha não duplica no contato", async () => {
    const estado = estadoNovo([contato(EXISTENTE, { phone_number: PHONE, tags: ["cliente"] })]);
    banco(estado);

    const { data } = await importar([`Ana,${PHONE},cliente;cliente;interessado`], {
      acrescentar: true,
    });

    expect(data).toMatchObject({ tagged_existing: 1, tags_added: 1 });
    expect(estado.contatos[0]!.tags).toEqual(["cliente", "interessado"]);
  });

  it("contato de outra organização NUNCA é tocado: a linha entra como contato novo desta org", async () => {
    const estado = estadoNovo([
      contato(ALHEIO, {
        organization_id: OUTRA_ORG,
        phone_number: PHONE,
        tags: ["base-do-vizinho"],
      }),
    ]);
    banco(estado);

    const { data } = await importar([`Ana,${PHONE},interessado`], { acrescentar: true });

    expect(data).toEqual({
      total_linhas: 1,
      imported: 1,
      skipped_duplicates: 0,
      tagged_existing: 0,
      tags_added: 0,
      errors: [],
    });
    const alheio = estado.contatos.find((c) => c.id === ALHEIO)!;
    expect(alheio.tags).toEqual(["base-do-vizinho"]);
    expect(estado.updates.every((u) => u.filtros.some(([c, v]) => c === "organization_id" && v === ORG))).toBe(
      true,
    );
    expect(estado.updates.some((u) => u.filtros.some(([c, v]) => c === "id" && v === ALHEIO))).toBe(
      false,
    );
  });

  it("duas linhas do MESMO contato não recontam a etiqueta que o lote acabou de somar", async () => {
    const estado = estadoNovo([contato(EXISTENTE, { phone_number: PHONE, tags: [] })]);
    banco(estado);

    const { data } = await importar(
      [`Ana,${PHONE},interessado`, `Ana,${PHONE},interessado`],
      { acrescentar: true },
    );

    expect(data).toMatchObject({ tagged_existing: 1, tags_added: 1, skipped_duplicates: 1 });
    expect(estado.updates).toHaveLength(1);
  });

  it("aceita `on` e `1`, as grafias de checkbox e de formulário simples", async () => {
    for (const valor of ["on", "1"]) {
      const estado = estadoNovo([contato(EXISTENTE, { phone_number: PHONE, tags: [] })]);
      banco(estado);
      const { data } = await importar([`Ana,${PHONE},interessado`], {
        acrescentar: true,
        valorDoCampo: valor,
      });
      expect(data).toMatchObject({ tagged_existing: 1 });
    }
  });
});

describe("#5296 — a gravação repete a condição da leitura", () => {
  it("contato anonimizado depois da leitura: o UPDATE não toca a ficha, sem novidade e sem evento", async () => {
    // A leitura viu a ficha viva com ["cliente"]; entre ela e a gravação, a ficha foi anonimizada.
    const estado = estadoNovo([
      contato(EXISTENTE, { phone_number: PHONE, tags: ["cliente"], is_anonymized: true }),
    ]);
    banco(estado);

    const resultado = await acrescentarEtiquetasAoContato(await createClient(), {
      organizationId: ORG,
      contatoId: EXISTENTE,
      tagsAtuais: ["cliente"],
      etiquetas: ["interessado"],
      requestId: "req-1",
    });

    expect(resultado).toEqual({ tipo: "sem_novidade" });
    expect(estado.contatos[0]!.tags).toEqual(["cliente"]);
    expect(
      estado.updates[0]?.filtros.some(([c, v]) => c === "is_anonymized" && v === false),
    ).toBe(true);
    expect(
      [...estado.rpcs, ...estado.rpcsDoServico].some(
        (r) => r.params.p_event_type === "contact.tag_added",
      ),
    ).toBe(false);
  });
});
