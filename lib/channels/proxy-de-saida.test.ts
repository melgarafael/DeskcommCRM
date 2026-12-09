import { randomBytes } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ env: { AI_CRED_AES_KEY: "" } }));
vi.mock("@/lib/env", () => ({ env: mocks.env }));
mocks.env.AI_CRED_AES_KEY = randomBytes(32).toString("base64");

import {
  aplicarProxyNaConfig,
  lerProxyGravado,
  proxyParaAConexao,
  proxyParaGravar,
  lerProxyDaEmpresa,
  lerProxyDoCanal,
  normalizarProxyDeSaida,
  PROXY_INVALIDO,
  PROXY_SENHA_DE_NOVO,
  proxyConfereNaConfig,
  proxyParaConfigDoWaha,
  proxyParaTela,
  recusaDoDestinoDoProxy,
  resolverProxyDeSaida,
  type ProxyDeSaida,
} from "./proxy-de-saida";

const NUMERO: ProxyDeSaida = { scheme: "socks5", servidor: "203.0.113.7:1080", usuario: "numero", senha: "segredo-do-numero" };
const EMPRESA: ProxyDeSaida = { scheme: "http", servidor: "198.51.100.10:3128", usuario: "empresa", senha: "segredo-da-empresa" };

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
    const mantida = normalizarProxyDeSaida({ endereco: "http://198.51.100.10:3128", usuario: "empresa" }, EMPRESA);
    expect(mantida).toMatchObject({ ok: true, proxy: { senha: "segredo-da-empresa" } });
    const apagada = normalizarProxyDeSaida({ endereco: "http://198.51.100.10:3128", senha: "" }, EMPRESA);
    expect(apagada).toMatchObject({ ok: true, proxy: { senha: null } });
  });

  it("senha AUSENTE no mesmo servidor e usuário mantém a gravada (host em outra caixa, porta com zero à esquerda)", () => {
    const mantida = normalizarProxyDeSaida({ endereco: "socks5://203.0.113.7:01080", usuario: "numero" }, NUMERO);
    expect(mantida).toMatchObject({ ok: true, proxy: { senha: "segredo-do-numero" } });
    const comNome: ProxyDeSaida = { ...NUMERO, servidor: "proxy.exemplo.com:1080" };
    const caixa = normalizarProxyDeSaida({ endereco: "socks5://PROXY.Exemplo.com:1080", usuario: "numero" }, comNome);
    expect(caixa).toMatchObject({ ok: true, proxy: { senha: "segredo-do-numero" } });
  });

  it.each([
    ["host novo", "socks5://203.0.113.8:1080", "numero"],
    ["porta nova", "socks5://203.0.113.7:1081", "numero"],
    ["esquema novo", "http://203.0.113.7:1080", "numero"],
    ["usuário novo", "socks5://203.0.113.7:1080", "outro"],
  ])("senha AUSENTE com %s não reaproveita a gravada e pede a senha de novo", (_nome, endereco, usuario) => {
    const resultado = normalizarProxyDeSaida({ endereco, usuario }, NUMERO);
    expect(resultado).toEqual({ ok: false, motivo: PROXY_SENHA_DE_NOVO });
    expect(JSON.stringify(resultado)).not.toContain("segredo-do-numero");
    // Com a senha informada, o mesmo pedido grava a senha nova.
    expect(normalizarProxyDeSaida({ endereco, usuario, senha: "nova" }, NUMERO))
      .toMatchObject({ ok: true, proxy: { senha: "nova" } });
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

  it("compara o que o WAHA devolve, e a senha quando ele a devolve", () => {
    const config = { proxy: { scheme: "http", server: "198.51.100.10:3128", username: "empresa", password: "segredo-da-empresa" } };
    expect(proxyConfereNaConfig(config, EMPRESA as ProxyDeSaida)).toBe(true);
    // Troca SÓ de senha gravada sem reconectar: a próxima reconexão tem de aplicar.
    expect(proxyConfereNaConfig(config, { ...EMPRESA, senha: "outra" })).toBe(false);
    // Versão que não devolve a senha: a comparação não a exige.
    const semSenha = { proxy: { scheme: "http", server: "198.51.100.10:3128", username: "empresa" } };
    expect(proxyConfereNaConfig(semSenha, EMPRESA)).toBe(true);
    expect(proxyConfereNaConfig(config, { ...EMPRESA, servidor: "198.51.100.11:3128" } as ProxyDeSaida)).toBe(false);
    expect(proxyConfereNaConfig({}, EMPRESA as ProxyDeSaida)).toBe(false);
    expect(proxyConfereNaConfig(config, null)).toBe(false);
    expect(proxyConfereNaConfig({}, null)).toBe(true);
  });
});

