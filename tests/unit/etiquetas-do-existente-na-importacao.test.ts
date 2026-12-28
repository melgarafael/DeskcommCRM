// @vitest-environment node
/**
 * #6288 — duas importações CSV do MESMO contato existente não podem se apagar.
 *
 * O defeito: cada requisição lê as etiquetas do contato uma vez, calcula a
 * união no aplicativo e grava a lista inteira. Se A lê `["old"]`, B completa
 * primeiro gravando `["old", "return"]` e A grava depois `["old", "expo"]`, a
 * última escrita apaga a etiqueta de B — e os dois recibos dizem
 * `tags_added=1`. A gravação precisa reconferir a versão lida e refazer a
 * união sobre a linha vigente quando outra requisição chegou antes.
 *
 * O dublê é o mesmo dos testes irmãos (#5296), com duas diferenças para
 * representar a corrida de verdade: cada leitura devolve uma CÓPIA (snapshot)
 * e cada UPDATE avança `updated_at`, como o gatilho `trg_contacts_updated_at`.
 * Assim a requisição atrasada tenta gravar com a versão antiga e o banco só
 * aceita o UPDATE depois de reler a linha atual.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";

import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { POST } from "@/app/api/v1/contacts/import/route";
import { acrescentarEtiquetasAoContato } from "@/app/api/v1/contacts/import/etiquetas-do-existente";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const EXISTENTE = "aaaaaaaa-1111-4111-8111-111111111111";

interface Linha {
  id: string;
  organization_id: string;
  phone_number: string | null;
  email_normalized: string | null;
  tags: string[] | null;
  is_merged_into: string | null;
  is_anonymized: boolean;
  updated_at: string;
  [k: string]: unknown;
}

interface Estado {
  contatos: Linha[];
  updates: Array<{ filtros: Array<[string, unknown]>; patch: Record<string, unknown> }>;
  rpcs: Array<{ nome: string; params: Record<string, unknown> }>;
  rpcsDoServico: Array<{ nome: string; params: Record<string, unknown> }>;
  versao: number;
}

function copia<T>(valor: T): T {
  return structuredClone(valor);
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
    updated_at: "versao-1",
    ...extra,
  };
}

function estadoNovo(contatos: Linha[] = []): Estado {
  return { contatos, updates: [], rpcs: [], rpcsDoServico: [], versao: 1 };
}

interface OpcoesDoBanco {
  /** Chamado quando a leitura em lote das etiquetas termina de tirar o snapshot. */
  aoLerLoteDeTags?: () => Promise<void>;
}

/**
 * Dublê com predicado e snapshot: `select` devolve cópia, `update` aplica o
 * patch na linha viva e avança `updated_at`, como o gatilho do banco.
 */
