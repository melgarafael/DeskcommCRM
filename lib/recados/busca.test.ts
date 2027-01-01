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
  /** As linhas que o banco recusa gravar. */
  naoGrava: new Set<string>(),
  /** Roda UMA vez entre a leitura e a gravação do verificador: é o outro processo do app gravando. */
  noMeio: null as null | (() => void),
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
  /** A lista embutida esvaziada, como num fork que não quer canal nenhum. */
  semChaveNenhuma: false,
}));

vi.mock("@/lib/env", () => ({ env: h.env }));
// A lista embutida tem as chaves do mantenedor; "nenhuma chave" só existe se ligada aqui.
vi.mock("./chaves", async (original) => {
  const real = await original<typeof Chaves>();
  const emVigor = () => (h.semChaveNenhuma ? [] : real.chavesEmVigor());
  return { ...real, chavesEmVigor: emVigor, canalAtivo: () => emVigor().length > 0 };
});
vi.mock("@/lib/audit", () => ({
  audit: async (entrada: { action: string; metadata?: Record<string, unknown> }) => {
    h.auditorias.push(entrada);
  },
}));
vi.mock("@/lib/branding/instalacao", () => ({
  marcaDaInstalacaoOuErro: async () =>
    h.marca === "erro" ? "erro" : h.marca === "propria" ? { app_name: "Acme CRM", logo_url: null } : null,
}));
vi.mock("@/lib/instalacao/config", () => {
  const oOutroProcessoGrava = () => {
    const grava = h.noMeio;
    h.noMeio = null;
    grava?.();
  };
  return {
    linhasDaInstalacao: async (chaves: readonly string[]) => {
      h.leituras += 1;
      return h.leituraFalha ? "erro" : new Map([...h.linhas].filter(([chave]) => chaves.includes(chave)));
    },
    gravarLinhasDaInstalacao: async (valores: Record<string, string>) => {
      if (Object.keys(valores).some((chave) => h.naoGrava.has(chave))) return false;
      for (const [chave, valor] of Object.entries(valores)) h.linhas.set(chave, valor);
      return true;
    },
    gravarSeAusente: async (chave: string, valor: string) => {
      if (h.naoGrava.has(chave)) return null;
      if (chave === "RECADOS_VERIFICADOR") oOutroProcessoGrava();
      if (!h.linhas.has(chave)) h.linhas.set(chave, valor);
      return h.linhas.get(chave) ?? null;
    },
    trocarLinhaDaInstalacao: async (chave: string, anterior: string, novo: string) => {
      if (h.naoGrava.has(chave)) return "erro";
      oOutroProcessoGrava();
      if (h.linhas.get(chave) !== anterior) return false;
      h.linhas.set(chave, novo);
      return true;
    },
    voltarAoAmbiente: async (chave: string) => {
      h.linhas.delete(chave);
      return { ok: true };
    },
  };
});

import { DEFAULT_APP_NAME, enderecoDoPedidoDeEstrela } from "@/lib/branding";

