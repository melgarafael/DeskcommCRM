/**
 * A PROVA DA SAÍDA (#4916, F3) — e o caso que o #5829 deixou passar.
 *
 * O que se mede aqui é a DIFERENÇA entre o IP direto e o IP pelo proxy: proxy
 * configurado mas não usado tem de REPROVAR, e é exatamente o caso que toda a
 * suíte do #5829 (config, precedência, PATCH) aprova.
 *
 * Nenhum teste sai à rede: a função recebe o transporte. O caso real (proxy
 * público encaminhando `GET http://…` em absolute-form) está descrito em
 * `transporteHttp`, e os dois últimos casos exercitam o transporte de verdade
 * contra servidores locais — inclusive o 407 de credencial recusada.
 */
import dns, { type LookupAddress } from "node:dns";
import { createServer, request as httpRequest, type Server } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ECHO_PADRAO,
  extrairSaidaDoCorpo,
  lerSaidaGravada,
  saidaEhDoProxy,
  testarSaidaDoCanal,
  transporteHttp,
  verificarSaidaPeloProxy,
  type RespostaDoEco,
  type TransporteDeSaida,
} from "@/lib/channels/saida-pelo-proxy";
import type { ProxyDeSaida } from "@/lib/channels/proxy-de-saida";
import type { SupabaseClient } from "@supabase/supabase-js";
import type * as ModuloDoDns from "node:dns/promises";

/** Dublê do DNS que a conferência de destino consulta (`resolverDestinosPublicos`). */
const dnsDaConferencia = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", async (original) => {
  const real = await original<typeof ModuloDoDns>();
  return { ...real, lookup: dnsDaConferencia, default: { ...real, lookup: dnsDaConferencia } };
});

/** Os endereços que a conferência aprovou para os proxies locais dos testes. */
const local: LookupAddress[] = [{ address: "127.0.0.1", family: 4 }];

const proxyHttp: ProxyDeSaida = { scheme: "http", servidor: "203.0.113.9:3128", usuario: null, senha: null };

/** O transporte de mentira: uma resposta por chamada, na ordem direta → proxy. */
function transporteDe(
  direta: RespostaDoEco | Error,
  peloProxy: RespostaDoEco | Error = new Error("não deveria ser chamado"),
): { transporte: TransporteDeSaida; chamadas: Array<[string, ProxyDeSaida | null]> } {
  const chamadas: Array<[string, ProxyDeSaida | null]> = [];
  const transporte: TransporteDeSaida = async (url, proxy) => {
    chamadas.push([url, proxy]);
    const resposta = proxy ? peloProxy : direta;
    if (resposta instanceof Error) throw resposta;
    return resposta;
  };
  return { transporte, chamadas };
}

const eco = (corpo: unknown, status = 200): RespostaDoEco => ({ status, corpo: JSON.stringify(corpo) });

