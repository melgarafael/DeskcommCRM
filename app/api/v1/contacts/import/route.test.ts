// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { hashCpf } from "@/lib/contacts/cpf";
import { requireSupportWrite } from "@/lib/impersonate/support";
import type { PerfilDoPais } from "@/lib/legal/perfil-do-pais";
import { PERFIS_DO_PAIS } from "@/lib/legal/perfil-do-pais";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { POST } from "./route";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";
const PHONE = "+5511999998888";

interface Resumo {
  total_linhas: number;
  imported: number;
  skipped_duplicates: number;
  tagged_existing?: number;
  tags_added?: number;
  entraram_na_lista?: number;
  errors: Array<{ linha: number; motivo: string }>;
}

/**
 * O gateway da VPS (Kong 2.8.1) responde 414 "URI too long" acima de 8.192 B de
 * URL. O dublê mede o `in.(…)` como o postgrest-js o codifica e devolve o mesmo
 * erro — é o que tornava a planilha de 500 linhas um 500 (prova do PR #5617).
 */
const TETO_DE_URL = 8192;
function urlLongaDemais(valores: readonly string[]): boolean {
  return encodeURIComponent(`in.(${valores.join(",")})`).length > TETO_DE_URL;
}
const URI_TOO_LONG = { data: null, error: { message: "URI too long" } };

/** Só as fronteiras externas são dubladas; multipart, CSV e schemas são reais. */
function banco(opcoes: {
  existentes?: Array<{
    id?: string;
    tags?: string[];
    phone_number?: string;
    email_normalized?: string;
    organization_id?: string;
    is_merged_into?: string | null;
  }>;
  falhas?: Array<{ code: string; message: string } | null>;
  failLookup?: "phone_number" | "contact_phones" | "email_normalized" | "id";
  /** O país declarado pela organização; ausente/`null` é o Brasil. */
  pais?: string | null;
  /** A RPC `encrypt_cpf` não responde — banco sem a migration 0597 ou sem a chave. */
  cifraIndisponivel?: boolean;
} = {}) {
  const tentativas: Record<string, unknown>[] = [];
  const lookupFailure = { data: null, error: { message: "Simulated database error" } };
  // `encrypt_cpf` (migration 0597) devolve o ciphertext; sem ele,
  // `camposCpfParaGravar` grava a linha SEM CPF. `cifraIndisponivel` encena o
  // banco em que a RPC ainda não existe ou a chave não foi semeada (#2522).
  const rpc = vi.fn(async (nome: string) => {
    if (nome !== "encrypt_cpf") return { error: null };
    if (opcoes.cifraIndisponivel) return { error: { message: "encrypt_cpf RPC unavailable" } };
    return { data: new Uint8Array([1, 2, 3]), error: null };
  });
  const from = vi.fn((tabela: string) => {
    // A régua do documento vem do PAÍS da organização (issue #1033): a rota lê a
    // organização UMA vez, na entrada. O dublê libera só essa leitura e segue
    // fechando a porta para qualquer outra tabela.
    if (tabela === "organizations") {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn(async () => ({ data: { country: opcoes.pais ?? null }, error: null })),
      };
    }
    // Spec 31 B1: a pré-checagem de telefone extra lê `contact_phones`. Sem
    // extra no banco do teste a lista volta vazia — o mesmo que a base antiga.
    if (tabela === "contact_phones") {
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn(async (_coluna: string, valores: string[]) => {
          if (opcoes.failLookup === "contact_phones") return lookupFailure;
          return urlLongaDemais(valores) ? URI_TOO_LONG : { data: [], error: null };
        }),
      };
    }
    expect(tabela).toBe("contacts");
    const consulta = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      not: vi.fn().mockReturnThis(),
      in: vi.fn(async (coluna: "phone_number" | "email_normalized" | "id", valores: string[]) => {
        if (urlLongaDemais(valores)) return URI_TOO_LONG;
        if (opcoes.failLookup === coluna) return lookupFailure;
        expect(consulta.eq).toHaveBeenCalledWith("organization_id", ORG);
        const filtroDeMescla = consulta.is.mock.calls.find(([campo]) => campo === "is_merged_into");
        return {
          data: (opcoes.existentes ?? []).filter((r) =>
            (r.organization_id ?? ORG) === ORG
            && valores.includes(r[coluna] ?? "")
            && (!filtroDeMescla || (r.is_merged_into ?? null) === filtroDeMescla[1]),
          ),
          error: null,
        };
      }),
      insert: vi.fn((linha: Record<string, unknown>) => {
        tentativas.push(linha);
        return consulta;
      }),
      // #6227 — o UPDATE da etiqueta no contato que já existia (#5296): o
      // `.select("id")` terminal devolve a ficha gravada, e a RPC de evento
      // sai pelo client de SERVIÇO (dublê à parte).
      update: vi.fn(() => ({
        eq: vi.fn().mockReturnThis(),
        is: vi.fn().mockReturnThis(),
        select: vi.fn(async () => ({ data: [{ id: "contato-atualizado" }], error: null })),
      })),
      single: vi.fn(async () => ({
        data: { id: `contato-${tentativas.length}` },
        error: opcoes.falhas?.[tentativas.length - 1] ?? null,
      })),
    };
    return consulta;
  });
  vi.mocked(createClient).mockResolvedValue({ from, rpc } as never);
  return { tentativas, rpc, from };
}

