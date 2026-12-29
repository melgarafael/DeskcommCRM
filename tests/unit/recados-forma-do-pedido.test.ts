// @vitest-environment node
/**
 * A FORMA DO PEDIDO DOS RECADOS É UMA FRASE DO README (desenho: C9 e C15).
 *
 * O README promete, em português, o que o único pedido de rede do canal NÃO
 * leva. A promessa só vale enquanto o pedido tiver a forma que a sustenta: a URL
 * fixa (igual para todas as instalações), sem query, sem corpo, só o cabeçalho
 * `accept`. Por isso este teste prende os dois lados juntos — a frase, citada
 * literalmente, e o pedido que sai de verdade pelo `fetch`:
 *
 *  - quem apaga ou reescreve a frase reprova aqui e precisa decidir se a forma
 *    ainda a sustenta;
 *  - quem muda a forma (um parâmetro, um cabeçalho, o caminho `v1/` → `v2/`, que
 *    passaria a revelar a faixa de versão) reprova aqui e precisa revisar a frase
 *    no mesmo PR.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  env: {
    RECADOS_GERAL: "",
    RECADOS_AVISOS: "",
    RECADOS_OPORTUNIDADES: "",
    RECADOS_ORIGEM: "",
    RECADOS_CHAVE_PUBLICA: "",
  },
}));

vi.mock("@/lib/env", () => ({ env: h.env }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
vi.mock("@/lib/instalacao/config", () => ({
  linhasDaInstalacao: async () => new Map<string, string>(),
  gravarLinhasDaInstalacao: async () => true,
  gravarSeAusente: async () => null,
  voltarAoAmbiente: async () => ({ ok: true }),
}));

import { atualizarRecados, esquecerRecados, pedidoDosRecados } from "@/lib/recados/busca";
import type { EstadoDosRecados } from "@/lib/recados/estado";

/** Citada LITERALMENTE do README (seção de privacidade, item "Canal de recados"). */
const FRASE_DO_README = "O pedido não leva nome, conversa, cliente nem a versão do seu sistema.";

/** A URL que sustenta a frase: a mesma para todo mundo, sem nada da instalação. */
const URL_PROMETIDA = "https://raw.githubusercontent.com/melgarafael/recados/main/v1/publicado.json";

/** As únicas opções do `fetch` que a frase admite. Qualquer outra (body, method, keepalive…) reprova. */
const OPCOES_ADMITIDAS = new Set(["redirect", "cache", "signal", "headers"]);

/** As promessas que um pedido quebra. Vazio = o pedido cumpre a frase. */
function promessasQuebradas(url: string, init: RequestInit | undefined): string[] {
  const quebradas: string[] = [];
  if (url !== URL_PROMETIDA) quebradas.push(`URL diferente da prometida: ${url}`);
  const alvo = new URL(url);
  if (alvo.search !== "") quebradas.push(`query na URL: ${alvo.search}`);
  if (alvo.hash !== "") quebradas.push(`fragmento na URL: ${alvo.hash}`);
  if (alvo.username || alvo.password) quebradas.push("credencial na URL");

  const opcoes = init ?? {};
  for (const opcao of Object.keys(opcoes)) {
    if (!OPCOES_ADMITIDAS.has(opcao)) quebradas.push(`opção do fetch fora da forma: ${opcao}`);
  }
  if (opcoes.method !== undefined && opcoes.method.toUpperCase() !== "GET") quebradas.push(`método ${opcoes.method}`);
  if (opcoes.body !== undefined && opcoes.body !== null) quebradas.push("pedido com corpo");
  if (opcoes.redirect !== "error") quebradas.push(`redirect "${String(opcoes.redirect)}" (seguir redirect leva o pedido a outro host)`);

  const cabecalhos = [...new Headers(opcoes.headers).entries()];
  const esperados = [["accept", "application/json"]];
  if (JSON.stringify(cabecalhos) !== JSON.stringify(esperados)) {
    quebradas.push(`cabeçalhos diferentes de só accept: ${JSON.stringify(cabecalhos)}`);
  }
  return quebradas;
}

const ESTADO_JA_BUSCOU: EstadoDosRecados = {
  linhas: new Map(),
  avisoExibidoEm: null,
  estreiaFechadaEm: null,
  apresentacaoVistaEm: null,
  pediuParaVerEm: null,
  // Já buscou antes: a busca não grava a "primeira busca", e o teste olha só o pedido.
  primeiraBuscaEm: 0,
  marcas: {},
  faixaEmExibicao: null,
  ultimaFaixaOportunidadeEm: null,
  revogadas: new Set(),
  pisos: new Map(),
};

beforeEach(() => {
  esquecerRecados();
  h.env.RECADOS_ORIGEM = "";
  h.env.RECADOS_CHAVE_PUBLICA = "";
});

afterEach(() => {
  vi.restoreAllMocks();
  esquecerRecados();
});

describe("a forma do pedido dos recados é a frase do README", () => {
  it("a frase está no README, literalmente", () => {
    const readme = readFileSync(path.join(process.cwd(), "README.md"), "utf8").replace(/\s+/g, " ");
    expect(readme, "a frase que este teste sustenta sumiu do README: reveja a promessa e a forma do pedido juntas").toContain(
      FRASE_DO_README,
    );
  });

  it("pedidoDosRecados(), sem RECADOS_ORIGEM, cumpre a frase", () => {
    const { url, init } = pedidoDosRecados();
    expect(promessasQuebradas(url, init)).toEqual([]);
  });

  it("o pedido que sai de verdade pelo fetch cumpre a frase", async () => {
    // Uma chave qualquer só para o canal sair do estado dormente; a resposta 404
    // encerra a busca antes de qualquer verificação.
    h.env.RECADOS_CHAVE_PUBLICA = "chave-de-teste";
    const fetchEspiao = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));

    await atualizarRecados(ESTADO_JA_BUSCOU, Date.now());

    expect(fetchEspiao).toHaveBeenCalledTimes(1);
    const [entrada, init] = fetchEspiao.mock.calls[0] ?? [];
    expect(promessasQuebradas(String(entrada), init)).toEqual([]);
  });

  it("controle positivo: a régua reprova um pedido que identificaria a instalação", () => {
    const { init } = pedidoDosRecados();
    const casos: Array<[string, string, RequestInit]> = [
      ["parâmetro identificador", `${URL_PROMETIDA}?instalacao=crm.cliente.com.br`, init],
      ["caminho de outra faixa de versão", URL_PROMETIDA.replace("/v1/", "/v2/"), init],
      ["cabeçalho com a versão", URL_PROMETIDA, { ...init, headers: { accept: "application/json", "x-versao": "1.170.0" } }],
      ["corpo", URL_PROMETIDA, { ...init, method: "POST", body: "{}" }],
      ["seguir redirect", URL_PROMETIDA, { ...init, redirect: "follow" }],
    ];
    for (const [caso, url, opcoes] of casos) {
      expect(promessasQuebradas(url, opcoes), caso).not.toEqual([]);
    }
  });
});