describe("verificar a saída pelo proxy (#4916, F3)", () => {
  it("tráfego pelo proxy: PASSA e mostra o IP observado e a cidade", async () => {
    const { transporte, chamadas } = transporteDe(
      eco({ status: "success", query: "198.51.100.7", country: "Brazil" }),
      eco({ status: "success", query: "203.0.113.9", city: "Curitiba", regionName: "Paraná", country: "Brazil" }),
    );

    const resultado = await verificarSaidaPeloProxy(proxyHttp, transporte);

    expect(resultado).toEqual({
      ok: true,
      ip: "203.0.113.9",
      ipDireto: "198.51.100.7",
      cidade: "Curitiba",
      uf: "Paraná",
      pais: "Brazil",
    });
    // As duas chamadas foram feitas no MESMO endereço; só o proxy muda.
    expect(chamadas[0]?.[1]).toBeNull();
    expect(chamadas[1]?.[1]).toBe(proxyHttp);
    expect(chamadas[0]?.[0]).toBe(chamadas[1]?.[0]);
  });

  it("tráfego que NÃO passou pelo proxy: ACUSA, mesmo com o proxy configurado", async () => {
    const { transporte } = transporteDe(
      eco({ query: "198.51.100.7", country: "Brazil" }),
      eco({ query: "198.51.100.7", country: "Brazil" }),
    );

    const resultado = await verificarSaidaPeloProxy(proxyHttp, transporte);

    expect(resultado.ok).toBe(false);
    expect(resultado).toMatchObject({
      motivo: "nao_passou_pelo_proxy",
      ipDireto: "198.51.100.7",
      ipObservado: "198.51.100.7",
    });
  });

  it("cidade desconhecida NÃO vira palpite: passa com a cidade nula", async () => {
    const { transporte } = transporteDe(
      eco({ query: "198.51.100.7" }),
      eco({ query: "203.0.113.9" }),
    );

    const resultado = await verificarSaidaPeloProxy(proxyHttp, transporte);

    expect(resultado).toMatchObject({ ok: true, ip: "203.0.113.9", cidade: null, uf: null, pais: null });
  });

  it("sem proxy não há o que provar: `sem_proxy`, sem chamada nenhuma", async () => {
    const { transporte, chamadas } = transporteDe(eco({ query: "198.51.100.7" }));

    const resultado = await verificarSaidaPeloProxy(null, transporte);

    expect(resultado).toMatchObject({ ok: false, motivo: "sem_proxy" });
    expect(chamadas).toHaveLength(0);
  });

  it("socks5 não é testável pelo transporte http: recusa em vez de fingir", async () => {
    const { transporte, chamadas } = transporteDe(eco({ query: "198.51.100.7" }));
    const socks: ProxyDeSaida = { scheme: "socks5", servidor: "203.0.113.9:1080", usuario: null, senha: null };

    const resultado = await verificarSaidaPeloProxy(socks, transporte);

    expect(resultado).toMatchObject({ ok: false, motivo: "esquema_nao_testavel" });
    expect(chamadas).toHaveLength(0);
  });

  it("proxy fora do ar: acusa `proxy_indisponivel` e mantém a linha de base", async () => {
    const { transporte } = transporteDe(eco({ query: "198.51.100.7" }), new Error("ECONNREFUSED"));

    const resultado = await verificarSaidaPeloProxy(proxyHttp, transporte);

    expect(resultado).toMatchObject({ ok: false, motivo: "proxy_indisponivel", ipDireto: "198.51.100.7" });
  });

  it("linha de base indisponível: NÃO declara 'passou' por não ter medido", async () => {
    const { transporte, chamadas } = transporteDe(new Error("sem rota"), eco({ query: "203.0.113.9" }));

    const resultado = await verificarSaidaPeloProxy(proxyHttp, transporte);

    expect(resultado).toMatchObject({ ok: false, motivo: "identidade_indisponivel" });
    // A segunda chamada nem acontece: sem linha de base, comparação não existe.
    expect(chamadas).toHaveLength(1);
  });

  it("proxy que recusa a credencial (407) vira `proxy_recusou`", async () => {
    const { transporte } = transporteDe(eco({ query: "198.51.100.7" }), { status: 407, corpo: "" });

    const resultado = await verificarSaidaPeloProxy(proxyHttp, transporte);

    expect(resultado).toMatchObject({ ok: false, motivo: "proxy_recusou" });
  });

  it("eco respondendo 'fail' com HTTP 200 não é medição", async () => {
    const { transporte } = transporteDe(
      eco({ query: "198.51.100.7" }),
      eco({ status: "fail", message: "reserved range" }),
    );

    const resultado = await verificarSaidaPeloProxy(proxyHttp, transporte);

    expect(resultado).toMatchObject({ ok: false, motivo: "resposta_invalida" });
  });
});

