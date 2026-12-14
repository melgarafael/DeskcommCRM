import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Conexão do chat no site, criada e configurada por quem administra (spec 36, F1, Task 7).
 * Molde: `app/api/v1/channels/bot/route.test.ts`. A tabela é um fake em memória com o mínimo
 * do builder que as rotas usam; o estado vive em `h`, que o `vi.hoisted` cria antes dos mocks.
 */
const h = vi.hoisted(() => {
  type Linha = Record<string, unknown>;
  type Resultado = { data: unknown; error: { code: string; message: string } | null };

  const estado = {
    ligado: true,
    papel: "admin" as "admin" | "manager",
    suporte: false,
    appUrl: "https://crm.exemplo.com.br",
    tabela: [] as Linha[],
    auditorias: [] as Linha[],
  };

  function consulta(nome: string) {
    if (nome !== "channel_sessions") throw new Error(`tabela inesperada no teste: ${nome}`);
    const filtros: Array<(l: Linha) => boolean> = [];
    let escrita: { tipo: "insert"; linha: Linha } | { tipo: "update"; patch: Linha } | null = null;
    let limite = Number.POSITIVE_INFINITY;

    const executar = (unica: boolean): Resultado => {
      if (escrita?.tipo === "insert") {
        const nova: Linha = { id: globalThis.crypto.randomUUID(), archived_at: null, ...escrita.linha };
        const repetida = estado.tabela.some(
          (l) => l.webchat_public_key === nova.webchat_public_key && l.archived_at === null,
        );
        if (repetida) return { data: null, error: { code: "23505", message: "duplicate key" } };
        estado.tabela.push(nova);
        return { data: unica ? { ...nova } : [{ ...nova }], error: null };
      }
      const alvo = estado.tabela.filter((l) => filtros.every((f) => f(l))).slice(0, limite);
      if (escrita?.tipo === "update") for (const l of alvo) Object.assign(l, escrita.patch);
      const copias = alvo.map((l) => ({ ...l }));
      if (unica) {
        return copias[0]
          ? { data: copias[0], error: null }
          : { data: null, error: { code: "PGRST116", message: "0 linhas" } };
      }
      return { data: copias, error: null };
    };

    const builder = {
      select: () => builder,
      insert(linha: Linha) {
        escrita = { tipo: "insert", linha };
        return builder;
      },
      update(patch: Linha) {
        escrita = { tipo: "update", patch };
        return builder;
      },
      eq(coluna: string, valor: unknown) {
        filtros.push((l) => l[coluna] === valor);
        return builder;
      },
      is(coluna: string, valor: unknown) {
        filtros.push((l) => (l[coluna] ?? null) === valor);
        return builder;
      },
      order: () => builder,
      limit(n: number) {
        limite = n;
        return builder;
      },
      single: () => Promise.resolve(executar(true)),
      then(resolve: (r: Resultado) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve(executar(false)).then(resolve, reject);
      },
    };
    return builder;
  }

  return { estado, admin: { from: consulta } };
});

