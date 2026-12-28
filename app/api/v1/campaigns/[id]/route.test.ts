// @vitest-environment node
/**
 * GET e PATCH /api/v1/campaigns/:id (#5451, #5575): o assunto chega à tela e o
 * PATCH de e-mail valida assunto + corpo. O client PostgREST é o real; a
 * bancada só projeta o `select` e registra o corpo do update.
 */
import { createClient as criarSupabase } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  auth: vi.fn(),
  admin: vi.fn(),
}));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: deps.auth,
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/email/resend-da-organizacao", () => ({
  estadoDaContaResend: vi.fn(async () => ({
    from_email: "contato@exemplo.test",
    api_key_last4: "1234",
  })),
}));

import { PROVIDERS_DE_MENSAGEM, modoDeCampanhaDoCanal } from "@/lib/channels/capabilities";

import { GET, PATCH } from "./route";

const ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const OUTRA_ORG = "44444444-4444-4444-8444-444444444444";
const NUMERO = "55555555-5555-4555-8555-555555555555";
const FUNIL_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FUNIL_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ETAPA_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
type Linha = Record<string, unknown>;
/** Um provider de texto, sem nomear transporte: a cerca de canais proíbe o literal. */
const PROVIDER_DE_TEXTO = PROVIDERS_DE_MENSAGEM.find((p) => modoDeCampanhaDoCanal(p) === "text")!;

/** A linha inteira da tabela; a bancada entrega só o que o `select` pedir. */
function linha(extra: Record<string, unknown> = {}) {
  return {
    id: CAMPANHA,
    organization_id: ORG,
    name: "Novidades de outubro",
    status: "draft",
    channel_session_id: null,
    message_body: "Olá! Passando para contar as novidades.",
    email_subject: "Novidades de outubro",
    base_legal: "consent",
    lia_ref: null,
    content_version: 1,
    message_mode: "email",
    provider_template_name: null,
    provider_template_language: null,
    provider_template_variables: {},
    velocidade: "gradual",
    provider_broadcast_id: null,
    ...extra,
  };
}