describe("extrair a saída do corpo do eco (#4916, F5)", () => {
  it("ip-api: `query` + cidade/UF/país", () => {
    expect(extrairSaidaDoCorpo('{"status":"success","query":"203.0.113.9","city":"Curitiba","regionName":"Paraná","country":"Brazil"}'))
      .toEqual({ ip: "203.0.113.9", cidade: "Curitiba", uf: "Paraná", pais: "Brazil" });
  });

  it("ipwho.is: `ip` + region/country", () => {
    expect(extrairSaidaDoCorpo('{"ip":"203.0.113.9","success":true,"city":"Curitiba","region":"Paraná","country":"Brazil"}'))
      .toEqual({ ip: "203.0.113.9", cidade: "Curitiba", uf: "Paraná", pais: "Brazil" });
  });

  it("IP cru em texto continua servindo (só o IP)", () => {
    expect(extrairSaidaDoCorpo(" 203.0.113.9\n")).toEqual({ ip: "203.0.113.9", cidade: null, uf: null, pais: null });
  });

  it.each([
    ["vazio", ""],
    ["HTML de portal cativo", "<html>login</html>"],
    ["JSON sem IP", '{"status":"success","city":"Curitiba"}'],
    ["IP inválido", '{"query":"não-é-ip"}'],
    ["falha declarada", '{"status":"fail","message":"quota"}'],
  ])("não inventa saída para %s", (_nome, corpo) => {
    expect(extrairSaidaDoCorpo(corpo)).toBeNull();
  });
});

describe("o resultado gravado no canal (#4916, F5)", () => {
  it("lê o que a rota guardou", () => {
    expect(lerSaidaGravada({
      proxy_saida: { ip: "203.0.113.9", cidade: "Curitiba", uf: "Paraná", pais: "Brazil", em: "2026-12-08T01:02:03.000Z" },
    })).toEqual({
      ip: "203.0.113.9", cidade: "Curitiba", uf: "Paraná", pais: "Brazil", em: "2026-12-08T01:02:03.000Z",
      scheme: null, servidor: null, usuario: null,
    });
  });

  it("a medição só vale para o proxy medido: trocar servidor, esquema ou usuário a invalida", () => {
    const saida = lerSaidaGravada({
      proxy_saida: { ip: "203.0.113.9", em: "2026-12-08T01:02:03.000Z", scheme: "http", servidor: "203.0.113.9:3128", usuario: "numero" },
    })!;
    expect(saidaEhDoProxy(saida, { scheme: "http", servidor: "203.0.113.9:3128", usuario: "numero" })).toBe(true);
    expect(saidaEhDoProxy(saida, { scheme: "http", servidor: "198.51.100.20:3128", usuario: "numero" })).toBe(false);
    expect(saidaEhDoProxy(saida, { scheme: "https", servidor: "203.0.113.9:3128", usuario: "numero" })).toBe(false);
    expect(saidaEhDoProxy(saida, { scheme: "http", servidor: "203.0.113.9:3128", usuario: null })).toBe(false);
    expect(saidaEhDoProxy(saida, null)).toBe(false);
    // Medição gravada antes do vínculo existir não descreve proxy nenhum.
    expect(saidaEhDoProxy(lerSaidaGravada({ proxy_saida: { ip: "203.0.113.9" } })!, proxyHttp)).toBe(false);
  });

  it.each([
    ["metadata ausente", null],
    ["sem a chave", { proxy: { servidor: "203.0.113.9:3128" } }],
    ["forma errada", { proxy_saida: { cidade: "Curitiba" } }],
    ["texto solto", { proxy_saida: "203.0.113.9" }],
  ])("%s = ausente, nunca cidade inventada", (_nome, metadata) => {
    expect(lerSaidaGravada(metadata)).toBeNull();
  });

  it("o eco padrão é http e devolve só o IP (sem faixa de uso não comercial)", () => {
    expect(ECHO_PADRAO).toBe("http://api.ipify.org/?format=json");
    // A forma que ele devolve é aceita, e a cidade fica nula — nunca palpite.
    expect(extrairSaidaDoCorpo('{"ip":"203.0.113.9"}')).toEqual({ ip: "203.0.113.9", cidade: null, uf: null, pais: null });
  });
});

