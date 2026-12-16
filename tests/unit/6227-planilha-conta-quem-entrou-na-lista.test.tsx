/**
 * #6227 — A PLANILHA CONTA QUEM REALMENTE ENTROU NA LISTA.
 *
 * Quando um contato que JÁ existia ganha a etiqueta da leva (#5649) pela opção
 * "Acrescentar etiquetas aos contatos que já existem" (#5296), a rota o grava
 * com a etiqueta certa, mas o resumo da Nova campanha dizia
 * "0 contatos desta planilha entraram nesta lista": o diálogo só encaminhava
 * `imported` e `skipped_duplicates`, e o existente etiquetado não está em
 * nenhum dos dois.
 *
 * Aqui o multipart sai do diálogo de VERDADE, atravessa a rota de VERDADE
 * (só auth/banco/auditoria são dublês) e o resumo é o da tela Nova campanha.
 * O contador novo precisa contar quem RECEBEU a etiqueta específica da lista
 * (incluindo contatos novos), uma vez por pessoa mesmo com linhas repetidas, e
 * a consulta de audiência precisa achar a ficha pela etiqueta.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { File as ArquivoDoNode } from "node:buffer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

import { NovaCampanha } from "@/app/app/campaigns/new/_client";
import { POST } from "@/app/api/v1/contacts/import/route";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { FILTRO_VAZIO } from "@/lib/campanhas/audiencia";
import { buscarCandidatos } from "@/lib/campanhas/consulta-de-audiencia";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/hooks/campanhas/useCampanhas", async (load) => ({
  ...(await load<Record<string, unknown>>()),
  useCriarCampanha: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useModelosDaCampanha: () => ({ data: { modo: "text", modelos: [] }, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: [], isLoading: false }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
vi.mock("@/components/campaigns/ArquivoDaCampanha", () => ({ ArquivoDaCampanha: () => null }));
vi.mock("@/components/variaveis/SeletorDeVariavel", () => ({ SeletorDeVariavel: () => null }));
vi.mock("@/components/variaveis/PreviaComValores", () => ({ PreviaComValores: () => null }));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const CONTATO_EXISTENTE = "aaaaaaaa-1111-4111-8111-111111111111";

interface LinhaDoTeste {
  id: string;
  organization_id: string;
  name: string | null;
  email: string | null;
  email_normalized: string | null;
  phone_number: string | null;
  tags: string[];
  is_merged_into: string | null;
  is_anonymized: boolean;
  updated_at: string;
  kind: string;
  created_at: string;
  [campo: string]: unknown;
}

interface Estado {
  contatos: LinhaDoTeste[];
  updates: number;
  rpcs: Array<{ nome: string; params: Record<string, unknown> }>;
  rpcsAdmin: Array<{ nome: string; params: Record<string, unknown> }>;
  versao: number;
}

function contato(extra: Partial<LinhaDoTeste> = {}): LinhaDoTeste {
  return {
    id: CONTATO_EXISTENTE,
    organization_id: ORG,
    name: "Ana",
    email: "ana@example.com",
    email_normalized: "ana@example.com",
    phone_number: null,
    tags: [],
    is_merged_into: null,
    is_anonymized: false,
    updated_at: "v1",
    kind: "person",
    created_at: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function estadoNovo(contatos: LinhaDoTeste[] = []): Estado {
  return { contatos, updates: 0, rpcs: [], rpcsAdmin: [], versao: 1 };
}

/**
 * Dublê de banco com PREDICADO: os filtros encadeados (`eq`, `is`, `in`,
 * `not`) são aplicados de verdade, como o PostgREST faria. As leituras em lote
 * da rota devolvem só as colunas que ela pediu.
 */