function banco(estado: Estado, opcoes: OpcoesDoBanco = {}) {
  function builder(tabela: string) {
    const filtros: Array<[string, unknown]> = [];
    const filtrosIn: Array<[string, unknown[]]> = [];
    let selecao = "";
    let patch: Record<string, unknown> | null = null;
    let inserido: Linha | null = null;
    const linhas = () =>
      tabela === "contacts" ? estado.contatos : ([] as Array<Record<string, unknown>>);
    const casa = (l: Record<string, unknown>) =>
      filtros.every(([c, v]) => l[c] === v) && filtrosIn.every(([c, vs]) => vs.includes(l[c]));

    const q = {
      select: (colunas?: string) => {
        selecao = colunas ?? "*";
        return q;
      },
      insert: (linha: Record<string, unknown>) => {
        inserido = contato(`contato-${estado.contatos.length + 1}`, {
          ...linha,
          email_normalized: typeof linha.email === "string" ? linha.email.toLowerCase() : null,
          updated_at: `versao-${++estado.versao}`,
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
        const achado = linhas().find(casa);
        return { data: achado ? copia(achado) : null, error: null };
      },
      single: async () => {
        if (inserido) {
          const criado = copia(inserido);
          inserido = null;
          return { data: criado, error: null };
        }
        const achado = linhas().find(casa);
        return { data: achado ? copia(achado) : null, error: null };
      },
      then: (comOk: (v: unknown) => unknown, comErro: (e: unknown) => unknown) => {
        return (async () => {
          if (patch) {
            estado.updates.push({ filtros: [...filtros], patch });
            const alvos = linhas().filter(casa);
            for (const linha of alvos) {
              Object.assign(linha, patch);
              linha.updated_at = `versao-${++estado.versao}`;
            }
            return {
              data: alvos.map((l) => ({ id: l.id, updated_at: l.updated_at })),
              error: null,
            };
          }
          const alvos = linhas().filter(casa).map(copia);
          const leituraEmLoteDeTags =
            tabela === "contacts" &&
            selecao.includes("tags") &&
            filtrosIn.some(([coluna]) => coluna === "id");
          if (leituraEmLoteDeTags && opcoes.aoLerLoteDeTags) await opcoes.aoLerLoteDeTags();
          return { data: alvos, error: null };
        })().then(comOk, comErro);
      },
    };
    return q;
  }

  return {
    from: builder,
    rpc: async (nome: string, params: Record<string, unknown>) => {
      estado.rpcs.push({ nome, params });
      return { data: null, error: null };
    },
  };
}

function instalarClientes(...clientes: unknown[]) {
  const fila = [...clientes];
  vi.mocked(createClient).mockImplementation(async () => fila.shift() as never);
}

function instalarAdmin(estado: Estado) {
  vi.mocked(createAdminClient).mockReturnValue({
    rpc: async (nome: string, params: Record<string, unknown>) => {
      estado.rpcsDoServico.push({ nome, params });
      return { data: null, error: null };
    },
  } as never);
}

async function importar(
  linhas: string[],
): Promise<{ status: number; data: Record<string, unknown> }> {
  const form = new FormData();
  form.set(
    "file",
    new File([[`nome,email,tags`, ...linhas].join("\n")], "contatos.csv", { type: "text/csv" }),
  );
  form.set("acrescentar_etiquetas", "true");
  const resposta = await POST(
    await pedidoComTamanho("http://localhost/api/v1/contacts/import", {
      method: "POST",
      body: form,
    }),
  );
  const corpo = (await resposta.json()) as { data: Record<string, unknown> };
  return { status: resposta.status, data: corpo.data };
}

function sinal(): { promise: Promise<void>; resolver: () => void } {
  let resolver!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolver = resolve;
  });
  return { promise, resolver };
}

/**
 * Roda as duas importações com a requisição ATRASADA lendo primeiro e só
 * gravando depois que a ADIANTADA completar. `tagAtrasada` é a etiqueta de A.
 */