describe("o teste confere o destino do proxy, como a conexão confere (#4916)", () => {
  /** Dublê mínimo: o canal com o proxy plantado, e nada de update esperado. */
  function bancoCom(servidor: string) {
    const updates: unknown[] = [];
    const db = {
      from: (tabela: string) => {
        const builder = {
          select: () => builder,
          eq: () => builder,
          is: () => builder,
          update: (patch: unknown) => { updates.push(patch); return builder; },
          maybeSingle: async () => ({
            data: tabela === "organizations"
              ? { settings: {} }
              : { metadata: { proxy: { scheme: "http", servidor, usuario: null } } },
            error: null,
          }),
        };
        return builder;
      },
    } as unknown as SupabaseClient;
    return { db, updates };
  }

  it.each(["127.0.0.1:3128", "10.0.0.5:8080"])("proxy em %s: `destino_recusado`, sem nenhuma conexão", async (servidor) => {
    const transporte = vi.fn<TransporteDeSaida>();
    const { db, updates } = bancoCom(servidor);

    const resultado = await testarSaidaDoCanal(db, "org", "canal", transporte, "http://eco.invalid/");

    expect(resultado).toMatchObject({ ok: false, motivo: "destino_recusado" });
    expect(transporte).toHaveBeenCalledTimes(0);
    expect(updates).toHaveLength(0);
  });

  it("o teste de saída conecta no mesmo endereço que a checagem aprovou: o DNS é consultado uma vez", async () => {
    // 1ª resposta pública, 2ª privada: só a 1ª pode chegar à conexão.
    dnsDaConferencia
      .mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }])
      .mockResolvedValueOnce([{ address: "10.0.0.8", family: 4 }]);
    const recebidos: Array<LookupAddress[] | null | undefined> = [];
    const transporte: TransporteDeSaida = async (_url, proxy, enderecosDoProxy) => {
      if (proxy) recebidos.push(enderecosDoProxy);
      return eco({ ip: proxy ? "203.0.113.9" : "198.51.100.7" });
    };
    const { db } = bancoCom("proxy.exemplo.com:3128");

    const resultado = await testarSaidaDoCanal(db, "org", "canal", transporte, "http://eco.invalid/");

    expect(resultado).toMatchObject({ ok: true, ip: "203.0.113.9" });
    expect(recebidos).toEqual([[{ address: "93.184.216.34", family: 4 }]]);
    expect(dnsDaConferencia).toHaveBeenCalledTimes(1);
    expect(dnsDaConferencia).toHaveBeenCalledWith("proxy.exemplo.com", { all: true, verbatim: true });
  });
});