function montarBanco(estado: Estado) {
  const from = vi.fn((tabela: string) => {
    if (tabela === "organizations") {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: { country: null }, error: null }),
      };
      return q;
    }
    if (tabela === "contact_phones") {
      const q = {
        select: () => q,
        eq: () => q,
        in: async () => ({ data: [], error: null }),
      };
      return q;
    }
    if (tabela !== "contacts") throw new Error(`tabela inesperada no dublê: ${tabela}`);

    const filtros: Array<[string, unknown]> = [];
    const filtrosIn: Array<[string, unknown[]]> = [];
    let patch: Record<string, unknown> | null = null;
    let inserido: LinhaDoTeste | null = null;
    let colunas = "";
    const casa = (linha: Record<string, unknown>) =>
      filtros.every(([coluna, valor]) => linha[coluna] === valor) &&
      filtrosIn.every(([coluna, valores]) => valores.includes(linha[coluna]));

    const q = {
      select: (selecao?: string) => {
        colunas = selecao ?? "";
        return q;
      },
      insert: (linha: Record<string, unknown>) => {
        const tags = Array.isArray(linha.tags) ? [...(linha.tags as string[])] : [];
        const criado = {
          id: `contato-${estado.contatos.length + 1}`,
          organization_id: ORG,
          name: typeof linha.name === "string" ? linha.name : null,
          email: typeof linha.email === "string" ? linha.email : null,
          email_normalized: typeof linha.email === "string" ? linha.email.toLowerCase() : null,
          phone_number: typeof linha.phone_number === "string" ? linha.phone_number : null,
          tags,
          is_merged_into: null,
          is_anonymized: false,
          updated_at: `v${++estado.versao}`,
          kind: "person",
          created_at: "2026-01-01T00:00:00.000Z",
        };
        estado.contatos.push(criado);
        inserido = criado;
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
      not: (coluna: string, _operador: string, valor: unknown) => {
        if (valor !== null) filtros.push([coluna, valor]);
        return q;
      },
      in: (coluna: string, valores: unknown[]) => {
        filtrosIn.push([coluna, valores]);
        return q;
      },
      maybeSingle: async () => ({ data: estado.contatos.find(casa) ?? null, error: null }),
      single: async () => {
        if (inserido) {
          const criado = inserido;
          inserido = null;
          return {
            data: {
              id: criado.id,
              display_name: criado.name,
              phone_number: criado.phone_number,
            },
            error: null,
          };
        }
        return { data: estado.contatos.find(casa) ?? null, error: null };
      },
      then: (comOk: (valor: unknown) => unknown, comErro: (erro: unknown) => unknown) => {
        return (async () => {
          if (patch) {
            const alvos = estado.contatos.filter(casa);
            estado.updates += 1;
            for (const linha of alvos) {
              Object.assign(linha, patch);
              linha.updated_at = `v${++estado.versao}`;
            }
            return {
              data: alvos.map((linha) => ({ id: linha.id, updated_at: linha.updated_at })),
              error: null,
            };
          }
          const alvos = estado.contatos.filter(casa);
          if (colunas.includes("email_normalized")) {
            return {
              data: alvos.map((linha) => ({
                id: linha.id,
                email_normalized: linha.email_normalized,
              })),
              error: null,
            };
          }
          if (colunas.includes("tags")) {
            return {
              data: alvos.map((linha) => ({
                id: linha.id,
                tags: linha.tags,
                updated_at: linha.updated_at,
              })),
              error: null,
            };
          }
          if (colunas.includes("phone_number")) {
            return {
              data: alvos.map((linha) => ({
                id: linha.id,
                phone_number: linha.phone_number,
              })),
              error: null,
            };
          }
          return { data: alvos, error: null };
        })().then(comOk, comErro);
      },
    };
    return q;
  });

  vi.mocked(createClient).mockResolvedValue({
    from,
    rpc: async (nome: string, params: Record<string, unknown>) => {
      estado.rpcs.push({ nome, params });
      return { data: null, error: null };
    },
  } as never);
  vi.mocked(createAdminClient).mockReturnValue({
    rpc: async (nome: string, params: Record<string, unknown>) => {
      estado.rpcsAdmin.push({ nome, params });
      return { data: null, error: null };
    },
  } as never);
}