vi.mock("@/lib/env", () => ({
  env: {
    get NEXT_PUBLIC_APP_URL() {
      return h.estado.appUrl;
    },
  },
}));
vi.mock("@/lib/auth/require-role", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireRole: async () => {
      if (h.estado.papel !== "admin") {
        return {
          ok: false,
          response: NextResponse.json({ error: { code: "forbidden", message: "Forbidden" } }, { status: 403 }),
        };
      }
      return {
        ok: true,
        user: { id: "cccccccc-0000-4000-8000-0000000000ee" },
        org: { orgId: "cccccccc-0000-4000-8000-000000000001", role: "admin" },
      };
    },
  };
});
vi.mock("@/lib/impersonate/support", async () => {
  const { NextResponse } = await import("next/server");
  return {
    requireSupportWrite: async () =>
      h.estado.suporte
        ? NextResponse.json({ error: { code: "support_read_only", message: "Suporte" } }, { status: 403 })
        : null,
  };
});
vi.mock("@/lib/channels/webchat/modulo", () => ({
  chatNoSiteLigado: async () => h.estado.ligado,
}));
vi.mock("@/lib/audit", () => ({
  audit: async (evento: Record<string, unknown>) => {
    h.estado.auditorias.push(evento);
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.admin }));

import {
  CONFIG_COMPLETA_DA_VERSAO_ANTERIOR,
  reguaDaVersaoAnterior,
  TEMA_COMPLETO,
} from "../../../../../tests/unit/helpers/webchat-regua-da-versao-anterior";

import { guardarNoCacheDaBolha, lerDoCacheDaBolha } from "@/lib/channels/webchat/bolha-cache";

import { GET, PATCH, POST } from "./route";
import { POST as GIRAR } from "./girar/route";

const url = "http://localhost/api/v1/channels/webchat";
const ORG = "cccccccc-0000-4000-8000-000000000001";

const criar = (corpo: unknown = {}) => POST(new NextRequest(url, { method: "POST", body: JSON.stringify(corpo) }));
const atualizar = (corpo: unknown) => PATCH(new NextRequest(url, { method: "PATCH", body: JSON.stringify(corpo) }));
const girar = () => GIRAR(new NextRequest(`${url}/girar`, { method: "POST" }));
const ler = () => GET(new NextRequest(url));
const conexao = () =>
  h.estado.tabela.find((l) => l.organization_id === ORG && l.provider === "webchat" && l.archived_at === null);
const corpoDe = async (res: Response) => (await res.json()) as { data: Record<string, unknown> };

beforeEach(() => {
  h.estado.ligado = true;
  h.estado.papel = "admin";
  h.estado.suporte = false;
  h.estado.appUrl = "https://crm.exemplo.com.br";
  h.estado.tabela.length = 0;
  h.estado.auditorias.length = 0;
});

describe("/api/v1/channels/webchat com o módulo desligado", () => {
  it("GET, POST, PATCH e girar respondem 404 e não gravam", async () => {
    h.estado.ligado = false;
    expect((await ler()).status).toBe(404);
    expect((await criar()).status).toBe(404);
    expect((await atualizar({ allowed_origins: [] })).status).toBe(404);
    expect((await girar()).status).toBe(404);
    expect(h.estado.tabela).toHaveLength(0);
    expect(h.estado.auditorias).toHaveLength(0);
  });
});

describe("/api/v1/channels/webchat com papel manager", () => {
  it("cada verbo responde 403 e não grava", async () => {
    h.estado.papel = "manager";
    expect((await ler()).status).toBe(403);
    expect((await criar()).status).toBe(403);
    expect((await atualizar({ allowed_origins: [] })).status).toBe(403);
    expect((await girar()).status).toBe(403);
    expect(h.estado.tabela).toHaveLength(0);
  });
});

describe("/api/v1/channels/webchat em acompanhamento de suporte", () => {
  it("POST, PATCH e girar respondem 403 antes do efeito", async () => {
    h.estado.suporte = true;
    expect((await criar()).status).toBe(403);
    expect(h.estado.tabela).toHaveLength(0);

    h.estado.suporte = false;
    await criar();
    h.estado.suporte = true;
    const chaveAntes = conexao()?.webchat_public_key;
    h.estado.auditorias.length = 0;
    expect((await atualizar({ allowed_origins: ["https://loja.exemplo.com.br"] })).status).toBe(403);
    expect((await girar()).status).toBe(403);
    expect(conexao()?.webchat_public_key).toBe(chaveAntes);
    expect(conexao()?.webchat_allowed_origins).toEqual([]);
    expect(h.estado.auditorias).toHaveLength(0);
  });
});

describe("POST cria a conexão", () => {
  it("nasce com nome, status WORKING, chave wck_ e audit sem a chave", async () => {
    const res = await criar();
    expect(res.status).toBe(201);
    const corpo = await corpoDe(res);
    expect(corpo.data.id).toEqual(expect.any(String));
    expect(corpo.data.public_key).toMatch(/^wck_[A-Za-z0-9_-]{43}$/);
    expect(corpo.data.allowed_origins).toEqual([]);

    const linha = conexao();
    expect(linha).toMatchObject({
      id: corpo.data.id,
      provider: "webchat",
      display_name: "Chat no site",
      status: "WORKING",
      webchat_public_key: corpo.data.public_key,
    });

    expect(h.estado.auditorias).toHaveLength(1);
    expect(h.estado.auditorias[0]).toMatchObject({
      action: "channel.webchat_created",
      resourceId: corpo.data.id,
    });
    expect(JSON.stringify(h.estado.auditorias)).not.toContain(corpo.data.public_key);
  });

  it("o segundo POST da mesma organização dá 409 e não cria outra linha", async () => {
    expect((await criar()).status).toBe(201);
    expect((await criar()).status).toBe(409);
    expect(h.estado.tabela.filter((l) => l.archived_at === null)).toHaveLength(1);
  });
});

describe("origens permitidas", () => {
  it("aceita https com host e porta, sem caminho", async () => {
    const res = await criar({ allowed_origins: ["https://loja.exemplo.com.br", "https://app.exemplo.com.br:8443"] });
    expect(res.status).toBe(201);
    expect((await corpoDe(res)).data.allowed_origins).toEqual([
      "https://loja.exemplo.com.br",
      "https://app.exemplo.com.br:8443",
    ]);
  });

  it("recusa http que não é localhost e origem com caminho", async () => {
    expect((await criar({ allowed_origins: ["http://loja.exemplo.com.br"] })).status).toBe(422);
    expect((await criar({ allowed_origins: ["https://loja.exemplo.com.br/caminho"] })).status).toBe(422);
    expect(h.estado.tabela).toHaveLength(0);
  });

  it("recusa mais de 20 origens", async () => {
    const origens = Array.from({ length: 21 }, (_, i) => `https://s${i}.exemplo.com.br`);
    expect((await criar({ allowed_origins: origens })).status).toBe(422);
  });

  it("http://localhost:3000 só é aceito com a instalação em loopback", async () => {
    expect((await criar({ allowed_origins: ["http://localhost:3000"] })).status).toBe(422);
    expect(h.estado.tabela).toHaveLength(0);

    h.estado.appUrl = "http://localhost:3000";
    expect((await criar({ allowed_origins: ["http://localhost:3000"] })).status).toBe(201);
  });
});

describe("PATCH muda domínios e configuração", () => {
  it("troca a lista, guarda a configuração em metadata.webchat e audita", async () => {
    await criar();
    h.estado.auditorias.length = 0;
    const res = await atualizar({
      allowed_origins: ["https://loja.exemplo.com.br"],
      config: { titulo: "Fale conosco", cor: "#1a4fd6", coleta: { telefone: "opcional" } },
    });
    expect(res.status).toBe(200);
    expect(conexao()?.webchat_allowed_origins).toEqual(["https://loja.exemplo.com.br"]);
    expect((conexao()?.metadata as Record<string, unknown>).webchat).toEqual({
      titulo: "Fale conosco",
      cor: "#1a4fd6",
      coleta: { telefone: "opcional" },
    });
    expect(h.estado.auditorias).toEqual([
      expect.objectContaining({ action: "channel.webchat_updated" }),
    ]);
  });

  it("config mescla com a atual: mandar só o título não apaga cor nem coleta", async () => {
    await criar();
    await atualizar({ config: { titulo: "Fale conosco", cor: "#1a4fd6", coleta: { email: "obrigatorio" } } });
    const res = await atualizar({ config: { titulo: "Atendimento" } });
    expect(res.status).toBe(200);
    expect((conexao()?.metadata as Record<string, unknown>).webchat).toEqual({
      titulo: "Atendimento",
      cor: "#1a4fd6",
      coleta: { email: "obrigatorio" },
    });
    expect((await corpoDe(res)).data.config).toEqual({
      titulo: "Atendimento",
      cor: "#1a4fd6",
      coleta: { email: "obrigatorio" },
    });
  });

  it("corpo vazio e campo fora do schema dão 422", async () => {
    await criar();
    expect((await atualizar({})).status).toBe(422);
    expect((await atualizar({ config: { cor: "vermelho" } })).status).toBe(422);
    expect((await atualizar({ config: { script: "alert(1)" } })).status).toBe(422);
  });
});

describe("PATCH pausa e retoma o chat", () => {
  const pausadoNaConexao = () => (conexao()?.metadata as Record<string, unknown>).webchat as Record<string, unknown>;

  it("pausar muda a configuração e emite os dois audits: updated e paused com o valor", async () => {
    await criar();
    h.estado.auditorias.length = 0;
    const res = await atualizar({ config: { pausado: true } });
    expect(res.status).toBe(200);
    expect(pausadoNaConexao()).toEqual({ pausado: true });
    expect(h.estado.auditorias).toEqual([
      expect.objectContaining({ action: "channel.webchat_updated" }),
      expect.objectContaining({
        action: "channel.webchat_paused",
        resourceId: conexao()?.id,
        metadata: { canal: "webchat", pausado: true },
      }),
    ]);
  });

  it("retomar grava pausado false e emite channel.webchat_paused com false", async () => {
    await criar();
    await atualizar({ config: { pausado: true } });
    h.estado.auditorias.length = 0;
    expect((await atualizar({ config: { pausado: false } })).status).toBe(200);
    expect(pausadoNaConexao()).toEqual({ pausado: false });
    expect(h.estado.auditorias).toEqual([
      expect.objectContaining({ action: "channel.webchat_updated" }),
      expect.objectContaining({ action: "channel.webchat_paused", metadata: { canal: "webchat", pausado: false } }),
    ]);
  });

  it("pausar de novo, já pausado, NÃO emite channel.webchat_paused", async () => {
    await criar();
    await atualizar({ config: { pausado: true } });
    h.estado.auditorias.length = 0;
    expect((await atualizar({ config: { pausado: true } })).status).toBe(200);
    expect(h.estado.auditorias).toEqual([expect.objectContaining({ action: "channel.webchat_updated" })]);
  });

  it("retomar um chat que nunca foi pausado NÃO emite channel.webchat_paused", async () => {
    await criar();
    h.estado.auditorias.length = 0;
    expect((await atualizar({ config: { pausado: false } })).status).toBe(200);
    expect(h.estado.auditorias.map((e) => e.action)).toEqual(["channel.webchat_updated"]);
  });

  it("mudar só a aparência não emite channel.webchat_paused e mantém a pausa", async () => {
    await criar();
    await atualizar({ config: { pausado: true } });
    h.estado.auditorias.length = 0;
    expect((await atualizar({ config: { titulo: "Atendimento" } })).status).toBe(200);
    expect(pausadoNaConexao()).toEqual({ pausado: true, titulo: "Atendimento" });
    expect(h.estado.auditorias.map((e) => e.action)).toEqual(["channel.webchat_updated"]);
  });

  it("pausado que não é booleano dá 422 e não grava", async () => {
    await criar();
    expect((await atualizar({ config: { pausado: "sim" } })).status).toBe(422);
    expect(conexao()?.metadata).toEqual({});
    expect(h.estado.auditorias).toHaveLength(1);
  });

  it("em acompanhamento de suporte, pausar dá 403 antes do efeito e sem audit", async () => {
    await criar();
    h.estado.auditorias.length = 0;
    h.estado.suporte = true;
    expect((await atualizar({ config: { pausado: true } })).status).toBe(403);
    expect(conexao()?.metadata).toEqual({});
    expect(h.estado.auditorias).toHaveLength(0);
  });

  it("o audit de pausa não leva a chave pública", async () => {
    await criar();
    const chave = conexao()?.webchat_public_key as string;
    await atualizar({ config: { pausado: true } });
    expect(JSON.stringify(h.estado.auditorias)).not.toContain(chave);
  });
});

describe("girar a chave", () => {
  it("troca a chave, invalida a antiga e audita sem mostrar nenhuma das duas", async () => {
    await criar();
    const antiga = conexao()?.webchat_public_key as string;
    h.estado.auditorias.length = 0;

    const res = await girar();
    expect(res.status).toBe(200);
    const nova = ((await corpoDe(res)).data.public_key as string);
    expect(nova).toMatch(/^wck_/);
    expect(nova).not.toBe(antiga);
    expect(conexao()?.webchat_public_key).toBe(nova);
    expect(h.estado.auditorias).toEqual([
      expect.objectContaining({ action: "channel.webchat_key_rotated" }),
    ]);
    expect(JSON.stringify(h.estado.auditorias)).not.toContain(nova);
    expect(JSON.stringify(h.estado.auditorias)).not.toContain(antiga);
  });

  it("sem conexão, responde 404", async () => {
    expect((await girar()).status).toBe(404);
  });
});

describe("GET", () => {
  it("sem conexão, diz que não há; com conexão, devolve a chave pública e a configuração", async () => {
    expect((await corpoDe(await ler())).data.connected).toBe(false);
    await criar({ allowed_origins: ["https://loja.exemplo.com.br"] });
    const corpo = (await corpoDe(await ler())).data;
    expect(corpo).toMatchObject({
      connected: true,
      display_name: "Chat no site",
      status: "WORKING",
      allowed_origins: ["https://loja.exemplo.com.br"],
      config: {},
    });
    expect(corpo.public_key).toBe(conexao()?.webchat_public_key);
  });
});

/**
 * O tema por canal mora em `metadata.webchat_tema`, chave irmã de `metadata.webchat`. Cada uma
 * só é regravada quando vem no corpo, e `webchat` nunca recebe campo que a versão anterior do
 * CRM não conheça (a régua está em `tests/unit/helpers/webchat-regua-da-versao-anterior.ts`).
 */
describe("PATCH e GET do tema (chave irmã `webchat_tema`)", () => {
  const metadataDaConexao = () => conexao()?.metadata as Record<string, unknown>;

  it("salvar só o tema grava em `webchat_tema` e NÃO regrava `webchat`", async () => {
    await criar();
    await atualizar({ config: CONFIG_COMPLETA_DA_VERSAO_ANTERIOR });
    const webchatAntes = JSON.stringify(metadataDaConexao().webchat);
    h.estado.auditorias.length = 0;

    const res = await atualizar({ tema: TEMA_COMPLETO });

    expect(res.status).toBe(200);
    expect(metadataDaConexao().webchat_tema).toEqual(TEMA_COMPLETO);
    expect(JSON.stringify(metadataDaConexao().webchat)).toBe(webchatAntes);
    expect((await corpoDe(res)).data.tema).toEqual(TEMA_COMPLETO);
    expect(h.estado.auditorias).toEqual([
      expect.objectContaining({ action: "channel.webchat_updated", metadata: { canal: "webchat", campos: ["tema"] } }),
    ]);
  });

  it("salvar só a configuração NÃO regrava `webchat_tema`", async () => {
    await criar();
    await atualizar({ tema: TEMA_COMPLETO });
    const temaAntes = JSON.stringify(metadataDaConexao().webchat_tema);

    const res = await atualizar({ config: { titulo: "Fale conosco" } });

    expect(res.status).toBe(200);
    expect(JSON.stringify(metadataDaConexao().webchat_tema)).toBe(temaAntes);
    expect(metadataDaConexao().webchat).toEqual({ titulo: "Fale conosco" });
    expect((await corpoDe(res)).data.tema).toEqual(TEMA_COMPLETO);
  });

  it("salvar só os domínios não mexe no metadata", async () => {
    await criar();
    await atualizar({ config: { titulo: "Fale conosco" }, tema: { fonte: "sora" } });
    const antes = JSON.stringify(metadataDaConexao());
    await atualizar({ allowed_origins: ["https://loja.exemplo.com.br"] });
    expect(JSON.stringify(metadataDaConexao())).toBe(antes);
  });

  it("com configuração e tema completos, o que fica em `webchat` passa na régua da versão anterior", async () => {
    await criar();
    const res = await atualizar({ config: CONFIG_COMPLETA_DA_VERSAO_ANTERIOR, tema: TEMA_COMPLETO });
    expect(res.status).toBe(200);
    const lida = reguaDaVersaoAnterior.safeParse(metadataDaConexao().webchat);
    expect(lida.success).toBe(true);
    expect(lida.data).toEqual(CONFIG_COMPLETA_DA_VERSAO_ANTERIOR);
    // E nenhum campo de tema escorregou para dentro de `webchat`.
    for (const campo of Object.keys(TEMA_COMPLETO)) {
      expect(metadataDaConexao().webchat as Record<string, unknown>).not.toHaveProperty(campo);
    }
  });

  it("o tema mescla com o atual: mandar só a fonte não apaga a bolha nem a cor secundária", async () => {
    await criar();
    await atualizar({ tema: { bolha: { texto: "Oi" }, cor_secundaria: "#ff5500" } });
    await atualizar({ tema: { fonte: "inter" } });
    expect(metadataDaConexao().webchat_tema).toEqual({
      bolha: { texto: "Oi" },
      cor_secundaria: "#ff5500",
      fonte: "inter",
    });
  });

  it("os atalhos são trocados inteiros: a lista nova substitui a anterior, na ordem enviada", async () => {
    await criar();
    await atualizar({ tema: { atalhos: [{ rotulo: "Um", icone: "obra" }, { rotulo: "Dois", icone: "loja" }] } });
    await atualizar({ tema: { atalhos: [{ rotulo: "Dois", icone: "loja" }, { rotulo: "Três", icone: "chat", secundario: true }] } });
    expect((metadataDaConexao().webchat_tema as Record<string, unknown>).atalhos).toEqual([
      { rotulo: "Dois", icone: "loja" },
      { rotulo: "Três", icone: "chat", secundario: true },
    ]);
  });

  it("a bolha é trocada inteira: mandar só a frase tira a imagem e a cor", async () => {
    await criar();
    await atualizar({ tema: { bolha: { texto: "Oi", imagem_url: "https://cdn.example.com/m.png", cor: "#112233" } } });
    await atualizar({ tema: { bolha: { texto: "Olá" } } });
    expect(metadataDaConexao().webchat_tema).toEqual({ bolha: { texto: "Olá" } });
  });

  it("tirar um campo (cor em branco, bolha vazia) tira só ele", async () => {
    await criar();
    await atualizar({ tema: TEMA_COMPLETO });
    await atualizar({ tema: { cor_secundaria: "", bolha: {}, subtitulo: "", atalhos: [] } });
    const { bolha: _bolha, cor_secundaria: _cor, subtitulo: _subtitulo, atalhos: _atalhos, ...resto } = TEMA_COMPLETO;
    expect(metadataDaConexao().webchat_tema).toEqual(resto);
  });

  it("limpar o tema inteiro REMOVE a chave `webchat_tema`, e `webchat` fica como estava", async () => {
    await criar();
    await atualizar({ config: CONFIG_COMPLETA_DA_VERSAO_ANTERIOR, tema: TEMA_COMPLETO });
    const webchatAntes = JSON.stringify(metadataDaConexao().webchat);

    const res = await atualizar({
      tema: {
        bolha: {},
        cor_secundaria: "",
        fonte: "sistema",
        mostrar_online: false,
        avatar_tamanho: "normal",
        mostrar_digitando: false,
        subtitulo: "",
        boas_vindas_titulo: "",
        placeholder: "",
        atalhos: [],
        aceite_ao_enviar: false,
        texto_sobre_cor: "automatico",
      },
    });

    expect(res.status).toBe(200);
    expect(metadataDaConexao()).not.toHaveProperty("webchat_tema");
    expect(JSON.stringify(metadataDaConexao().webchat)).toBe(webchatAntes);
    expect((await corpoDe(res)).data.tema).toEqual({});
    expect((await corpoDe(await ler())).data.tema).toEqual({});
  });

  it("as outras chaves do metadata sobrevivem a salvar tema e a salvar configuração", async () => {
    await criar();
    (conexao() as Record<string, unknown>).metadata = { de_outro_modulo: { a: 1 } };
    await atualizar({ tema: { fonte: "sora" } });
    await atualizar({ config: { titulo: "Oi" } });
    expect(metadataDaConexao()).toEqual({
      de_outro_modulo: { a: 1 },
      webchat: { titulo: "Oi" },
      webchat_tema: { fonte: "sora" },
    });
  });

  it.each([
    ["fonte fora da lista", { tema: { fonte: "comic" } }],
    ["cor secundária que não é hex", { tema: { cor_secundaria: "red" } }],
    ["imagem da bolha em http", { tema: { bolha: { imagem_url: "http://cdn.example.com/a.png" } } }],
    ["campo desconhecido no tema", { tema: { script: "alert(1)" } }],
    ["campo da configuração dentro do tema", { tema: { titulo: "Oi" } }],
    ["atalho com ícone fora da lista", { tema: { atalhos: [{ rotulo: "Oi", icone: "foguete" }] } }],
    ["nove atalhos", { tema: { atalhos: Array.from({ length: 9 }, () => ({ rotulo: "Oi", icone: "chat" })) } }],
    ["subtítulo dentro da configuração", { config: { subtitulo: "Atendimento" } }],
    ["atalhos dentro da configuração", { config: { atalhos: [{ rotulo: "Oi", icone: "chat" }] } }],
    ["campo de tema dentro da configuração", { config: { fonte: "sora" } }],
    ["bolha dentro da configuração", { config: { bolha: { texto: "Oi" } } }],
  ])("%s dá 422 e não grava nada", async (_nome, corpo) => {
    await criar();
    const antes = JSON.stringify(metadataDaConexao());
    expect((await atualizar(corpo)).status).toBe(422);
    expect(JSON.stringify(metadataDaConexao())).toBe(antes);
  });

  it("GET devolve o tema ao lado da configuração; sem conexão ou sem tema, `{}`", async () => {
    expect((await corpoDe(await ler())).data.tema).toEqual({});
    await criar();
    expect((await corpoDe(await ler())).data.tema).toEqual({});
    await atualizar({ config: { titulo: "Oi" }, tema: { fonte: "sora" } });
    const corpo = (await corpoDe(await ler())).data;
    expect(corpo.config).toEqual({ titulo: "Oi" });
    expect(corpo.tema).toEqual({ fonte: "sora" });
  });

  it("tema inválido gravado por fora vira sem tema, e NÃO derruba a configuração do chat", async () => {
    await criar();
    (conexao() as Record<string, unknown>).metadata = {
      webchat: { titulo: "Fale conosco", cor: "#1a4fd6" },
      webchat_tema: { fonte: "comic", campo_de_uma_versao_futura: true },
    };
    const corpo = (await corpoDe(await ler())).data;
    expect(corpo.config).toEqual({ titulo: "Fale conosco", cor: "#1a4fd6" });
    expect(corpo.tema).toEqual({});
  });

  it("configuração inválida gravada por fora não derruba o tema", async () => {
    await criar();
    (conexao() as Record<string, unknown>).metadata = {
      webchat: { titulo: "Oi", campo_estranho: 1 },
      webchat_tema: { fonte: "sora" },
    };
    const corpo = (await corpoDe(await ler())).data;
    expect(corpo.config).toEqual({});
    expect(corpo.tema).toEqual({ fonte: "sora" });
  });

  it("salvar tema com o chat pausado mantém a pausa e não emite channel.webchat_paused", async () => {
    await criar();
    await atualizar({ config: { pausado: true } });
    h.estado.auditorias.length = 0;
    await atualizar({ tema: { mostrar_online: true } });
    expect((metadataDaConexao().webchat as Record<string, unknown>).pausado).toBe(true);
    expect(h.estado.auditorias.map((a) => a.action)).toEqual(["channel.webchat_updated"]);
  });

  it("o audit do tema leva só o nome do campo, nunca a URL da imagem nem a frase", async () => {
    await criar();
    h.estado.auditorias.length = 0;
    await atualizar({ tema: { bolha: { texto: "frase da bolha", imagem_url: "https://cdn.example.com/segredo.png" } } });
    const registro = JSON.stringify(h.estado.auditorias);
    expect(registro).not.toContain("frase da bolha");
    expect(registro).not.toContain("segredo.png");
  });
});

describe("quem muda a conexão tira a bolha dela do cache", () => {
  const SEM_TEMA = { texto: null, imagem_url: null, cor: null, cor_texto: null, janela_com_tema: false };

  it("PATCH (tema, configuração ou domínios) esquece a bolha guardada da chave", async () => {
    await criar();
    const chave = conexao()?.webchat_public_key as string;
    for (const corpo of [
      { tema: { bolha: { texto: "Oi" } } },
      { config: { pausado: true } },
      { allowed_origins: ["https://loja.exemplo.com.br"] },
    ]) {
      guardarNoCacheDaBolha(chave, SEM_TEMA, Date.now());
      expect((await atualizar(corpo)).status).toBe(200);
      expect(lerDoCacheDaBolha(chave, Date.now())).toEqual({ achou: false });
    }
  });

  it("PATCH recusado (422) não mexe no cache", async () => {
    await criar();
    const chave = conexao()?.webchat_public_key as string;
    guardarNoCacheDaBolha(chave, SEM_TEMA, Date.now());
    expect((await atualizar({ tema: { fonte: "comic" } })).status).toBe(422);
    expect(lerDoCacheDaBolha(chave, Date.now())).toEqual({ achou: true, aparencia: SEM_TEMA });
  });

  it("girar a chave esquece a bolha guardada da chave ANTIGA", async () => {
    await criar();
    const antiga = conexao()?.webchat_public_key as string;
    guardarNoCacheDaBolha(antiga, SEM_TEMA, Date.now());
    expect((await girar()).status).toBe(200);
    expect(lerDoCacheDaBolha(antiga, Date.now())).toEqual({ achou: false });
  });
});
