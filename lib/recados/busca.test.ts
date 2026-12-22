// @vitest-environment node
/**
 * A busca e o painel do servidor (desenho: C4, C5, C6 e C15), com o banco, a
 * marca e a auditoria dublados e um espião em `globalThis.fetch`. A chave que
 * assina é gerada aqui e entra pelo `.env` de teste — nunca uma chave real.
 *
 * A promessa central é contada em PEDIDOS DE REDE: desligado, dormente ou antes
 * da estreia, zero.
 */
import { generateKeyPairSync, sign } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  linhas: new Map<string, string>(),
  leituras: 0,
  leituraFalha: false,
  gravacaoFalha: false,
  marca: "produto" as "produto" | "propria" | "erro",
  env: {
    RECADOS_GERAL: "",
    RECADOS_AVISOS: "",
    RECADOS_OPORTUNIDADES: "",
    RECADOS_ORIGEM: "",
    RECADOS_CHAVE_PUBLICA: "",
    APP_NAME: "",
    APP_LOGO_URL: "",
    APP_ACCENT_HEX: "",
  },
  auditorias: [] as Array<{ action: string; metadata?: Record<string, unknown> }>,
}));

vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/audit", () => ({
  audit: async (entrada: { action: string; metadata?: Record<string, unknown> }) => {
    h.auditorias.push(entrada);
  },
}));
vi.mock("@/lib/branding/instalacao", () => ({
  marcaDaInstalacaoOuErro: async () =>
    h.marca === "erro" ? "erro" : h.marca === "propria" ? { app_name: "Acme CRM", logo_url: null } : null,
}));
vi.mock("@/lib/instalacao/config", () => ({
  linhasDaInstalacao: async (chaves: readonly string[]) => {
    h.leituras += 1;
    return h.leituraFalha ? "erro" : new Map([...h.linhas].filter(([chave]) => chaves.includes(chave)));
  },
  gravarLinhasDaInstalacao: async (valores: Record<string, string>) => {
    if (h.gravacaoFalha) return false;
    for (const [chave, valor] of Object.entries(valores)) h.linhas.set(chave, valor);
    return true;
  },
  gravarSeAusente: async (chave: string, valor: string) => {
    if (!h.linhas.has(chave)) h.linhas.set(chave, valor);
    return h.linhas.get(chave) ?? null;
  },
  voltarAoAmbiente: async (chave: string) => {
    h.linhas.delete(chave);
    return { ok: true };
  },
}));

import { DEFAULT_APP_NAME, enderecoDoPedidoDeEstrela } from "@/lib/branding";

import { alterarPreferencias, marcarRecados, registrarEventoDaEstreia, registrarEventoDaFaixa } from "./acoes";
import { ORIGEM_DOS_RECADOS, esquecerRecados } from "./busca";
import { TELA_DE_ATUALIZACAO } from "./destinos";
import { lerPainelDosRecados, recadosNoCabecalho } from "./painel";
import { podeVerRecados } from "./quem-ve";

const HORA = 60 * 60 * 1000;
const AGORA = Date.parse("2027-01-12T14:00:00Z");

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const SPKI = publicKey.export({ type: "spki", format: "der" }).toString("base64");

function recado(id: string, tipo: "aviso" | "oportunidade" | "critico") {
  const campos = {
    id,
    titulo: `Título de ${id}`,
    resumo: "Resumo",
    corpo: "Corpo",
    publicado_em: "2027-01-12T13:00:00Z",
    expira_em: "2027-02-12T13:00:00Z",
  };
  if (tipo === "oportunidade") return { ...campos, tipo };
  return { ...campos, tipo: "aviso", gravidade: tipo === "critico" ? "critico" : "normal" };
}

function envelope(recados: unknown[], emitidoEm = "2027-01-12T13:00:00Z", chaveId = "LOCAL") {
  const conteudo = JSON.stringify({ formato: 1, emitido_em: emitidoEm, chaves_revogadas: [], recados });
  const assinatura = sign(null, Buffer.from(`recados-v1\n${conteudo}`, "utf8"), privateKey).toString("base64");
  return { assinaturas: [{ chave: chaveId, assinatura }], conteudo };
}