/** PostgREST falso só para a consulta de audiência: filtro por `overlaps(tags)`. */
function adminDaAudiencia(estado: Estado): SupabaseClient {
  return {
    from(tabela: string) {
      if (tabela !== "contacts") throw new Error(`tabela inesperada na audiência: ${tabela}`);
      const filtros: Array<[string, unknown]> = [];
      let etiquetasDoFiltro: string[] | null = null;
      let comCursor = false;
      const q = {
        select: () => q,
        eq: (coluna: string, valor: unknown) => {
          filtros.push([coluna, valor]);
          return q;
        },
        is: (coluna: string, valor: unknown) => {
          filtros.push([coluna, valor]);
          return q;
        },
        order: () => q,
        limit: () => q,
        overlaps: (coluna: string, valores: string[]) => {
          expect(coluna).toBe("tags");
          etiquetasDoFiltro = valores;
          return q;
        },
        not: () => q,
        or: () => {
          comCursor = true;
          return q;
        },
        then: (comOk: (valor: unknown) => unknown, comErro: (erro: unknown) => unknown) =>
          Promise.resolve({
            data: comCursor
              ? []
              : estado.contatos
                  .filter((linha) => filtros.every(([coluna, valor]) => linha[coluna] === valor))
                  .filter(
                    (linha) =>
                      etiquetasDoFiltro === null ||
                      (linha.tags ?? []).some((tag) => etiquetasDoFiltro!.includes(tag)),
                  )
                  .map((linha) => ({
                    id: linha.id,
                    created_at: linha.created_at,
                    name: linha.name,
                    display_name: null,
                    phone_number: linha.phone_number,
                    email: linha.email,
                    is_blocked: false,
                    is_personal: false,
                    is_anonymized: false,
                    consent: null,
                  })),
            error: null,
          }).then(comOk, comErro),
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

/**
 * Serializa o FormData do diálogo como multipart de verdade (boundary,
 * Content-Disposition e bytes do arquivo), como o navegador enviaria. O
 * `fetch` falso entrega esses bytes à rota real; o `File` global é trocado pelo
 * do Node só durante a rota porque o jsdom usa outra classe de `File`.
 */
async function multipartDe(form: FormData): Promise<{ bytes: Uint8Array; contentType: string }> {
  const boundary = "----leia6227";
  const codificador = new TextEncoder();
  const partes: Uint8Array[] = [];
  for (const [nome, valor] of form.entries()) {
    if (typeof valor === "string") {
      partes.push(
        codificador.encode(
          `--${boundary}\r\nContent-Disposition: form-data; name="${nome}"\r\n\r\n${valor}\r\n`,
        ),
      );
      continue;
    }
    const arquivo = valor as File;
    const conteudo = new Uint8Array(await arquivo.arrayBuffer());
    partes.push(
      codificador.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${nome}"; filename="${arquivo.name}"\r\nContent-Type: ${arquivo.type || "application/octet-stream"}\r\n\r\n`,
      ),
    );
    partes.push(conteudo);
    partes.push(codificador.encode("\r\n"));
  }
  partes.push(codificador.encode(`--${boundary}--\r\n`));
  const total = partes.reduce((soma, parte) => soma + parte.byteLength, 0);
  const bytes = new Uint8Array(total);
  let posicao = 0;
  for (const parte of partes) {
    bytes.set(parte, posicao);
    posicao += parte.byteLength;
  }
  return { bytes, contentType: `multipart/form-data; boundary=${boundary}` };
}

async function chamarRota(form: FormData): Promise<Response> {
  const { bytes, contentType } = await multipartDe(form);
  const headers = new Headers();
  headers.set("content-type", contentType);
  headers.set("content-length", String(bytes.byteLength));
  const requisicao = {
    method: "POST",
    headers,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  } as unknown as NextRequest;
  const arquivoAntes = globalThis.File;
  globalThis.File = ArquivoDoNode as unknown as typeof File;
  try {
    return await POST(requisicao);
  } finally {
    globalThis.File = arquivoAntes;
  }
}

function formularioDe(
  planilha: string,
  etiqueta: string | null,
  acrescentar: boolean,
): FormData {
  const form = new FormData();
  form.set("file", new File([planilha], "contatos.csv", { type: "text/csv" }));
  if (etiqueta !== null) form.set("tag", etiqueta);
  if (acrescentar) form.set("acrescentar_etiquetas", "true");
  return form;
}

let levaUsada = "";
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  levaUsada = "";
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
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (_url, init) => {
    const form = init?.body as FormData;
    const tag = form.get("tag");
    if (typeof tag === "string") levaUsada = tag;
    return chamarRota(form);
  });
  vi.stubGlobal("fetch", fetchMock);
});

async function importarPelaTela(planilha: string, comAcrescentar: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <NovaCampanha />
    </QueryClientProvider>,
  );
  const usuario = userEvent.setup();
  await usuario.click(screen.getByRole("button", { name: "Carregar planilha CSV" }));
  await usuario.upload(
    screen.getByLabelText("Arquivo CSV"),
    new File([planilha], "contatos.csv", { type: "text/csv" }),
  );
  if (comAcrescentar) await usuario.click(screen.getByTestId("acrescentar-etiquetas"));
  await usuario.click(screen.getByRole("button", { name: "Importar" }));
  await screen.findByText("Concluir");
}

async function audienciaPelaLeva(estado: Estado): Promise<string[]> {
  const { candidatos } = await buscarCandidatos(adminDaAudiencia(estado), {
    organizationId: ORG,
    filtro: { ...FILTRO_VAZIO, com_alguma_tag: [levaUsada], limite: 100 },
    agora: new Date("2026-12-15T12:00:00.000Z"),
  });
  return candidatos.map((c) => c.contactId);
}

