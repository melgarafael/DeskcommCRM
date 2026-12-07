import { describe, expect, it } from "vitest";

import {
  aplicarProxyNaConfig,
  lerProxyDaEmpresa,
  lerProxyDoCanal,
  normalizarProxyDeSaida,
  PROXY_INVALIDO,
  proxyConfereNaConfig,
  proxyParaConfigDoWaha,
  proxyParaTela,
  resolverProxyDeSaida,
  type ProxyDeSaida,
} from "./proxy-de-saida";

const NUMERO = { scheme: "socks5", servidor: "203.0.113.7:1080", usuario: "numero", senha: "segredo-do-numero" };
const EMPRESA = { scheme: "http", servidor: "198.51.100.10:3128", usuario: "empresa", senha: "segredo-da-empresa" };

describe("proxy de saída (#4916): a régua única", () => {
  it("número com proxy próprio vence o padrão da empresa", () => {
    const resolvido = resolverProxyDeSaida({ proxy: NUMERO }, { proxy: EMPRESA });
    expect(resolvido).toMatchObject({ scheme: "socks5", servidor: "203.0.113.7:1080", usuario: "numero" });
  });

  it("número SEM proxy herda o padrão da empresa", () => {
    expect(resolverProxyDeSaida({}, { proxy: EMPRESA })).toMatchObject({ servidor: "198.51.100.10:3128" });
    // `metadata` ausente é o caso da conexão criada antes do recurso.
    expect(resolverProxyDeSaida(undefined, { proxy: EMPRESA })).toMatchObject({ servidor: "198.51.100.10:3128" });
  });

  it("empresa sem proxy e número sem proxy resolvem em NADA", () => {
    expect(resolverProxyDeSaida({}, {})).toBeNull();
    expect(resolverProxyDeSaida(undefined, undefined)).toBeNull();
    expect(resolverProxyDeSaida({ guardar_historico: true }, { prospecting: { provider: "scavio" } })).toBeNull();
  });

  it("proxy gravado com forma errada conta como ausente, não derruba a conexão", () => {
    expect(lerProxyDoCanal({ proxy: "http://x:1" })).toBeNull();
    expect(lerProxyDoCanal({ proxy: { servidor: "sem-porta" } })).toBeNull();
    expect(lerProxyDaEmpresa(null)).toBeNull();
    expect(resolverProxyDeSaida({ proxy: { servidor: "sem-porta" } }, { proxy: EMPRESA })).toMatchObject({
      servidor: "198.51.100.10:3128",
    });
  });
});

describe("proxy de saída (#4916): o que a tela pode digitar", () => {
  it.each([
    ["host:porta", "http://198.51.100.10:3128"],
    ["http", "http://198.51.100.10:3128"],
    ["https", "https://proxy.exemplo.com.br:8443"],
    ["socks5", "socks5://203.0.113.7:1080"],
    ["IPv6", "socks5://[2001:db8::1]:1080"],
    ["maiúsculas no esquema", "SOCKS5://203.0.113.7:1080"],
  ])("aceita %s e normaliza", (_nome, endereco) => {
    const resultado = normalizarProxyDeSaida({ endereco });
    expect(resultado.ok).toBe(true);
  });

  it("host:porta sem esquema vira http, o default do WAHA", () => {
    const resultado = normalizarProxyDeSaida({ endereco: " proxy.exemplo.com:3128 " });
    expect(resultado).toEqual({ ok: true, proxy: { scheme: "http", servidor: "proxy.exemplo.com:3128", usuario: null, senha: null } });
  });

  it.each([
    ["sem porta", "proxy.exemplo.com"],
    ["porta zero", "http://proxy.exemplo.com:0"],
    ["porta fora do intervalo", "http://proxy.exemplo.com:70000"],
    ["esquema não suportado", "ftp://proxy.exemplo.com:21"],
    ["credencial no endereço", "http://usuario:***@proxy.exemplo.com:3128"],
    ["caminho depois da porta", "http://proxy.exemplo.com:3128/health"],
    ["espaço no meio", "proxy exemplo.com:3128"],
    ["vazio", "   "],
  ])("recusa %s com a mensagem em pt-BR", (_nome, endereco) => {
    const resultado = normalizarProxyDeSaida({ endereco });
    expect(resultado.ok).toBe(false);
    expect(resultado).toMatchObject({ motivo: PROXY_INVALIDO });
    // A frase que o operador lê nomeia as formas aceitas.
    expect(PROXY_INVALIDO).toContain("host:porta");
    expect(PROXY_INVALIDO).toContain("socks5://");
  });

  it("senha AUSENTE mantém a gravada; senha vazia apaga", () => {
    const mantida = normalizarProxyDeSaida({ endereco: "http://198.51.100.10:3128", usuario: "u" }, "anterior");
    expect(mantida).toMatchObject({ ok: true, proxy: { senha: "anterior" } });
    const apagada = normalizarProxyDeSaida({ endereco: "http://198.51.100.10:3128", senha: "" }, "anterior");
    expect(apagada).toMatchObject({ ok: true, proxy: { senha: null } });
  });
});

describe("proxy de saída (#4916): leitura sem segredo", () => {
  it("a resposta da tela NÃO tem a senha — nem como chave vazia", () => {
    const tela = proxyParaTela(NUMERO);
    expect(tela).toEqual({
      endereco: "socks5://203.0.113.7:1080",
      scheme: "socks5",
      servidor: "203.0.113.7:1080",
      usuario: "numero",
      tem_senha: true,
    });
    expect(JSON.stringify(tela)).not.toContain("segredo-do-numero");
    expect(tela).not.toHaveProperty("senha");
  });
});

describe("proxy de saída (#4916): o corpo do WAHA", () => {
  it("mapeia para config.proxy no formato por sessão da doc", () => {
    expect(proxyParaConfigDoWaha(NUMERO as ProxyDeSaida)).toEqual({
      scheme: "socks5",
      server: "203.0.113.7:1080",
      username: "numero",
      password: "segredo-do-numero",
    });
    expect(proxyParaConfigDoWaha({ ...NUMERO, usuario: null, senha: null } as ProxyDeSaida)).toEqual({
      scheme: "socks5",
      server: "203.0.113.7:1080",
    });
  });

  it("instalação sem proxy não ganha NENHUMA chave proxy na config", () => {
    const config: Record<string, unknown> = { ignore: { status: true } };
    aplicarProxyNaConfig(config, null);
    expect(config).toEqual({ ignore: { status: true } });
    expect(Object.keys(config)).not.toContain("proxy");
  });

  it("remove o proxy quando a escolha é voltar ao IP da instalação", () => {
    const config: Record<string, unknown> = { ignore: {}, proxy: { scheme: "http", server: "x:1" } };
    aplicarProxyNaConfig(config, null);
    expect(config.proxy).toBeUndefined();
  });

  it("compara o que o WAHA devolve, sem depender da senha", () => {
    const config = { proxy: { scheme: "http", server: "198.51.100.10:3128", username: "empresa", password: "x" } };
    expect(proxyConfereNaConfig(config, EMPRESA as ProxyDeSaida)).toBe(true);
    expect(proxyConfereNaConfig(config, { ...EMPRESA, servidor: "198.51.100.11:3128" } as ProxyDeSaida)).toBe(false);
    expect(proxyConfereNaConfig({}, EMPRESA as ProxyDeSaida)).toBe(false);
    expect(proxyConfereNaConfig(config, null)).toBe(false);
    expect(proxyConfereNaConfig({}, null)).toBe(true);
  });
});