import { alterarPreferencias, marcarRecados, registrarEventoDaEstreia, registrarEventoDaFaixa } from "./acoes";
import type * as Chaves from "./chaves";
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
  h.naoGrava.clear();
  h.noMeio = null;
  h.marca = "produto";
  h.env.RECADOS_GERAL = "";
  h.env.RECADOS_AVISOS = "";
  h.env.RECADOS_OPORTUNIDADES = "";
  h.env.RECADOS_ORIGEM = "";
  h.env.RECADOS_CHAVE_PUBLICA = SPKI;
  h.semChaveNenhuma = false;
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
    h.semChaveNenhuma = true;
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

  it.each(["desligado", "off", "FALSE", "0", "deligado"])("`.env` com %j vence o banco ligado: travado, e zero pedido", async (valor) => {
    liberar();
    h.linhas.set("RECADOS_GERAL", "ligado");
    h.env.RECADOS_GERAL = valor;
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

  it("aceita, mostra, persiste a marca de piso, grava a primeira busca e audita o conteúdo novo", async () => {
    liberar();
    const painel = await lerPainelDosRecados(AGORA);
    expect(painel.estado.situacao).toBe("ok");
    expect(painel.recados.map((r) => r.id)).toEqual(["aviso-normal", "oportunidade-um"]);
    expect(painel.faixa).toMatchObject({ tipo: "contagem", avisos: 1, oportunidades: 1 });
    expect(painel.estreia.ja_buscou).toBe(true);
    expect(verificador()).toEqual({ pisos: { LOCAL: "2027-01-12T13:00:00.000Z" }, revogadas: [] });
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

  it("a primeira busca que não pôde ser registrada NÃO sai: zero pedido, e a tela segue dizendo que nunca buscou", async () => {
    liberar();
    h.naoGrava.add("RECADOS_PRIMEIRA_BUSCA_EM");
    const painel = await lerPainelDosRecados(AGORA);
    expect(fetchEspiao).not.toHaveBeenCalled();
    expect(painel.estreia.ja_buscou).toBe(false);
    expect(painel.estado).toEqual({ ultima_confirmacao: null, ultima_tentativa: null, situacao: "nunca_buscou" });
    // O registro voltou a gravar: a busca sai, sem esperar a hora de uma falha.
    h.naoGrava.clear();
    expect((await lerPainelDosRecados(AGORA + 1)).estreia.ja_buscou).toBe(true);
    expect(fetchEspiao).toHaveBeenCalledTimes(1);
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

const VERIFICADOR = "RECADOS_VERIFICADOR";
const MEIO_DIA = "2027-01-12T12:00:00Z";
const DEZENOVE = "2027-01-12T19:00:00Z";
const DE_ANTES = envelope([recado("retirado", "aviso")], MEIO_DIA);
const DAS_DEZENOVE = envelope([recado("das-dezenove", "aviso")], DEZENOVE);
const hora = (ms: number) => new Date(ms).toISOString();

function verificador(): unknown {
  const linha = h.linhas.get(VERIFICADOR);
  return linha === undefined ? null : JSON.parse(linha);
}

describe("o piso: arquivo mais velho que o já aceito não vale", () => {
  it("→ replay: o conteúdo retirado não volta, não audita, e a confirmação das 72 h NÃO é renovada", async () => {
    liberar();
    respostas = [json(envelope(PADRAO)), json(DE_ANTES), json(DE_ANTES)];
    await lerPainelDosRecados(AGORA);
    const depois = await lerPainelDosRecados(AGORA + 6 * HORA);
    expect(depois.estado).toEqual({
      ultima_confirmacao: hora(AGORA),
      ultima_tentativa: hora(AGORA + 6 * HORA),
      situacao: "replay",
    });
    expect(depois.recados.map((r) => r.id)).toEqual(["aviso-normal", "oportunidade-um"]);
    expect(h.auditorias.map((a) => a.action)).toEqual(["recados.recebidos"]);
    expect(verificador()).toEqual({ pisos: { LOCAL: "2027-01-12T13:00:00.000Z" }, revogadas: [] });
    // Servido sem parar, o arquivo velho não segura nada no ar: 72 h depois da ÚLTIMA
    // confirmação de verdade, a tela deixa de mostrar.
    const fim = await lerPainelDosRecados(AGORA + 72 * HORA + 1);
    expect(fetchEspiao).toHaveBeenCalledTimes(3);
    expect(fim.estado.situacao).toBe("sem_confirmacao");
    expect(fim.recados).toEqual([]);
  });

  it("o piso mora no banco: depois de um reinício do processo, o arquivo velho continua barrado", async () => {
    liberar();
    respostas = [json(envelope(PADRAO)), json(DE_ANTES), json(envelope(PADRAO))];
    await lerPainelDosRecados(AGORA);
    esquecerRecados(); // o processo reiniciou: a memória se foi, o banco não
    const barrado = await lerPainelDosRecados(AGORA + HORA);
    expect(barrado.estado.situacao).toBe("replay");
    expect(barrado.recados).toEqual([]);
    // O MESMO arquivo de antes do reinício volta a valer, sem contar como novidade.
    const volta = await lerPainelDosRecados(AGORA + 2 * HORA);
    expect(volta.estado.situacao).toBe("ok");
    expect(volta.recados).toHaveLength(2);
    expect(h.auditorias.map((a) => a.action)).toEqual(["recados.recebidos"]);
  });

  it("marca que não pôde ser gravada → o arquivo não vale (erro_interno), na primeira gravação e nas seguintes", async () => {
    liberar();
    h.naoGrava.add(VERIFICADOR);
    const primeira = await lerPainelDosRecados(AGORA);
    expect(primeira.estado.situacao).toBe("erro_interno");
    expect(primeira.recados).toEqual([]);
    expect(h.linhas.has(VERIFICADOR)).toBe(false);

    h.naoGrava.clear();
    respostas = [json(envelope(PADRAO)), json(DAS_DEZENOVE), json(envelope(PADRAO))];
    await lerPainelDosRecados(AGORA + HORA);
    const antes = h.linhas.get(VERIFICADOR);
    h.naoGrava.add(VERIFICADOR);
    const seguinte = await lerPainelDosRecados(AGORA + 7 * HORA);
    expect(seguinte.estado.situacao).toBe("erro_interno");
    expect(seguinte.recados.map((r) => r.id)).toEqual(["aviso-normal", "oportunidade-um"]);
    expect(h.linhas.get(VERIFICADOR)).toBe(antes);
    expect(h.auditorias.map((a) => a.action)).toEqual(["recados.recebidos"]);

    // Nem o mesmo arquivo de antes é confirmado sem o banco: a confirmação fica onde estava.
    const oMesmo = await lerPainelDosRecados(AGORA + 8 * HORA);
    expect(oMesmo.estado).toEqual({
      ultima_confirmacao: hora(AGORA + HORA),
      ultima_tentativa: hora(AGORA + 8 * HORA),
      situacao: "erro_interno",
    });
  });
});

describe("o piso com dois processos do app", () => {
  const DO_OUTRO = JSON.stringify({ pisos: { LOCAL: "2027-01-12T20:00:00.000Z" }, revogadas: [] });

  it("o outro gravou um arquivo mais novo entre a leitura e a gravação deste: este verifica de novo e NÃO regride o piso", async () => {
    liberar();
    respostas = [json(envelope(PADRAO)), json(DAS_DEZENOVE)];
    await lerPainelDosRecados(AGORA);
    h.noMeio = () => h.linhas.set(VERIFICADOR, DO_OUTRO);
    const painel = await lerPainelDosRecados(AGORA + 6 * HORA);
    expect(painel.estado.situacao).toBe("replay");
    expect(h.linhas.get(VERIFICADOR)).toBe(DO_OUTRO);
    expect(painel.recados.map((r) => r.id)).toEqual(["aviso-normal", "oportunidade-um"]);
  });

  it("o MESMO arquivo rebuscado também é conferido contra o banco: se o outro aceitou um mais novo no meio, este não confirma o antigo", async () => {
    liberar();
    respostas = [json(envelope(PADRAO)), json(envelope(PADRAO))];
    await lerPainelDosRecados(AGORA);
    h.noMeio = () => h.linhas.set(VERIFICADOR, DO_OUTRO);
    const painel = await lerPainelDosRecados(AGORA + 6 * HORA);
    expect(painel.estado).toEqual({
      ultima_confirmacao: hora(AGORA),
      ultima_tentativa: hora(AGORA + 6 * HORA),
      situacao: "replay",
    });
    expect(h.linhas.get(VERIFICADOR)).toBe(DO_OUTRO);
  });

  it("os dois na primeira busca: quem chega depois verifica contra o que o primeiro gravou", async () => {
    liberar();
    respostas = [json(DAS_DEZENOVE)];
    h.noMeio = () => h.linhas.set(VERIFICADOR, DO_OUTRO);
    const painel = await lerPainelDosRecados(AGORA + 6 * HORA);
    expect(painel.estado.situacao).toBe("replay");
    expect(h.linhas.get(VERIFICADOR)).toBe(DO_OUTRO);
    expect(painel.recados).toEqual([]);
  });

  it("o outro gravou algo que não barra este arquivo: aceito, e a gravação soma em vez de sobrescrever", async () => {
    liberar();
    respostas = [json(envelope(PADRAO)), json(DAS_DEZENOVE)];
    await lerPainelDosRecados(AGORA);
    h.noMeio = () =>
      h.linhas.set(
        VERIFICADOR,
        JSON.stringify({ pisos: { LOCAL: "2027-01-12T13:00:00.000Z", R9: "2027-01-12T10:00:00.000Z" }, revogadas: ["R8"] }),
      );
    const painel = await lerPainelDosRecados(AGORA + 6 * HORA);
    expect(painel.estado.situacao).toBe("ok");
    expect(painel.recados.map((r) => r.id)).toEqual(["das-dezenove"]);
    expect(verificador()).toEqual({
      pisos: { LOCAL: "2027-01-12T19:00:00.000Z", R9: "2027-01-12T10:00:00.000Z" },
      revogadas: ["R8"],
    });
  });

  it("a disputa que não acaba → o arquivo não vale (erro_interno), em vez de gravar por cima", async () => {
    liberar();
    respostas = [json(envelope(PADRAO)), json(DAS_DEZENOVE)];
    await lerPainelDosRecados(AGORA);
    let vezes = 0;
    const mexer = () => {
      vezes += 1;
      h.linhas.set(VERIFICADOR, JSON.stringify({ pisos: { LOCAL: "2027-01-12T13:00:00.000Z" }, revogadas: [`X${vezes}`] }));
      h.noMeio = mexer;
    };
    h.noMeio = mexer;
    const painel = await lerPainelDosRecados(AGORA + 6 * HORA);
    expect(painel.estado.situacao).toBe("erro_interno");
    expect(vezes).toBe(3);
    expect(verificador()).toEqual({ pisos: { LOCAL: "2027-01-12T13:00:00.000Z" }, revogadas: ["X3"] });
    expect(painel.recados.map((r) => r.id)).toEqual(["aviso-normal", "oportunidade-um"]);
  });
});

describe("o estado do verificador gravado no formato anterior", () => {
  it("a linha de piso por chave continua barrando o arquivo mais velho, e o próximo aceite grava no formato atual", async () => {
    liberar();
    h.linhas.set("RECADOS_PISO_LOCAL", "2027-01-12T13:00:00.000Z");
    respostas = [json(DE_ANTES), json(envelope(PADRAO, "2027-01-12T13:30:00Z"))];
    expect((await lerPainelDosRecados(AGORA)).estado.situacao).toBe("replay");
    expect((await lerPainelDosRecados(AGORA + 2 * HORA)).estado.situacao).toBe("ok");
    expect(verificador()).toEqual({ pisos: { LOCAL: "2027-01-12T13:30:00.000Z" }, revogadas: [] });
  });

  it("a lista de chaves revogadas continua valendo", async () => {
    liberar();
    h.linhas.set("RECADOS_CHAVES_REVOGADAS", "R7, LOCAL");
    expect((await lerPainelDosRecados(AGORA)).estado.situacao).toBe("recusado");
  });

  it("com os dois formatos no banco, vale a marca MAIOR", async () => {
    liberar();
    h.linhas.set("RECADOS_PISO_LOCAL", "2027-01-12T13:00:00.000Z");
    h.linhas.set(VERIFICADOR, JSON.stringify({ pisos: { LOCAL: "2027-01-12T11:00:00.000Z" }, revogadas: [] }));
    respostas = [json(DE_ANTES)];
    expect((await lerPainelDosRecados(AGORA)).estado.situacao).toBe("replay");
  });

  it("linha do verificador ilegível → vale como vazia, e o próximo aceite a refaz", async () => {
    liberar();
    h.linhas.set(VERIFICADOR, "{não é json");
    expect((await lerPainelDosRecados(AGORA)).estado.situacao).toBe("ok");
    expect(verificador()).toEqual({ pisos: { LOCAL: "2027-01-12T13:00:00.000Z" }, revogadas: [] });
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
    await marcarRecados({ "critico-um": "visto" });
    expect((await lerPainelDosRecados(AGORA)).faixa).toMatchObject({ tipo: "aviso", ids: ["aviso-normal"] });
  });

  it("recado com id igual ao nome de algo que todo objeto herda: faixa de segurança, marca em lote e leitura de volta", async () => {
    liberar();
    respostas = [json(envelope([recado("constructor", "critico"), recado("aviso-normal", "aviso")]))];
    const antes = await lerPainelDosRecados(AGORA);
    expect(antes.faixa).toMatchObject({ tipo: "seguranca", ids: ["constructor"] });
    expect(antes.recados.map((r) => [r.id, r.visto])).toEqual([
      ["constructor", false],
      ["aviso-normal", false],
    ]);
    // `string`, e não o literal: com o literal o TypeScript lê a chave como o `constructor` herdado.
    const herdado = "constructor" as string;
    const marcou = await marcarRecados({ [herdado]: "visto", "aviso-normal": "visto" });
    expect(marcou).toMatchObject({ ok: true, mudou: true });
    expect(marcou.ok && Object.keys(marcou.aplicadas)).toEqual(["constructor", "aviso-normal"]);
    const depois = await lerPainelDosRecados(AGORA);
    expect(depois.faixa).toBeNull();
    expect(depois.recados.map((r) => [r.id, r.visto])).toEqual([
      ["constructor", true],
      ["aviso-normal", true],
    ]);
  });

  it("marcas: sem arquivo confirmado não grava nada (podar contra lista vazia apagaria tudo)", async () => {
    h.linhas.set("RECADOS_MARCAS", JSON.stringify({ "aviso-normal": "visto" }));
    expect(await marcarRecados({ "aviso-normal": "dispensado" })).toMatchObject({ ok: true, mudou: false });
    expect(h.linhas.get("RECADOS_MARCAS")).toBe(JSON.stringify({ "aviso-normal": "visto" }));
  });

  it("dispensar tira o recado da lista; o Desfazer o devolve", async () => {
    liberar();
    await lerPainelDosRecados(AGORA);
    await marcarRecados({ "aviso-normal": "dispensado" });
    expect((await lerPainelDosRecados(AGORA)).recados.map((r) => r.id)).toEqual(["oportunidade-um"]);
    await marcarRecados({ "aviso-normal": "visto" });
    const painel = await lerPainelDosRecados(AGORA);
    expect(painel.recados.find((r) => r.id === "aviso-normal")?.visto).toBe(true);
  });
});