async function importar(
  linhas: string[],
  opcoes: { tag?: string; acrescentarEtiquetas?: boolean } = {},
): Promise<Resumo> {
  // A coluna `tags` só existe nos testes da leva/opção de etiqueta (#5296,
  // #6227): os demais mantêm o cabeçalho de três colunas de sempre.
  const cabecalho = opcoes.tag !== undefined || opcoes.acrescentarEtiquetas
    ? "nome,telefone,email,tags"
    : "nome,telefone,email";
  const form = new FormData();
  form.set("file", new File(
    [[cabecalho, ...linhas].join("\n")],
    "contatos.csv",
    { type: "text/csv" },
  ));
  if (opcoes.tag) form.set("tag", opcoes.tag);
  if (opcoes.acrescentarEtiquetas) form.set("acrescentar_etiquetas", "true");
  const resposta = await POST(await pedidoComTamanho("http://localhost/api/v1/contacts/import", {
    method: "POST",
    body: form,
  }));
  expect(resposta.status).toBe(200);
  const { data } = await resposta.json() as { data: Resumo };
  return data;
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

describe("contact lookup failures before import", () => {
  it.each(["phone_number", "contact_phones", "email_normalized", "id"] as const)(
    "stops the entire batch before writing when the %s lookup fails",
    async (failLookup) => {
      const db = banco({
        failLookup,
        existentes: [{ id: "existing", email_normalized: "ana@example.com" }],
      });
      const form = new FormData();
      const csv = [
        "nome,telefone,email,tags",
        `New,${PHONE},,vip`,
        "Ana,,ana@example.com,vip",
      ].join("\n");
      form.set("file", new File([csv], "contacts.csv", { type: "text/csv" }));
      if (failLookup === "id") form.set("acrescentar_etiquetas", "true");

      const response = await POST(await pedidoComTamanho("http://localhost/api/v1/contacts/import", {
        method: "POST",
        body: form,
      }));

      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ error: { code: "internal_error" } });
      expect(db.tentativas).toHaveLength(0);
      expect(db.rpc).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    },
  );
});