describe("proxy de saída (#4916): a senha em repouso", () => {
  it("o jsonb leva a senha cifrada, nunca em claro, e a leitura a abre", () => {
    const gravado = proxyParaGravar(NUMERO);
    expect(JSON.stringify(gravado)).not.toContain("segredo-do-numero");
    expect(gravado).not.toHaveProperty("senha");
    expect(gravado.senha_cifrada).toMatch(/^v1\./);
    expect(lerProxyGravado(gravado)).toEqual(NUMERO);
  });

  it("senha em claro deixada no jsonb NÃO é lida como senha", () => {
    expect(lerProxyGravado({ ...NUMERO })).toMatchObject({ usuario: "numero", senha: null });
  });

  it("cifra ilegível conta como sem senha, sem derrubar o proxy", () => {
    expect(lerProxyGravado({ ...proxyParaGravar(NUMERO), senha_cifrada: "v1.x.y.z" })).toMatchObject({
      servidor: "203.0.113.7:1080",
      senha: null,
    });
  });

  it("sem a chave de cifra, gravar com senha lança o erro de frase fixa", async () => {
    const chave = mocks.env.AI_CRED_AES_KEY;
    mocks.env.AI_CRED_AES_KEY = "";
    vi.resetModules();
    const m = await import("./proxy-de-saida");
    try {
      expect(() => m.proxyParaGravar(NUMERO)).toThrow(expect.objectContaining({ code: "extension_secret_key_missing" }));
      // Sem senha não há o que cifrar: gravar continua possível.
      expect(m.proxyParaGravar({ ...NUMERO, usuario: null, senha: null })).toEqual({
        scheme: "socks5", servidor: "203.0.113.7:1080", usuario: null,
      });
    } finally {
      mocks.env.AI_CRED_AES_KEY = chave;
    }
  });
});

describe("proxy de saída (#4916): o que a conexão passa ao transporte", () => {
  it("resolvido vence; sem nada e sem marca, não toca (undefined)", () => {
    expect(proxyParaAConexao({ proxy: proxyParaGravar(NUMERO) }, {})).toMatchObject({ servidor: "203.0.113.7:1080" });
    expect(proxyParaAConexao({}, {})).toBeUndefined();
    expect(proxyParaAConexao(undefined, undefined)).toBeUndefined();
  });

  it("proxy do CRM removido (no número ou na empresa) vira null: a sessão o perde", () => {
    expect(proxyParaAConexao({ proxy_removido: true }, {})).toBeNull();
    expect(proxyParaAConexao({}, { proxy_removido: true })).toBeNull();
    // A marca não vence um proxy que voltou a ser configurado.
    expect(proxyParaAConexao({ proxy_removido: true }, { proxy: proxyParaGravar(EMPRESA) })).toMatchObject({
      servidor: "198.51.100.10:3128",
    });
  });
});

describe("proxy de saída (#4916): o servidor é um nome ou um IPv4", () => {
  const comServidor = (servidor: string): ProxyDeSaida => ({ scheme: "http", servidor, usuario: null, senha: null });

  it.each(["[::ffff:127.0.0.1]:8080", "[::1]:3128", "[::ffff:a9fe:a9fe]:80"])(
    "literal IPv6 é recusado em qualquer forma: %s",
    async (servidor) => {
      expect(await recusaDoDestinoDoProxy(comServidor(servidor))).toBe("ipv6_literal");
    },
  );

  it("IPv4 público passa", async () => {
    expect(await recusaDoDestinoDoProxy(comServidor("1.1.1.1:3128"))).toBeNull();
  });
});