/** Bancada: aplica os filtros `eq.`/`in.` e projeta as colunas do `select`. */
function bancada(
  linhas: Linha[],
  extras: {
    channel_sessions?: Linha[];
    crm_stages?: Linha[];
    /** Simula o PostgREST recusando o UPDATE (ex.: CHECK `campaigns_janela_check`). */
    erroNoPatch?: { code: string; message: string };
  } = {},
) {
  const consultas: URL[] = [];
  const escritas: Array<{ url: URL; corpo: Linha | null }> = [];
  const tabelas: Record<string, Linha[]> = {
    campaigns: linhas,
    campaign_channel_sessions: [],
    channel_sessions: extras.channel_sessions ?? [],
    crm_stages: extras.crm_stages ?? [],
  };
  const transporte: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const tabela = url.pathname.split("/").at(-1)!;
    const metodo = init?.method ?? "GET";
    const corpo = init?.body ? (JSON.parse(String(init.body)) as Linha) : null;
    consultas.push(url);
    if (metodo === "PATCH" && tabela === "campaigns") escritas.push({ url, corpo });
    if (metodo === "PATCH" && tabela === "campaigns" && extras.erroNoPatch) {
      return Response.json(
        { code: extras.erroNoPatch.code, message: extras.erroNoPatch.message, details: null, hint: null },
        { status: 400 },
      );
    }

    let dados = [...(tabelas[tabela] ?? [])];
    for (const [coluna, filtro] of url.searchParams) {
      if (coluna === "select") continue;
      if (filtro.startsWith("eq."))
        dados = dados.filter((l) => String(l[coluna]) === filtro.slice(3));
      else if (filtro.startsWith("neq."))
        dados = dados.filter((l) => String(l[coluna]) !== filtro.slice(4));
      else if (filtro === "is.null") dados = dados.filter((l) => l[coluna] == null);
      else if (filtro === "not.is.null") dados = dados.filter((l) => l[coluna] != null);
      else if (filtro.startsWith("in.("))
        dados = dados.filter((l) => filtro.slice(4, -1).split(",").includes(String(l[coluna])));
    }
    if (metodo === "PATCH") dados.forEach((l) => Object.assign(l, corpo));

    if (metodo === "PATCH" && !url.searchParams.has("select")) {
      return new Response(null, { status: 204 });
    }
    const colunas = String(url.searchParams.get("select") ?? "id")
      .split(",")
      .map((c) => c.trim());
    return Response.json(dados.map((l) => Object.fromEntries(colunas.map((c) => [c, l[c]]))));
  };
  const client = criarSupabase("http://postgrest.invalid", "chave-sintetica", {
    global: { fetch: transporte },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  deps.auth.mockResolvedValue({
    ok: true,
    supabase: client,
    organizationId: ORG,
    idioma: "pt-BR",
    actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
  });
  deps.admin.mockReturnValue(client);
  return { consultas, escritas, client };
}

async function chamar(id = CAMPANHA) {
  return GET(new NextRequest(`http://localhost/api/v1/campaigns/${id}`), {
    params: Promise.resolve({ id }),
  });
}

async function editar(corpo: Record<string, unknown>, id = CAMPANHA) {
  return PATCH(
    new NextRequest(`http://localhost/api/v1/campaigns/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo),
    }),
    { params: Promise.resolve({ id }) },
  );
}

describe("detalhe da campanha: o assunto do e-mail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("devolve email_subject da campanha de e-mail, e o select o pede", async () => {
    const { consultas } = bancada([linha()]);
    const res = await chamar();
    expect(res.status).toBe(200);
    const dados = (await res.json()).data as Record<string, unknown>;
    expect(dados.email_subject).toBe("Novidades de outubro");
    expect(dados.message_mode).toBe("email");
    // A mesma prova por baixo: sem a coluna no `select`, o PostgREST devolve a
    // chave indefinida — e a tela fica sem o assunto, que é o defeito do #5451.
    const consulta = consultas.find((u) => u.pathname.endsWith("/campaigns"))!;
    const colunas = String(consulta.searchParams.get("select"))
      .split(",")
      .map((c) => c.trim());
    expect(colunas).toContain("email_subject");
  });

  it("mantém as outras colunas de e-mail que a tela lê", async () => {
    bancada([linha()]);
    const dados = ((await (await chamar()).json()) as { data: Record<string, unknown> }).data;
    expect(dados).toMatchObject({
      provider_template_name: null,
      provider_template_language: null,
      provider_template_variables: {},
      message_body: "Olá! Passando para contar as novidades.",
    });
  });

  it("campanha de WhatsApp devolve assunto nulo, sem inventar texto", async () => {
    bancada([linha({ email_subject: null, message_mode: "text", message_body: "Oi {{nome}}" })]);
    const dados = ((await (await chamar()).json()) as { data: Record<string, unknown> }).data;
    expect(dados).toHaveProperty("email_subject", null);
  });

  it("continua escopado na organização e devolve 404 fora dela", async () => {
    const { consultas } = bancada([linha({ organization_id: OUTRA_ORG })]);
    const res = await chamar();
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "campanha_nao_encontrada",
    );
    const consulta = consultas.find((u) => u.pathname.endsWith("/campaigns"))!;
    expect(consulta.pathname).toContain("/campaigns");
    expect(consulta.searchParams.get("organization_id")).toBe(`eq.${ORG}`);
    expect(consulta.searchParams.get("id")).toBe(`eq.${CAMPANHA}`);
  });
});

describe("PATCH da campanha de e-mail: assunto e corpo juntos (#5575)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("grava assunto e corpo aparados, e sobe a versão do conteúdo", async () => {
    const campanha = linha();
    const { escritas } = bancada([campanha]);
    const res = await editar({
      message_mode: "email",
      email_subject: "  Novidades de novembro  ",
      message_body: "  Olá! Novidades novas.  ",
    });

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const dados = (await res.json()).data as Record<string, unknown>;
    expect(dados).toMatchObject({
      email_subject: "Novidades de novembro",
      message_body: "Olá! Novidades novas.",
      message_mode: "email",
    });
    expect(escritas).toHaveLength(1);
    expect(escritas[0]!.corpo).toMatchObject({
      email_subject: "Novidades de novembro",
      message_body: "Olá! Novidades novas.",
      content_version: 2,
    });
  });

  it("só o assunto: o update não carrega o corpo, e o corpo antigo fica", async () => {
    const campanha = linha();
    const { escritas } = bancada([campanha]);
    const res = await editar({ email_subject: "Assunto novo" });

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(escritas[0]!.corpo).not.toHaveProperty("message_body");
    expect(escritas[0]!.corpo).toMatchObject({ email_subject: "Assunto novo" });
    expect(campanha.message_body).toBe("Olá! Passando para contar as novidades.");
  });

  it("só o corpo: o update não carrega o assunto, e o assunto antigo fica", async () => {
    const campanha = linha();
    const { escritas } = bancada([campanha]);
    const res = await editar({ message_body: "  Corpo novo  " });

    expect(res.status).toBe(200);
    expect(escritas[0]!.corpo).not.toHaveProperty("email_subject");
    expect(escritas[0]!.corpo).toMatchObject({ message_body: "Corpo novo" });
    expect(campanha.email_subject).toBe("Novidades de outubro");
  });

  it("corpo nulo, vazio ou só espaço: 422 e nada é gravado", async () => {
    for (const corpo of [null, "", "   "]) {
      const campanha = linha();
      bancada([campanha]);
      const res = await editar({ message_body: corpo });
      expect(
        res.status,
        `corpo ${JSON.stringify(corpo)}: ${JSON.stringify(await res.clone().json())}`,
      ).toBe(422);
      expect((await res.json()).error.code).toBe("campanha_email_corpo_vazio");
      expect(campanha).toMatchObject({
        message_body: "Olá! Passando para contar as novidades.",
        content_version: 1,
      });
    }
  });

  it("campanha de e-mail com número residual salva sem olhar o número", async () => {
    const campanha = linha({ channel_session_id: NUMERO });
    const { consultas, escritas } = bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
    });
    const res = await editar({
      message_mode: "email",
      email_subject: "Assunto novo",
      message_body: "Corpo novo",
    });

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(consultas.some((u) => u.pathname.endsWith("/channel_sessions"))).toBe(false);
    expect(escritas[0]!.corpo).not.toHaveProperty("channel_session_id");
    expect(campanha.channel_session_id).toBe(NUMERO);
  });

  it("etapa sozinha não entra num funil que outra pessoa trocou", async () => {
    const campanha = linha({
      channel_session_id: NUMERO,
      message_mode: "text",
      pipeline_id: FUNIL_B,
      stage_id: null,
    });
    bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
      crm_stages: [{ id: ETAPA_A, organization_id: ORG, pipeline_id: FUNIL_A }],
    });
    const res = await editar({ stage_id: ETAPA_A });

    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("campanha_estado_invalido");
    expect(campanha).toMatchObject({ pipeline_id: FUNIL_B, stage_id: null });
  });

  it("corpo sozinho não entra num rascunho que virou modelo aprovado", async () => {
    const campanha = linha({
      channel_session_id: NUMERO,
      message_mode: "template",
      provider_template_name: "modelo",
      provider_template_language: "pt_BR",
      provider_template_variables: {},
      message_body: null,
      email_subject: null,
    });
    bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
    });
    const res = await editar({ message_body: "texto livre" });

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("campanha_modo_do_canal");
    expect(campanha).toMatchObject({ message_mode: "template", message_body: null });
  });

  it("message_body: null num rascunho de modelo não é recusado", async () => {
    const campanha = linha({
      channel_session_id: NUMERO,
      message_mode: "template",
      provider_template_name: "modelo",
      provider_template_language: "pt_BR",
      provider_template_variables: {},
      message_body: null,
      email_subject: null,
    });
    const { escritas } = bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
    });
    const res = await editar({ message_body: null });

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(escritas[0]?.corpo?.message_body ?? null).toBeNull();
    expect(campanha).toMatchObject({ message_mode: "template", message_body: null });
  });

  it("message_body: null num rascunho de modelo com corpo salvo continua limpando o corpo", async () => {
    const campanha = linha({
      channel_session_id: NUMERO,
      message_mode: "template",
      provider_template_name: "modelo",
      provider_template_language: "pt_BR",
      provider_template_variables: {},
      message_body: "texto antigo",
      email_subject: null,
    });
    const { escritas } = bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
    });
    const res = await editar({ message_body: null });

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(escritas[0]!.corpo).toHaveProperty("message_body", null);
  });

  it("message_body: null num rascunho de texto livre continua limpando o corpo", async () => {
    const campanha = linha({
      channel_session_id: NUMERO,
      message_mode: "text",
      message_body: "texto antigo",
      email_subject: null,
    });
    const { escritas } = bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
    });
    const res = await editar({ message_body: null });

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(escritas[0]!.corpo).toHaveProperty("message_body", null);
  });

  it("um PATCH de WhatsApp com message_mode email não troca o canal", async () => {
    const campanha = linha({
      channel_session_id: NUMERO,
      message_mode: "text",
      email_subject: null,
      message_body: "Oi",
    });
    bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
    });
    const res = await editar({
      message_mode: "email",
      email_subject: "Assunto de e-mail",
      message_body: "Corpo",
    });

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("campanha_modo_do_canal");
    expect(campanha).toMatchObject({ message_mode: "text", channel_session_id: NUMERO });
  });

  it("WhatsApp continua gravando texto livre sem assunto", async () => {
    const campanha = linha({
      channel_session_id: NUMERO,
      message_mode: "text",
      email_subject: null,
      message_body: "Oi",
    });
    bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
    });
    const res = await editar({ message_body: "Oi novo" });

    expect(res.status).toBe(200);
    const dados = (await res.json()).data as Record<string, unknown>;
    expect(dados).toMatchObject({ message_body: "Oi novo", email_subject: null });
    expect(campanha).toMatchObject({ channel_session_id: NUMERO, email_subject: null });
  });
});

describe("PATCH /api/v1/campaigns/:id — legenda da campanha com mídia (#5310)", () => {
  const MIDIA = {
    midia_storage_path: `${ORG}/campaigns/66666666-6666-4666-8666-666666666666.jpg`,
    midia_media_mime: "image/jpeg",
    midia_media_size_bytes: 2048,
  };

  function rascunhoComMidia() {
    return linha({
      channel_session_id: NUMERO,
      message_mode: "text",
      email_subject: null,
      message_body: "Legenda curta",
      ...MIDIA,
    });
  }

  it("corpo sozinho acima do teto de legenda é recusado e nada é gravado", async () => {
    const campanha = rascunhoComMidia();
    const { escritas } = bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
    });
    const res = await editar({ message_body: "a".repeat(1100) });

    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("campanha_midia_invalida");
    expect(escritas).toHaveLength(0);
    expect(campanha).toMatchObject({ message_body: "Legenda curta", ...MIDIA });
  });

  it("corpo sozinho dentro do teto grava o texto e mantém a mídia", async () => {
    const campanha = rascunhoComMidia();
    const { escritas } = bancada([campanha], {
      channel_sessions: [{ id: NUMERO, organization_id: ORG, provider: PROVIDER_DE_TEXTO }],
    });
    const res = await editar({ message_body: "Legenda nova" });

    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(escritas[0]!.corpo).not.toHaveProperty("midia_storage_path");
    expect(campanha).toMatchObject({ message_body: "Legenda nova", ...MIDIA });
  });
});

describe("PATCH /api/v1/campaigns/:id — janela diária (#6510)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function textoDaResposta(res: Response): Promise<string> {
    return JSON.stringify(await res.clone().json());
  }

  it("fim menor que o início: 422 com a mensagem da regra, sem vazar constraint do banco", async () => {
    const campanha = linha();
    const { escritas } = bancada([campanha]);
    const res = await editar({ janela_inicio_hora: 15, janela_fim_hora: 10 });
    const corpo = await textoDaResposta(res);

    expect(res.status, corpo).toBe(422);
    const json = (await res.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.message).toBe("A janela precisa terminar depois de começar.");
    expect(corpo).not.toContain("campaigns_janela_check");
    expect(corpo).not.toContain("violates check constraint");
    expect(escritas).toHaveLength(0);
    expect((campanha as Linha).janela_fim_hora).toBeUndefined();
  });

  it("fim igual ao início: 422 com a mesma mensagem e nada é gravado", async () => {
    const campanha = linha();
    const { escritas } = bancada([campanha]);
    const res = await editar({ janela_inicio_hora: 15, janela_fim_hora: 15 });
    const corpo = await textoDaResposta(res);

    expect(res.status, corpo).toBe(422);
    const json = (await res.json()) as { error: { message: string } };
    expect(json.error.message).toBe("A janela precisa terminar depois de começar.");
    expect(escritas).toHaveLength(0);
  });

  it("fim maior que o início grava a janela (controle)", async () => {
    const campanha = linha({ janela_inicio_hora: 7, janela_fim_hora: 22 });
    const { escritas } = bancada([campanha]);
    const res = await editar({ janela_inicio_hora: 10, janela_fim_hora: 15 });

    expect(res.status, await textoDaResposta(res)).toBe(200);
    expect(escritas).toHaveLength(1);
    expect(escritas[0]!.corpo).toMatchObject({
      janela_inicio_hora: 10,
      janela_fim_hora: 15,
    });
    expect(campanha).toMatchObject({ janela_inicio_hora: 10, janela_fim_hora: 15 });
  });

  it("CHECK campaigns_janela_check do banco (PATCH parcial) vira 422 seguro, sem texto da restrição", async () => {
    const campanha = linha({ janela_inicio_hora: 15, janela_fim_hora: 10 });
    bancada([campanha], {
      erroNoPatch: {
        code: "23514",
        message: 'new row for relation "campaigns" violates check constraint "campaigns_janela_check"',
      },
    });
    const res = await editar({ janela_fim_hora: 10 });
    const corpo = await textoDaResposta(res);

    expect(res.status, corpo).toBe(422);
    const json = (await res.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.message).toBe("A janela precisa terminar depois de começar.");
    expect(corpo).not.toContain("campaigns_janela_check");
    expect(corpo).not.toContain("violates check constraint");
    expect(campanha).toMatchObject({ janela_inicio_hora: 15, janela_fim_hora: 10 });
  });
});

describe("detalhe da campanha: midia_url assinada (#6888)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("retorna midia_url assinada quando há mídia da própria org e null se o Storage falhar", async () => {
    const caminho = `${ORG}/campaigns/66666666-6666-4666-8666-666666666666.png`;
    const { client: adminClient } = bancada([
      linha({
        channel_session_id: NUMERO,
        message_mode: "text",
        midia_storage_path: caminho,
        midia_media_mime: "image/png",
        midia_media_size_bytes: 2_048,
      }),
    ]);
    const spy = vi.spyOn(adminClient.storage, "from").mockReturnValue({
      createSignedUrl: vi.fn().mockResolvedValue({
        data: { signedUrl: "https://storage.local/signed/campanha.png" },
        error: null,
      }),
    } as unknown as ReturnType<typeof adminClient.storage.from>);

    const resOk = await chamar();
    expect(resOk.status).toBe(200);
    expect(((await resOk.json()).data as Record<string, unknown>).midia_url).toBe(
      "https://storage.local/signed/campanha.png",
    );

    spy.mockReturnValue({
      createSignedUrl: vi.fn().mockResolvedValue({
        data: null,
        error: { message: "not found" },
      }),
    } as unknown as ReturnType<typeof adminClient.storage.from>);
    const resSemArquivo = await chamar();
    expect(resSemArquivo.status).toBe(200);
    expect(((await resSemArquivo.json()).data as Record<string, unknown>).midia_url).toBeNull();
    spy.mockRestore();
  });
});