async function corridaComAtrazo(
  tagAtrasada: string,
  tagAdiantada: string,
): Promise<{
  estado: Estado;
  atrasada: { status: number; data: Record<string, unknown> };
  adiantada: { status: number; data: Record<string, unknown> };
}> {
  const estado = estadoNovo([
    contato(EXISTENTE, { email_normalized: "ana@example.com", tags: ["old"] }),
  ]);
  instalarAdmin(estado);
  const leituraFeita = sinal();
  const liberarAtrasada = sinal();
  const clienteAtrasado = banco(estado, {
    aoLerLoteDeTags: async () => {
      leituraFeita.resolver();
      await liberarAtrasada.promise;
    },
  });
  const clienteAdiantado = banco(estado);
  instalarClientes(clienteAtrasado, clienteAdiantado);

  const promessaAtrasada = importar([`Ana,ana@example.com,${tagAtrasada}`]);
  await leituraFeita.promise;
  const adiantada = await importar([`Ana,ana@example.com,${tagAdiantada}`]);
  liberarAtrasada.resolver();
  const atrasada = await promessaAtrasada;
  return { estado, atrasada, adiantada };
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

describe("#6288 — importações concorrentes não apagam a etiqueta uma da outra", () => {
  it.each([
    ["expo", "return", "A lê primeiro e grava depois de B"],
    ["return", "expo", "B lê primeiro e grava depois de A"],
  ])(
    "%s e %s: %s — as duas etiquetas sobrevivem e os dois recibos batem",
    async (tagAtrasada, tagAdiantada) => {
      const { estado, atrasada, adiantada } = await corridaComAtrazo(tagAtrasada, tagAdiantada);

      expect(atrasada.status).toBe(200);
      expect(adiantada.status).toBe(200);
      const recibo = {
        total_linhas: 1,
        imported: 0,
        skipped_duplicates: 0,
        tagged_existing: 1,
        tags_added: 1,
        errors: [],
      };
      expect(atrasada.data).toEqual(recibo);
      expect(adiantada.data).toEqual(recibo);
      expect(estado.contatos).toHaveLength(1);
      expect([...(estado.contatos[0]!.tags ?? [])].sort()).toEqual(["expo", "old", "return"]);

      const eventos = estado.rpcsDoServico.filter(
        (r) => r.nome === "emit_event" && r.params.p_event_type === "contact.tag_added",
      );
      const adicionadas = eventos.flatMap((e) => {
        const payload = e.params.p_payload as { added_tags?: string[] } | undefined;
        return payload?.added_tags ?? [];
      });
      expect(adicionadas.sort()).toEqual(["expo", "return"]);
    },
  );

  it("ficha mesclada entre a leitura e a gravação continua sem_novidade, sem gravar nem anunciar", async () => {
    const estado = estadoNovo([
      contato(EXISTENTE, {
        email_normalized: "ana@example.com",
        tags: ["old"],
        is_merged_into: "cccccccc-1111-4111-8111-111111111111",
      }),
    ]);
    instalarAdmin(estado);
    instalarClientes(banco(estado));

    const resultado = await acrescentarEtiquetasAoContato(await createClient(), {
      organizationId: ORG,
      contatoId: EXISTENTE,
      tagsAtuais: ["old"],
      atualizadoEm: "versao-1",
      etiquetas: ["expo"],
      requestId: "req-1",
    });

    expect(resultado).toEqual({ tipo: "sem_novidade" });
    expect(estado.contatos[0]!.tags).toEqual(["old"]);
    expect(estado.updates).toHaveLength(1);
    expect(estado.rpcsDoServico).toHaveLength(0);
  });

  it.each([
    ["na versão lida", "versao-1"],
    ["com a versão trocada no meio", "versao-0"],
  ])("por token, a ficha marcada como pessoal depois da leitura não ganha etiqueta (%s)", async (_, atualizadoEm) => {
    const gravar = async (semPessoal: boolean) => {
      const estado = estadoNovo([contato(EXISTENTE, { tags: ["old"], is_personal: true })]);
      instalarAdmin(estado);
      const resultado = await acrescentarEtiquetasAoContato(banco(estado) as never, {
        organizationId: ORG,
        contatoId: EXISTENTE,
        tagsAtuais: ["old"],
        atualizadoEm,
        etiquetas: ["expo"],
        requestId: "req-1",
        semPessoal,
      });
      return { tipo: resultado.tipo, tags: estado.contatos[0]!.tags, eventos: estado.rpcsDoServico.length, updates: estado.updates.length };
    };
    expect(await gravar(true)).toEqual({ tipo: "sem_novidade", tags: ["old"], eventos: 0, updates: 1 });
    expect(await gravar(false)).toMatchObject({ tipo: "acrescentado", tags: ["old", "expo"], eventos: 1 });
  });

  it("o mesmo e-mail repetido no lote continua somando a etiqueta uma vez só (regressão)", async () => {
    const estado = estadoNovo([
      contato(EXISTENTE, { email_normalized: "ana@example.com", tags: ["old"] }),
    ]);
    instalarAdmin(estado);
    instalarClientes(banco(estado));

    const { status, data } = await importar([
      "Ana,ana@example.com,expo",
      "Ana,ANA@example.com,expo",
    ]);

    expect(status).toBe(200);
    expect(data).toEqual({
      total_linhas: 2,
      imported: 0,
      skipped_duplicates: 1,
      tagged_existing: 1,
      tags_added: 1,
      errors: [],
    });
    expect(estado.contatos[0]!.tags).toEqual(["old", "expo"]);
    expect(estado.updates).toHaveLength(1);
    const eventos = estado.rpcsDoServico.filter(
      (r) => r.nome === "emit_event" && r.params.p_event_type === "contact.tag_added",
    );
    expect(eventos).toHaveLength(1);
    expect(eventos[0]!.params).toMatchObject({
      p_entity_id: EXISTENTE,
      p_payload: { added_tags: ["expo"], tags: ["old", "expo"] },
    });
  });
});