describe("#6227 — o resumo da campanha conta quem entrou na lista", () => {
  it("contato que já existia ganha a etiqueta da leva e o resumo mostra 1, não 0", async () => {
    const estado = estadoNovo([contato()]);
    montarBanco(estado);
    expect(audit).not.toHaveBeenCalled();

    await importarPelaTela("nome,email,tags\nAna,ana@example.com,\n", true);

    await waitFor(() =>
      expect(screen.getByTestId("resumo-da-planilha")).toHaveTextContent(
        "1 contatos desta planilha entraram nesta lista",
      ),
    );
    expect(screen.getByTestId("resumo-da-planilha")).not.toHaveTextContent(
      "0 contatos desta planilha entraram nesta lista",
    );
    expect(estado.contatos).toHaveLength(1);
    expect(estado.contatos[0]!.tags).toContain(levaUsada);
    expect(levaUsada).toMatch(/^planilha-\d{8}-[a-z0-9]{6}$/);
    expect(await audienciaPelaLeva(estado)).toEqual([CONTATO_EXISTENTE]);
  });

  it("duas linhas do mesmo e-mail com etiquetas diferentes contam UMA pessoa e guardam as duas etiquetas", async () => {
    const estado = estadoNovo([contato()]);
    montarBanco(estado);

    await importarPelaTela(
      "nome,email,tags\nAna,ana@example.com,vip\nAna,ana@example.com,fidelidade\n",
      true,
    );

    await waitFor(() =>
      expect(screen.getByTestId("resumo-da-planilha")).toHaveTextContent(
        "1 contatos desta planilha entraram nesta lista",
      ),
    );
    expect(estado.contatos).toHaveLength(1);
    expect(estado.contatos[0]!.tags).toEqual(
      expect.arrayContaining([levaUsada, "vip", "fidelidade"]),
    );
    expect(estado.contatos[0]!.tags).toHaveLength(3);
    expect(await audienciaPelaLeva(estado)).toEqual([CONTATO_EXISTENTE]);
  });

  it("contato novo repetido em duas linhas também conta uma pessoa só, com as duas etiquetas", async () => {
    const estado = estadoNovo();
    montarBanco(estado);

    await importarPelaTela(
      "nome,email,tags\nBia,bia@example.com,vip\nBia,bia@example.com,fidelidade\n",
      true,
    );

    await waitFor(() =>
      expect(screen.getByTestId("resumo-da-planilha")).toHaveTextContent(
        "1 contatos desta planilha entraram nesta lista",
      ),
    );
    expect(estado.contatos).toHaveLength(1);
    expect(estado.contatos[0]!.tags).toEqual(
      expect.arrayContaining([levaUsada, "vip", "fidelidade"]),
    );
    expect(await audienciaPelaLeva(estado)).toEqual([estado.contatos[0]!.id]);
  });
});

describe("#6227 — a rota só conta quem recebeu a etiqueta da lista", () => {
  const LEVA = "planilha-20261215-abc123";

  async function importarNaRota(
    estado: Estado,
    planilha: string,
    opcoes: { etiqueta: string | null; acrescentar: boolean },
  ): Promise<Record<string, unknown>> {
    montarBanco(estado);
    const resposta = await chamarRota(
      formularioDe(planilha, opcoes.etiqueta, opcoes.acrescentar),
    );
    const corpo = (await resposta.json()) as { data: Record<string, unknown> };
    return corpo.data;
  }

  it("contato que já estava na lista e só ganha outra etiqueta não conta como novo membro", async () => {
    const estado = estadoNovo([contato({ tags: [LEVA] })]);

    const data = await importarNaRota(estado, "nome,email,tags\nAna,ana@example.com,vip\n", {
      etiqueta: LEVA,
      acrescentar: true,
    });

    expect(data).toEqual({
      total_linhas: 1,
      imported: 0,
      skipped_duplicates: 0,
      tagged_existing: 1,
      tags_added: 1,
      added_to_list: 0,
      errors: [],
    });
    expect(estado.contatos[0]!.tags).toEqual([LEVA, "vip"]);
  });

  it("reimportar a mesma lista conta 0 membros novos na segunda vez", async () => {
    const estado = estadoNovo([contato()]);
    const planilha = "nome,email,tags\nAna,ana@example.com,\n";

    const primeira = await importarNaRota(estado, planilha, {
      etiqueta: LEVA,
      acrescentar: true,
    });
    expect(primeira).toMatchObject({
      imported: 0,
      tagged_existing: 1,
      added_to_list: 1,
    });

    const segunda = await importarNaRota(estado, planilha, {
      etiqueta: LEVA,
      acrescentar: true,
    });
    expect(segunda).toEqual({
      total_linhas: 1,
      imported: 0,
      skipped_duplicates: 1,
      tagged_existing: 0,
      tags_added: 0,
      added_to_list: 0,
      errors: [],
    });
    expect(estado.contatos[0]!.tags).toEqual([LEVA]);
  });

  it("sem etiqueta da leva no multipart, a resposta mantém o formato de antes", async () => {
    const estado = estadoNovo();

    const data = await importarNaRota(estado, "nome,email,tags\nAna,ana@example.com,vip\n", {
      etiqueta: null,
      acrescentar: false,
    });

    expect(data).toEqual({
      total_linhas: 1,
      imported: 1,
      skipped_duplicates: 0,
      errors: [],
    });
  });
});