describe("transporteHttp: o pedido real por um proxy http (#4916, F3)", () => {
  const servidores: Server[] = [];

  afterEach(async () => {
    await Promise.all(servidores.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  });

  function escutar(handler: Parameters<typeof createServer>[1]): Promise<number> {
    return new Promise((resolve) => {
      const servidor = createServer(handler);
      servidores.push(servidor);
      servidor.listen(0, "127.0.0.1", () => {
        const endereco = servidor.address();
        resolve(typeof endereco === "object" && endereco ? endereco.port : 0);
      });
    });
  }

  it("sem proxy, o caminho vai relativo; com proxy, ABSOLUTO e com a credencial", async () => {
    const portasVistas: string[] = [];
    const portaEco = await escutar((req, res) => {
      portasVistas.push(req.url ?? "");
      res.setHeader("content-type", "application/json");
      res.end('{"query":"198.51.100.7"}');
    });

    const urlEco = `http://127.0.0.1:${portaEco}/eco`;

    // Direto: o servidor recebe só o caminho.
    expect((await transporteHttp(urlEco, null)).corpo).toContain("198.51.100.7");
    expect(portasVistas.at(-1)).toBe("/eco");

    // Pelo proxy: o proxy recebe o endereço ABSOLUTO (absolute-form) e, com
    // usuário, o `Proxy-Authorization`.
    let cabecalho: string | undefined;
    let caminhoAbsoluto = "";
    const portaProxy = await escutar((req, res) => {
      caminhoAbsoluto = req.url ?? "";
      cabecalho = req.headers["proxy-authorization"] as string | undefined;
      const alvo = httpRequest(caminhoAbsoluto, (resposta) => {
        res.statusCode = resposta.statusCode ?? 502;
        resposta.pipe(res);
      });
      alvo.on("error", () => {
        res.statusCode = 502;
        res.end();
      });
      alvo.end();
    });

    const comCredencial: ProxyDeSaida = {
      scheme: "http",
      servidor: `127.0.0.1:${portaProxy}`,
      usuario: "numero",
      senha: "segredo",
    };
    const resposta = await transporteHttp(urlEco, comCredencial, local);

    expect(resposta.status).toBe(200);
    expect(resposta.corpo).toContain("198.51.100.7");
    expect(caminhoAbsoluto).toBe(urlEco);
    expect(cabecalho).toBe(`Basic ${Buffer.from("numero:segredo").toString("base64")}`);
  });

  it("407 do proxy chega como status — e vira `proxy_recusou` na verificação", async () => {
    const portaEco = await escutar((_req, res) => res.end('{"query":"198.51.100.7"}'));
    const portaProxy = await escutar((_req, res) => {
      res.statusCode = 407;
      res.end("proxy authentication required");
    });
    const semCredencial: ProxyDeSaida = { scheme: "http", servidor: `127.0.0.1:${portaProxy}`, usuario: null, senha: null };

    const transporte = vi.fn(transporteHttp);
    const resultado = await verificarSaidaPeloProxy(
      semCredencial,
      transporte,
      `http://127.0.0.1:${portaEco}/eco`,
      local,
    );

    expect(resultado).toMatchObject({ ok: false, motivo: "proxy_recusou" });
  });

  it("o proxy por NOME conecta nos endereços conferidos, sem resolver o nome de novo", async () => {
    let pedidosNoProxy = 0;
    const portaProxy = await escutar((_req, res) => {
      pedidosNoProxy += 1;
      res.end('{"ip":"203.0.113.9"}');
    });
    // Uma segunda resolução devolveria OUTRO endereço; a conexão não pode consultá-la.
    const segundaResolucao = vi.spyOn(dns, "lookup").mockImplementation(((
      _host: string,
      _opcoes: unknown,
      callback: (erro: Error | null, endereco: string, familia: number) => void,
    ) => callback(null, "127.0.0.2", 4)) as unknown as typeof dns.lookup);
    try {
      const porNome: ProxyDeSaida = { scheme: "http", servidor: `proxy.exemplo.com:${portaProxy}`, usuario: null, senha: null };
      const resposta = await transporteHttp("http://eco.invalid/", porNome, local);

      expect(resposta).toMatchObject({ status: 200 });
      expect(pedidosNoProxy).toBe(1);
      expect(segundaResolucao).not.toHaveBeenCalled();
    } finally {
      segundaResolucao.mockRestore();
    }
  });

  it("sem endereços conferidos, nem tenta conectar ao proxy: `destino_recusado`", async () => {
    let pedidosNoProxy = 0;
    const portaProxy = await escutar((_req, res) => {
      pedidosNoProxy += 1;
      res.end('{"ip":"203.0.113.9"}');
    });
    const proxyLocal: ProxyDeSaida = { scheme: "http", servidor: `127.0.0.1:${portaProxy}`, usuario: null, senha: null };

    await expect(transporteHttp("http://eco.invalid/", proxyLocal)).rejects.toMatchObject({ motivo: "destino_recusado" });
    await expect(transporteHttp("http://eco.invalid/", proxyLocal, [])).rejects.toMatchObject({ motivo: "destino_recusado" });
    expect(pedidosNoProxy).toBe(0);
  });

  it("eco em https é recusado com motivo, não com 'passou'", async () => {
    const transporte = vi.fn(transporteHttp);
    await expect(
      verificarSaidaPeloProxy(proxyHttp, transporte, "https://eco.invalido/"),
    ).resolves.toMatchObject({ ok: false, motivo: "identidade_indisponivel", ipDireto: null });
  });
});