let respostas: Array<() => Response>;
const fetchEspiao = vi.fn(async (_url: string, _init?: RequestInit) => {
  const proxima = respostas.shift();
  if (!proxima) throw new Error("fetch inesperado");
  return proxima();
});

const json = (corpo: unknown) => () => new Response(JSON.stringify(corpo), { status: 200 });
const PADRAO = [recado("aviso-normal", "aviso"), recado("oportunidade-um", "oportunidade")];

/**
 * A estreia já liberou a busca: quem administra abriu a apresentação (o que
 * encerra a faixa de estreia) e pediu para ver.
 */
function liberar() {
  h.linhas.set("RECADOS_APRESENTACAO_VISTA_EM", new Date(AGORA - HORA).toISOString());
  h.linhas.set("RECADOS_PEDIU_PARA_VER_EM", new Date(AGORA - HORA).toISOString());
}

beforeEach(() => {
  h.linhas.clear();
  h.leituras = 0;
  h.leituraFalha = false;
  h.gravacaoFalha = false;
  h.marca = "produto";
  h.env.RECADOS_GERAL = "";
  h.env.RECADOS_AVISOS = "";
  h.env.RECADOS_OPORTUNIDADES = "";
  h.env.RECADOS_ORIGEM = "";
  h.env.RECADOS_CHAVE_PUBLICA = SPKI;
  h.auditorias.length = 0;
  respostas = [json(envelope(PADRAO))];
  fetchEspiao.mockClear();
  vi.stubGlobal("fetch", fetchEspiao);
  esquecerRecados();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const dono = { is_platform_admin: true, platform_admin_scope: "full", support: null };

describe("canal dormente (nenhuma chave pública)", () => {
  it("nenhuma faixa de estreia, nenhum ícone, ninguém vê, ZERO pedido de rede", async () => {
    h.env.RECADOS_CHAVE_PUBLICA = "";
    liberar();
    expect(podeVerRecados(dono)).toBe(false);
    expect(await recadosNoCabecalho(dono)).toBe(false);
    const painel = await lerPainelDosRecados(AGORA);
    expect(painel.estado.situacao).toBe("canal_inativo");
    expect(painel.faixa).toBeNull();
    expect(fetchEspiao).not.toHaveBeenCalled();
  });
});

describe("o ícone do cabeçalho (o `comRecados` do layout)", () => {
  it("quem não é o dono do servidor → não, e o banco nem é lido", async () => {
    for (const quem of [
      { is_platform_admin: false, platform_admin_scope: null, support: null },
      { ...dono, platform_admin_scope: "support_readonly" },
    ]) {
      expect(await recadosNoCabecalho(quem)).toBe(false);
    }
    expect(h.leituras).toBe(0);
  });

  it("o dono → sim com algum tipo ligado; não com tudo desligado ou com a leitura em erro; nunca busca", async () => {
    expect(await recadosNoCabecalho(dono)).toBe(true);
    h.linhas.set("RECADOS_GERAL", "desligado");
    expect(await recadosNoCabecalho(dono)).toBe(false);
    h.linhas.clear();
    h.leituraFalha = true;
    expect(await recadosNoCabecalho(dono)).toBe(false);
    expect(fetchEspiao).not.toHaveBeenCalled();
  });

  it("marca própria com os avisos desligados → não: a chave de oportunidades sozinha não acende o ícone", async () => {
    h.marca = "propria";
    h.linhas.set("RECADOS_AVISOS", "desligado");
    h.linhas.set("RECADOS_OPORTUNIDADES", "ligado");
    expect(await recadosNoCabecalho(dono)).toBe(false);
    h.marca = "produto";
    expect(await recadosNoCabecalho(dono)).toBe(true);
  });
});

describe("desligado → zero pedido de rede", () => {
  it.each([
    ["chave geral desligada", { RECADOS_GERAL: "desligado" }],
    ["avisos e oportunidades desligados", { RECADOS_AVISOS: "desligado", RECADOS_OPORTUNIDADES: "desligado" }],
  ])("%s no banco", async (_nome, valores) => {
    liberar();
    for (const [chave, valor] of Object.entries(valores)) h.linhas.set(chave, valor);
    await lerPainelDosRecados(AGORA);
    expect(fetchEspiao).not.toHaveBeenCalled();
  });

  it("leitura das chaves em erro → nada é buscado, estado erro_interno", async () => {
    liberar();
    h.leituraFalha = true;
    const painel = await lerPainelDosRecados(AGORA);
    expect(painel.estado.situacao).toBe("erro_interno");
    expect(painel.preferencias).toMatchObject({ geral: false, avisos: false, oportunidades: false });
    // Sem leitura, a marca conta como própria: a tela não cita oportunidade.
    expect(painel.marca_propria).toBe(true);
    expect(painel.estado.ultima_tentativa).toBeNull();
    expect(fetchEspiao).not.toHaveBeenCalled();
  });

  it("`.env` desligado vence o banco ligado", async () => {
    liberar();
    h.linhas.set("RECADOS_GERAL", "ligado");
    h.env.RECADOS_GERAL = "desligado";
    const painel = await lerPainelDosRecados(AGORA);
    expect(painel.preferencias.travadas.geral).toBe(true);
    expect(painel.faixa).toBeNull();
    expect(fetchEspiao).not.toHaveBeenCalled();
  });
});

describe("zero busca antes da estreia", () => {
  it("sem a faixa de estreia ter aparecido → 0, e a faixa devolvida é a de estreia", async () => {
    const painel = await lerPainelDosRecados(AGORA);
    expect(fetchEspiao).not.toHaveBeenCalled();
    expect(painel.faixa?.tipo).toBe("estreia");
    expect(painel.estado.situacao).toBe("nunca_buscou");
  });

  it("exibida há 23 h → 0; há 24 h → 1", async () => {
    h.linhas.set("RECADOS_AVISO_EXIBIDO_EM", new Date(AGORA - 23 * HORA).toISOString());
    await lerPainelDosRecados(AGORA);
    expect(fetchEspiao).not.toHaveBeenCalled();
    await lerPainelDosRecados(AGORA + HORA);
    expect(fetchEspiao).toHaveBeenCalledTimes(1);
  });

  it("pedir para ver libera na hora", async () => {
    expect(await registrarEventoDaEstreia("pediu_para_ver", AGORA)).toEqual({ ok: true, gravou: true });
    await lerPainelDosRecados(AGORA);
    expect(fetchEspiao).toHaveBeenCalledTimes(1);
  });

  it("fechar a faixa e abrir a apresentação NÃO liberam", async () => {
    await registrarEventoDaEstreia("estreia_fechada", AGORA);
    await registrarEventoDaEstreia("apresentacao_aberta", AGORA);
    expect(h.linhas.has("RECADOS_PEDIU_PARA_VER_EM")).toBe(false);
    expect(h.linhas.has("RECADOS_AVISO_EXIBIDO_EM")).toBe(true);
    const painel = await lerPainelDosRecados(AGORA);
    expect(fetchEspiao).not.toHaveBeenCalled();
    expect(painel.faixa).toBeNull(); // a estreia saiu
  });

  it("o evento da estreia grava uma vez só — a segunda não audita", async () => {
    expect(await registrarEventoDaEstreia("aviso_exibido", AGORA)).toEqual({ ok: true, gravou: true });
    expect(await registrarEventoDaEstreia("aviso_exibido", AGORA + HORA)).toEqual({ ok: true, gravou: false });
    expect(h.linhas.get("RECADOS_AVISO_EXIBIDO_EM")).toBe(new Date(AGORA).toISOString());
  });
});

describe("a busca", () => {
  it("o pedido tem a forma declarada: URL fixa sem query, só `accept`, sem seguir redirect", async () => {
    liberar();
    await lerPainelDosRecados(AGORA);
    const [url, init] = fetchEspiao.mock.calls[0] ?? [];
    expect(url).toBe(ORIGEM_DOS_RECADOS);
    expect(new URL(String(url)).search).toBe("");
    expect(init?.redirect).toBe("error");
    expect(init?.cache).toBe("no-store");
    expect(init?.headers).toEqual({ accept: "application/json" });
    expect(init?.credentials).toBeUndefined();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("aceita, mostra, persiste o piso, grava a primeira busca e audita o conteúdo novo", async () => {
    liberar();
    const painel = await lerPainelDosRecados(AGORA);
    expect(painel.estado.situacao).toBe("ok");
    expect(painel.recados.map((r) => r.id)).toEqual(["aviso-normal", "oportunidade-um"]);
    expect(painel.faixa).toMatchObject({ tipo: "contagem", avisos: 1, oportunidades: 1 });
    expect(painel.estreia.ja_buscou).toBe(true);
    expect(h.linhas.get("RECADOS_PISO_LOCAL")).toBe("2027-01-12T13:00:00.000Z");
    expect(h.linhas.has("RECADOS_PRIMEIRA_BUSCA_EM")).toBe(true);
    expect(h.auditorias.map((a) => a.action)).toEqual(["recados.recebidos"]);
  });

  it("só oportunidades desligadas → 1 busca, nenhuma oportunidade na saída", async () => {
    liberar();
    h.linhas.set("RECADOS_OPORTUNIDADES", "desligado");
    const painel = await lerPainelDosRecados(AGORA);
    expect(fetchEspiao).toHaveBeenCalledTimes(1);
    expect(painel.recados.map((r) => r.tipo)).toEqual(["aviso"]);
  });

  it("marca ilegível ou marca própria → nenhuma oportunidade; os avisos continuam, e o painel diz à tela", async () => {
    liberar();
    for (const marca of ["erro", "propria"] as const) {
      h.marca = marca;
      const painel = await lerPainelDosRecados(AGORA);
      expect(painel.recados.map((r) => r.id)).toEqual(["aviso-normal"]);
      expect(painel.marca_propria).toBe(true);
    }
    h.marca = "produto";
    expect((await lerPainelDosRecados(AGORA)).marca_propria).toBe(false);
  });

  it("marca própria → o aviso fica, e o link para o repositório do produto sai (regra do pedido de estrela)", async () => {
    liberar();
    const repositorio = enderecoDoPedidoDeEstrela({
      adminDaPlataforma: true,
      marcaDaInstalacao: { name: DEFAULT_APP_NAME, logoUrl: null },
      marcaDaOrganizacao: { name: DEFAULT_APP_NAME, logoUrl: null },
    });
    const versao = { ...recado("versao-nova", "aviso"), acao: { rotulo: "Ver a versão", url: `${repositorio}/releases/tag/v1.170.0` } };
    const interno = { ...recado("atualize", "aviso"), acao: { rotulo: "Atualizar", url: TELA_DE_ATUALIZACAO } };
    respostas = [json(envelope([versao, interno]))];

    const doProduto = await lerPainelDosRecados(AGORA);
    expect(doProduto.recados.map((r) => [r.id, r.acao?.destino])).toEqual([
      ["versao-nova", "github.com"],
      ["atualize", TELA_DE_ATUALIZACAO],
    ]);

    h.marca = "propria";
    const revendido = await lerPainelDosRecados(AGORA);
    expect(revendido.recados.map((r) => [r.id, r.acao?.destino])).toEqual([
      ["versao-nova", undefined],
      ["atualize", TELA_DE_ATUALIZACAO],
    ]);
  });

  it("cache de 6 h; depois de falha, espera 1 h", async () => {
    liberar();
    respostas = [json(envelope(PADRAO)), () => new Response("x", { status: 503 }), json(envelope(PADRAO))];
    await lerPainelDosRecados(AGORA);
    await lerPainelDosRecados(AGORA + 5 * HORA);
    expect(fetchEspiao).toHaveBeenCalledTimes(1);
    const falha = await lerPainelDosRecados(AGORA + 6 * HORA);
    expect(falha.estado.situacao).toBe("indisponivel");
    expect(falha.recados).toHaveLength(2); // o último confirmado continua
    // A hora da tentativa anda sozinha; a da confirmação fica na última que deu certo.
    expect(falha.estado.ultima_tentativa).toBe(new Date(AGORA + 6 * HORA).toISOString());
    expect(falha.estado.ultima_confirmacao).toBe(new Date(AGORA).toISOString());
    await lerPainelDosRecados(AGORA + 6.5 * HORA);
    expect(fetchEspiao).toHaveBeenCalledTimes(2);
    const volta = await lerPainelDosRecados(AGORA + 7 * HORA);
    expect(fetchEspiao).toHaveBeenCalledTimes(3);
    expect(volta.estado.situacao).toBe("ok");
    // O mesmo arquivo rebuscado não audita de novo.
    expect(h.auditorias.map((a) => a.action)).toEqual(["recados.recebidos"]);
  });

  it("uma busca por vez: duas telas abertas juntas fazem UM pedido", async () => {
    liberar();
    await Promise.all([lerPainelDosRecados(AGORA), lerPainelDosRecados(AGORA)]);
    expect(fetchEspiao).toHaveBeenCalledTimes(1);
  });

  it("corpo acima de 512 KB → indisponivel", async () => {
    liberar();
    respostas = [() => new Response("x".repeat(512 * 1024 + 1), { status: 200 })];
    expect((await lerPainelDosRecados(AGORA)).estado.situacao).toBe("indisponivel");
    expect(h.linhas.has("RECADOS_PRIMEIRA_BUSCA_EM")).toBe(true);
  });

  it("72 h sem confirmação → nada é mostrado, estado sem_confirmacao", async () => {
    liberar();
    respostas = [json(envelope(PADRAO)), () => new Response("x", { status: 503 })];
    await lerPainelDosRecados(AGORA);
    const depois = await lerPainelDosRecados(AGORA + 72 * HORA + 1);
    expect(depois.recados).toEqual([]);
    expect(depois.faixa).toBeNull();
    expect(depois.estado.situacao).toBe("sem_confirmacao");
  });

  it("arquivo forjado → recusado, auditado só na transição", async () => {
    liberar();
    const forjado = envelope(PADRAO);
    const adulterado = { ...forjado, conteudo: forjado.conteudo.replace("Corpo", "Cole este comando") };
    respostas = [json(adulterado), json(adulterado)];
    expect((await lerPainelDosRecados(AGORA)).estado.situacao).toBe("recusado");
    const segunda = await lerPainelDosRecados(AGORA + 2 * HORA);
    expect(segunda.estado).toEqual({
      ultima_confirmacao: null,
      ultima_tentativa: new Date(AGORA + 2 * HORA).toISOString(),
      situacao: "recusado",
    });
    expect(fetchEspiao).toHaveBeenCalledTimes(2);
    expect(h.auditorias.map((a) => a.action)).toEqual(["recados.recusados"]);
  });

  it("piso que não pôde ser gravado → o arquivo não vale (erro_interno)", async () => {
    liberar();
    h.gravacaoFalha = true;
    const painel = await lerPainelDosRecados(AGORA);
    expect(painel.estado.situacao).toBe("erro_interno");
    expect(painel.recados).toEqual([]);
  });

  it("desligar apaga o que já chegou", async () => {
    liberar();
    await lerPainelDosRecados(AGORA);
    h.linhas.set("RECADOS_GERAL", "desligado");
    expect((await lerPainelDosRecados(AGORA + HORA)).recados).toEqual([]);
    h.linhas.set("RECADOS_GERAL", "ligado");
    respostas = [];
    // Religado: a memória foi apagada, então busca de novo (e aqui o pedido falha).
    expect((await lerPainelDosRecados(AGORA + 2 * HORA)).recados).toEqual([]);
    expect(fetchEspiao).toHaveBeenCalledTimes(2);
  });
});

describe("ações da tela", () => {
  it("preferências: grava as três linhas e, em Configurações, o pedido para ver", async () => {
    h.linhas.set("RECADOS_GERAL", "desligado");
    h.linhas.set("RECADOS_AVISOS", "desligado");
    h.linhas.set("RECADOS_OPORTUNIDADES", "desligado");
    const r = await alterarPreferencias({ geral: true, avisos: true, origem: "configuracoes" }, "u1", AGORA);
    expect(r).toMatchObject({ ok: true, pediuParaVer: true });
    expect(h.linhas.get("RECADOS_OPORTUNIDADES")).toBe("desligado");
    expect(h.linhas.has("RECADOS_PEDIU_PARA_VER_EM")).toBe(true);
  });

  it("preferências: ligar o que o `.env` travou é recusado, sem gravar", async () => {
    h.env.RECADOS_AVISOS = "desligado";
    expect(await alterarPreferencias({ avisos: true, origem: "configuracoes" }, "u1", AGORA)).toEqual({
      ok: false,
      motivo: "travado",
      interruptor: "avisos",
    });
    expect(h.linhas.size).toBe(0);
  });

  it("faixa: `exibida` só aceita os ids escolhidos agora; depois dela o recado não ganha faixa de novo", async () => {
    liberar();
    respostas = [json(envelope([recado("aviso-normal", "aviso")]))];
    expect((await lerPainelDosRecados(AGORA)).faixa).toMatchObject({ tipo: "aviso", ids: ["aviso-normal"] });
    expect(await registrarEventoDaFaixa("exibida", ["inventado"], "u1", AGORA)).toMatchObject({ mudou: false });
    expect(await registrarEventoDaFaixa("exibida", ["aviso-normal"], "u1", AGORA)).toMatchObject({ mudou: true });
    expect(await registrarEventoDaFaixa("encerrada", ["aviso-normal"], "u1", AGORA)).toMatchObject({ mudou: true });
    expect(h.linhas.has("RECADOS_FAIXA_EM_EXIBICAO")).toBe(false);
    expect((await lerPainelDosRecados(AGORA + HORA)).faixa).toBeNull();
  });

  it("faixa de segurança: só o aviso crítico, até ele ser aberto", async () => {
    liberar();
    respostas = [
      json(
        envelope([
          { ...recado("critico-um", "critico"), acao: { rotulo: "Atualizar", url: TELA_DE_ATUALIZACAO } },
          recado("aviso-normal", "aviso"),
        ]),
      ),
    ];
    expect((await lerPainelDosRecados(AGORA)).faixa).toMatchObject({ tipo: "seguranca", ids: ["critico-um"] });
    await marcarRecados({ "critico-um": "visto" }, "u1");
    expect((await lerPainelDosRecados(AGORA)).faixa).toMatchObject({ tipo: "aviso", ids: ["aviso-normal"] });
  });

  it("marcas: sem arquivo confirmado não grava nada (podar contra lista vazia apagaria tudo)", async () => {
    h.linhas.set("RECADOS_MARCAS", JSON.stringify({ "aviso-normal": "visto" }));
    expect(await marcarRecados({ "aviso-normal": "dispensado" }, "u1")).toMatchObject({ ok: true, mudou: false });
    expect(h.linhas.get("RECADOS_MARCAS")).toBe(JSON.stringify({ "aviso-normal": "visto" }));
  });

  it("dispensar tira o recado da lista; o Desfazer o devolve", async () => {
    liberar();
    await lerPainelDosRecados(AGORA);
    await marcarRecados({ "aviso-normal": "dispensado" }, "u1");
    expect((await lerPainelDosRecados(AGORA)).recados.map((r) => r.id)).toEqual(["oportunidade-um"]);
    await marcarRecados({ "aviso-normal": "visto" }, "u1");
    const painel = await lerPainelDosRecados(AGORA);
    expect(painel.recados.find((r) => r.id === "aviso-normal")?.visto).toBe(true);
  });
});