describe("POST /api/v1/contacts/import — desfecho por linha", () => {
  it("rejects an unclosed field before inserting any contacts", async () => {
    const db = banco();
    const form = new FormData();
    const csv = 'nome,telefone,obs\nAna,11999990001,ok\nBia,11999990002,"texto\nLeo,11999990003,ok';
    form.set("file", new File([csv], "contacts.csv", { type: "text/csv" }));
    const response = await POST(await pedidoComTamanho("http://localhost/api/v1/contacts/import", {
      method: "POST",
      body: form,
    }));

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "validation_failed" } });
    expect(db.tentativas).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([
    { caso: "telefone", linhas: [`Ana,${PHONE},`, `Ana,${PHONE},`, `Ana,${PHONE},`] },
    { caso: "e-mail sem telefone e sem distinguir maiúsculas", linhas: [
      "Ana,,ana@example.com", "Ana,,ANA@example.com", "Ana,,ana@example.com",
    ] },
    { caso: "e-mail compartilhado por telefones diferentes", linhas: [
      `Ana,${PHONE},ana@example.com`, "Ana,+5521999998888,ana@example.com", "Ana,,ana@example.com",
    ] },
  ])("contabiliza todas as repetições por $caso sem repetir insert/evento", async ({ linhas }) => {
    const db = banco();
    const resumo = await importar(linhas);

    expect(resumo).toEqual({ total_linhas: 3, imported: 1, skipped_duplicates: 2, errors: [] });
    expect(db.tentativas).toHaveLength(1);
    expect(db.tentativas[0]).toMatchObject({
      organization_id: ORG, created_by_user_id: USER, source: "import_csv",
    });
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith("emit_event", expect.objectContaining({
      p_event_type: "contact.created", p_entity_id: "contato-1", p_organization_id: ORG,
    }));
    expect(audit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      action: "contacts.imported",
      organizationId: ORG,
      metadata: { actor_type: "user", total_linhas: 3, imported: 1, skipped_duplicates: 2, erros: 0 },
    }));
  });

  it("uma linha rejeitada pelo schema não impede a próxima com o mesmo telefone", async () => {
    const db = banco();
    const resumo = await importar([
      `Inválida,${PHONE},ana..silva@example.com`,
      `Corrigida,${PHONE},ana.silva@example.com`,
    ]);

    expect(resumo).toEqual({
      total_linhas: 2, imported: 1, skipped_duplicates: 0,
      errors: [{ linha: 2, motivo: expect.any(String) }],
    });
    expect(db.tentativas).toHaveLength(1);
    expect(db.tentativas[0]).toMatchObject({ name: "Corrigida", email: "ana.silva@example.com" });
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });

  it("linha em branco no meio não desloca o número da linha com erro", async () => {
    const db = banco();
    const resumo = await importar([
      `Ana,${PHONE},ana@example.com`,
      "",
      "Inválida,,ana..silva@example.com",
    ]);

    // Cabeçalho = 1, Ana = 2, em branco = 3: o erro está na linha 4 do arquivo.
    expect(resumo).toEqual({
      total_linhas: 2, imported: 1, skipped_duplicates: 0,
      errors: [{ linha: 4, motivo: expect.any(String) }],
    });
    expect(db.tentativas).toHaveLength(1);
  });

  it("continua após erro de gravação sem reservar o telefone da linha que falhou", async () => {
    const db = banco({ falhas: [{ code: "23514", message: "Falha de gravação" }, null] });
    const resumo = await importar([`Primeira,${PHONE},`, `Segunda,${PHONE},`]);

    expect(resumo).toEqual({
      total_linhas: 2, imported: 1, skipped_duplicates: 0,
      errors: [{ linha: 2, motivo: "Falha de gravação" }],
    });
    expect(db.tentativas).toHaveLength(2);
    expect(db.tentativas[1]).toMatchObject({ name: "Segunda", phone_number: PHONE });
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith("emit_event", expect.objectContaining({
      p_entity_id: "contato-2",
    }));
  });

  it("pular e-mail existente não reserva um telefone que ainda não foi importado", async () => {
    const db = banco({ existentes: [{ email_normalized: "existente@example.com" }] });
    const resumo = await importar([
      `Existente,${PHONE},existente@example.com`,
      `Nova,${PHONE},nova@example.com`,
    ]);

    expect(resumo).toEqual({ total_linhas: 2, imported: 1, skipped_duplicates: 1, errors: [] });
    expect(db.tentativas).toHaveLength(1);
    expect(db.tentativas[0]).toMatchObject({ name: "Nova", email: "nova@example.com" });
  });

  it("conta cada linha que repete um contato já presente no banco", async () => {
    const db = banco({ existentes: [{ phone_number: PHONE }] });
    const resumo = await importar([`Ana,${PHONE},`, `Ana,${PHONE},`]);

    expect(resumo).toEqual({ total_linhas: 2, imported: 0, skipped_duplicates: 2, errors: [] });
    expect(db.tentativas).toHaveLength(0);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("mantém o conflito de índice único como duplicado sem bloquear a próxima linha", async () => {
    const db = banco({ falhas: [{ code: "23505", message: "Conflito" }, null] });
    const resumo = await importar([`Ana,${PHONE},`, "Bia,+5521999998888,"]);

    expect(resumo).toEqual({ total_linhas: 2, imported: 1, skipped_duplicates: 1, errors: [] });
    expect(db.tentativas).toHaveLength(2);
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/v1/contacts/import — identificadores depois da mesclagem", () => {
  const PRINCIPAL = "33333333-3333-4333-8333-333333333333";
  const CASOS = [
    {
      campo: "telefone",
      linha: `Pessoa,${PHONE},`,
      identificador: { phone_number: PHONE },
      principal: { phone_number: "+5521999998888" },
    },
    {
      campo: "e-mail",
      linha: "Pessoa,,secundario@example.com",
      identificador: { email_normalized: "secundario@example.com" },
      principal: { email_normalized: "principal@example.com" },
    },
  ];

  it.each(CASOS)("importa $campo que ficou só na ficha absorvida", async ({ linha, identificador, principal }) => {
    // A fusão só preenche o que o principal não tem. Quando os dois já têm
    // valores diferentes, o secundário conserva o seu fora do índice único.
    const db = banco({ existentes: [
      { ...principal, is_merged_into: null },
      { ...identificador, is_merged_into: PRINCIPAL },
    ] });

    const resumo = await importar([linha]);

    expect(resumo).toEqual({ total_linhas: 1, imported: 1, skipped_duplicates: 0, errors: [] });
    expect(db.tentativas).toHaveLength(1);
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith("emit_event", expect.objectContaining({
      p_event_type: "contact.created", p_organization_id: ORG,
    }));
  });

  it.each(CASOS)("continua pulando $campo herdado por um contato ativo", async ({ linha, identificador }) => {
    const db = banco({ existentes: [
      { ...identificador, is_merged_into: null },
      { ...identificador, is_merged_into: PRINCIPAL },
    ] });

    const resumo = await importar([linha]);

    expect(resumo).toEqual({ total_linhas: 1, imported: 0, skipped_duplicates: 1, errors: [] });
    expect(db.tentativas).toHaveLength(0);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each(CASOS)("não reserva $campo de outra organização", async ({ linha, identificador }) => {
    const db = banco({ existentes: [{
      ...identificador,
      organization_id: "44444444-4444-4444-8444-444444444444",
      is_merged_into: null,
    }] });

    const resumo = await importar([linha]);

    expect(resumo).toEqual({ total_linhas: 1, imported: 1, skipped_duplicates: 0, errors: [] });
    expect(db.tentativas).toHaveLength(1);
    expect(db.tentativas[0]).toMatchObject({ organization_id: ORG });
  });
});

describe("POST /api/v1/contacts/import — a planilha segue o PAÍS da organização (issue #1033)", () => {
  /**
   * País sintético, e não um país de verdade: a issue #1033 proíbe publicar
   * citação de lei não revisada, e o registro é mutável justamente para o teste
   * provar o mecanismo sem publicar nada. Nada aqui é oferecido ao operador
   * (`paisesOferecidos` exige `revisada`), que é o ponto.
   */
  const PERFIL_DO_XISTAO: PerfilDoPais = {
    codigo: "XI",
    nome: "Xistão",
    // País sintético declara os SEUS rótulos de organização (#1946, item 4).
    empresa: { rotuloNomeLegal: "Razão do Xistão", rotuloNumero: "Registro do Xistão" },
    // País sintético declara os SEUS papéis legais (#2344).
    papel: { controlador: "Controlador do Xistão", encarregado: "Encarregado do Xistão" },
    telefoneExemplo: "+999000000000",
    documento: {
      rotulo: "Bilhete",
      exemplo: "123456789XI000",
      regra: "forma — 9 dígitos, 2 letras e 3 dígitos; não confere dígito verificador",
      mensagemInvalido: "Bilhete inválido",
      confereDigito: false,
      apelidosDoCabecalho: ["bilhete"],
      valida: (valor) => /^\d{9}[A-Z]{2}\d{3}$/.test(valor),
      normaliza: (valor) => valor.toUpperCase().replace(/[^0-9A-Z]/g, ""),
    },
    idioma: "xi-XI",
    fusoDoSugerido: "UTC",
    lei: { nome: "Lei do Xistão", numero: "Lei nº 1/2020", artigo: "Art. 5º", revisada: false },
    calendario: { feriados: [], rotulo: "feriados do Xistão" },
    padroesDePii: [],
  };

  beforeEach(() => {
    PERFIS_DO_PAIS.XI = PERFIL_DO_XISTAO;
  });

  afterEach(() => {
    delete PERFIS_DO_PAIS.XI;
  });

  async function importarCom(cabecalho: string, linhas: string[]) {
    const form = new FormData();
    form.set("file", new File(
      [[cabecalho, ...linhas].join("\n")],
      "contatos.csv",
      { type: "text/csv" },
    ));
    const resposta = await POST(await pedidoComTamanho("http://localhost/api/v1/contacts/import", {
      method: "POST",
      body: form,
    }));
    return { status: resposta.status, corpo: await resposta.json() as { data?: Resumo } };
  }

  it("aceita o cabeçalho do documento do país e grava o valor como o país normaliza", async () => {
    const db = banco({ pais: "XI" });
    const { status, corpo } = await importarCom("nome,telefone,bilhete", [`Ana,${PHONE},123456789xi000`]);

    expect(status).toBe(200);
    expect(corpo.data).toEqual({ total_linhas: 1, imported: 1, skipped_duplicates: 0, errors: [] });
    // O documento não é gravado em claro: o que prova o valor (e a normalização
    // do país) é o texto que vai à cifra e o hash dele, com o valor já em
    // maiúsculas e sem o que não é dígito nem letra. Este teste afirmava
    // `hashCpf("123456789XI000")`, que é o hash de `123456789000`: as letras
    // sumiam e o teste não via (#5285).
    expect(db.rpc).toHaveBeenCalledWith("encrypt_cpf", { p_plaintext: "123456789XI000" });
    expect(db.tentativas[0]).toMatchObject({
      cpf_hash: createHash("sha256").update("123456789XI000").digest("hex"),
    });
    expect(db.rpc).toHaveBeenCalledWith("emit_event", expect.objectContaining({
      p_payload: expect.objectContaining({ has_cpf: true }),
    }));
  });

  it("diz na mensagem a régua do país — sem prometer dígito verificado que não existe", async () => {
    const db = banco({ pais: "XI" });
    const { corpo } = await importarCom("nome,telefone,bilhete", [`Ana,${PHONE},123`]);

    expect(corpo.data).toEqual({
      total_linhas: 1,
      imported: 0,
      skipped_duplicates: 0,
      errors: [{ linha: 2, motivo: expect.stringContaining("Bilhete inválido") }],
    });
    expect(corpo.data?.errors[0]?.motivo).not.toContain("CPF");
    expect(db.tentativas).toHaveLength(0);
  });

  it("sem país declarado nada muda para quem já usa: o Brasil de sempre", async () => {
    const db = banco();
    const { corpo } = await importarCom("nome,telefone,cpf", [`Ana,${PHONE},111.111.111-11`]);

    expect(corpo.data?.errors[0]?.motivo).toContain("CPF inválido");
    expect(db.tentativas).toHaveLength(0);
  });
});

describe("POST /api/v1/contacts/import — o CPF grava os DOIS campos ou nenhum (#2522)", () => {
  /** CPF do próprio exemplo da issue: dígitos verificadores válidos. */
  const CPF = "529.982.247-25";

  async function importarCpf(linhas: string[]) {
    const form = new FormData();
    form.set("file", new File(
      [["nome,telefone,cpf", ...linhas].join("\n")],
      "contatos.csv",
      { type: "text/csv" },
    ));
    const resposta = await POST(await pedidoComTamanho("http://localhost/api/v1/contacts/import", {
      method: "POST",
      body: form,
    }));
    return { status: resposta.status, corpo: await resposta.json() as { data?: Resumo } };
  }

  it("com a RPC no schema a linha nasce com hash E ciphertext", async () => {
    const db = banco();
    const { status, corpo } = await importarCpf([`Ana,${PHONE},${CPF}`]);

    expect(status).toBe(200);
    expect(corpo.data).toEqual({ total_linhas: 1, imported: 1, skipped_duplicates: 0, errors: [] });
    expect(db.tentativas[0]).toMatchObject({
      cpf_hash: hashCpf(CPF),
      cpf_encrypted: expect.anything(),
    });
  });

  it("sem cifra disponível a linha é salva SEM CPF — nunca cpf_hash sozinho (#2522)", async () => {
    const db = banco({ cifraIndisponivel: true });
    const { status, corpo } = await importarCpf([`Ana,${PHONE},${CPF}`]);

    // O defeito reportado: a linha voltava em `errors` com
    // `violates check constraint "contacts_cpf_consistency"`. Agora ela entra.
    expect(status).toBe(200);
    expect(corpo.data).toEqual({ total_linhas: 1, imported: 1, skipped_duplicates: 0, errors: [] });
    // Os DOIS ausentes: é a paridade que o CHECK cobra.
    expect(db.tentativas[0]).not.toHaveProperty("cpf_hash");
    expect(db.tentativas[0]).not.toHaveProperty("cpf_encrypted");
  });
});

/**
 * #3718 — CRIAR CONTATO ABRE CONVERSA? ESTA PORTA NÃO, E ISSO É REGRA.
 *
 * A criação unitária (`POST /api/v1/contacts`) abre a conversa do contato novo.
 * A importação em lote não abre — a decisão é uma só e mora em
 * `lib/contacts/conversa-ao-criar.ts`, consultada aqui com a porta
 * `importacao_csv`. O que se mede: a consulta acontece e responde ANTES de
 * qualquer leitura, então a planilha cheia custa ZERO por este caminho. Se
 * alguém "consertar" a importação abrindo conversa para todos, este teste cai —
 * e cai junto o `expect(tabela).toBe("contacts")` do banco falso, que não
 * conhece `channel_sessions` de propósito.
 *
 * O preço que a regra evita, para ficar registrado no teste que o protege: até
 * 500 linhas por arquivo (`CSV_MAX_DATA_ROWS`), cada uma custaria 1–2 SELECT em
 * `channel_sessions` + RPC `fn_service_begin` (lock, leituras e INSERT em
 * `conversations`) — ~2.500 statements e 500 conversas `open` na caixa de
 * entrada.
 */
describe("POST /api/v1/contacts/import — não abre conversa para o lote (#3718)", () => {
  it("contato importado com telefone: nenhuma leitura de sessão e nenhuma abertura de conversa", async () => {
    const db = banco();

    const resumo = await importar([`Ana,${PHONE},`]);

    expect(resumo).toEqual({ total_linhas: 1, imported: 1, skipped_duplicates: 0, errors: [] });
    // O falso só conhece `organizations`, `contact_phones` e `contacts` — uma
    // consulta a `channel_sessions` estouraria dentro do `from`, aqui.
    const tabelas = db.from.mock.calls.map(([tabela]) => tabela);
    expect(tabelas).not.toContain("channel_sessions");
    // E nenhuma conversa é aberta: a única RPC do caminho é o `emit_event`.
    expect(db.rpc.mock.calls.map(([nome]) => nome)).toEqual(["emit_event"]);
  });

  it("a regra é a MESMA das duas portas: só a porta unitária responde que abre", async () => {
    const { abreConversaAoCriar } = await import("@/lib/contacts/conversa-ao-criar");

    expect(abreConversaAoCriar("importacao_csv")).toBe(false);
    expect(abreConversaAoCriar("manual")).toBe(true);
  });
});

describe("POST /api/v1/contacts/import — planilha no teto de linhas (#5617)", () => {
  it("500 linhas não estouram a URL: cada consulta vai em lotes, com a org e o filtro de mescla", async () => {
    // Celular BR de 13 dígitos: 2 grafias por número (com e sem o nono), ~1.000
    // valores num `.in()` único — ~19 KB de URL.
    const telefone = (i: number) => `+55119${80000000 + i}`;
    const linhas = Array.from({ length: 500 }, (_, i) => `Pessoa ${i},${telefone(i)},pessoa${i}@example.com`);
    const db = banco({
      existentes: [
        // Gravado SEM o nono dígito: só a variante o reencontra, e ela cai num lote do fim.
        { phone_number: "+5511" + String(80000000 + 450) }, // sem template: o prefixo de um template contaria como alvo existente na cerca do curso
        { email_normalized: "pessoa10@example.com" },
        // Outra organização com o mesmo número: o lote não pode atravessar o tenant.
        { phone_number: telefone(7), organization_id: "33333333-3333-4333-8333-333333333333" },
      ],
    });

    const resumo = await importar(linhas);

    expect(resumo).toEqual({ total_linhas: 500, imported: 498, skipped_duplicates: 2, errors: [] });
    type Consulta = { in?: { mock: { calls: unknown[][] } }; eq: unknown; is?: unknown };
    const consultas = db.from.mock.calls
      .map(([tabela], i) => ({ tabela, c: db.from.mock.results[i]!.value as Consulta }))
      .filter(({ c }) => (c.in?.mock.calls.length ?? 0) > 0);
    // telefones + e-mails + extras: mais de uma consulta por lista, nenhuma recusada.
    expect(consultas.length).toBeGreaterThan(3);
    for (const { tabela, c } of consultas) {
      expect(urlLongaDemais(c.in!.mock.calls[0]![1] as string[])).toBe(false);
      expect(c.eq).toHaveBeenCalledWith("organization_id", ORG);
      if (tabela === "contacts") expect(c.is).toHaveBeenCalledWith("is_merged_into", null);
    }
  });
});

describe("POST /api/v1/contacts/import — quem ENTROU na lista (#6227)", () => {
  // O resumo da tela Nova campanha dizia "0 contatos desta planilha entraram
  // nesta lista" para a leva que só etiquetou contatos que JÁ existiam — o
  // operador ia reimportar uma importação que funcionou. O campo novo conta
  // quem GANHOU a etiqueta da leva, novos e antigos, e a repetição da MESMA
  // planilha conta zero.
  const TAG = "leva-6227";

  beforeEach(() => {
    // O evento `contact.tag_added` sai pelo client de SERVIÇO (#5296).
    vi.mocked(createAdminClient).mockReturnValue({
      rpc: vi.fn(async () => ({ error: null })),
    } as never);
  });

  it("contato novo entra na lista; o que já existia e ganhou a etiqueta da leva também", async () => {
    const db = banco({
      existentes: [{ id: "contato-antigo", phone_number: "+5521999997777", tags: ["vip"] }],
    });
    const resumo = await importar(
      [`Bruno,${PHONE},,`, `Carla,+5521999997777,,vip`],
      { tag: TAG, acrescentarEtiquetas: true },
    );

    expect(resumo).toEqual({
      total_linhas: 2,
      imported: 1,
      skipped_duplicates: 0,
      tagged_existing: 1,
      tags_added: 1,
      entraram_na_lista: 2,
      errors: [],
    });
    expect(db.tentativas).toHaveLength(1);
  });

  it("repetir a MESMA planilha conta zero: a etiqueta da leva já estava em todos", async () => {
    banco({
      existentes: [{ id: "contato-antigo", phone_number: PHONE, tags: [TAG, "vip"] }],
    });
    const resumo = await importar([`Ana,${PHONE},,vip`], { tag: TAG, acrescentarEtiquetas: true });

    // "sem novidade": a ficha já tinha as duas etiquetas da planilha.
    expect(resumo).toEqual({
      total_linhas: 1,
      imported: 0,
      skipped_duplicates: 1,
      tagged_existing: 0,
      tags_added: 0,
      entraram_na_lista: 0,
      errors: [],
    });
  });

  it("quem já tinha a etiqueta da leva e recebeu OUTRA não entra de novo", async () => {
    banco({
      existentes: [{ id: "contato-antigo", email_normalized: "ana@example.com", tags: [TAG] }],
    });
    const resumo = await importar(
      ["Ana,,ana@example.com,fidelidade"],
      { tag: TAG, acrescentarEtiquetas: true },
    );

    // Ganhou "fidelidade" (tagged_existing 1), mas a lista ele já frequentava.
    expect(resumo).toEqual({
      total_linhas: 1,
      imported: 0,
      skipped_duplicates: 0,
      tagged_existing: 1,
      tags_added: 1,
      entraram_na_lista: 0,
      errors: [],
    });
  });

  it("sem a opção de acrescentar, o que já existia NÃO entra; o novo entra", async () => {
    banco({ existentes: [{ id: "contato-antigo", phone_number: PHONE, tags: [] }] });
    const resumo = await importar([`Bruno,+5521999998888,,`, `Ana,${PHONE},,`], { tag: TAG });

    expect(resumo).toEqual({
      total_linhas: 2,
      imported: 1,
      skipped_duplicates: 1,
      entraram_na_lista: 1,
      errors: [],
    });
  });

  it("sem etiqueta da leva o campo nem aparece — o resumo fica byte a byte o de antes", async () => {
    banco();
    const resumo = await importar([`Bruno,${PHONE},`]);

    expect(resumo).toEqual({ total_linhas: 1, imported: 1, skipped_duplicates: 0, errors: [] });
    expect(resumo).not.toHaveProperty("entraram_na_lista");
  });
});
