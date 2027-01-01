/**
 * Contribuidor: o projeto do Docker que não pode encostar no do CRM.
 *
 * O programa daqui tem terminal e lê texto de estranhos. O que protege o CRM é ele não existir neste
 * projeto: uma rede, um volume, uma variável ou uma pasta a mais no compose abre o caminho sem nada
 * ficar vermelho na tela. O efeito é medido com contêiner de verdade; aqui se guarda a forma que o produz.
 */
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { lerYaml } from "@/tests/helpers/ler-yaml";

interface Servico {
  image: string;
  user?: string;
  read_only?: boolean;
  cap_drop?: string[];
  security_opt?: string[];
  mem_limit?: string;
  memswap_limit?: string;
  pids_limit?: number;
  networks?: string[];
  network_mode?: string;
  volumes?: string[];
  environment?: Record<string, string>;
  restart?: string;
  ulimits?: Record<string, number>;
  init?: boolean;
}
interface Compose {
  name: string;
  services: Record<string, Servico>;
  networks: Record<string, { internal?: boolean; external?: unknown; driver_opts?: Record<string, string> }>;
  volumes: Record<string, unknown>;
}

const texto = readFileSync("docker-compose.contribuidor.yml", "utf8");
const vivo = texto.replace(/(^|\s)#.*$/gm, "");
const compose = lerYaml(texto) as Compose;
const servicos = Object.entries(compose.services);
const servico = (nome: string) => compose.services[nome]!;
const nomesDe = (arquivo: string) =>
  Object.keys((lerYaml(readFileSync(arquivo, "utf8")) as { services: Record<string, unknown> }).services);

describe("compose do Contribuidor", () => {
  it("é outro projeto, sem nada do CRM", () => {
    expect(compose.name).toBe("deskcomm-contribuidor");
    const variaveis = [...vivo.matchAll(/\$\{(\w+)/g)].map((m) => m[1]);
    expect([...new Set(variaveis)].sort()).toEqual(["COMMIT", "CONTRIBUIDOR_IMAGE", "CONTRIBUIDOR_PULL_POLICY", "PROGRAMA", "TETO"]);
    expect(vivo).not.toMatch(/env_file|secrets:|external:|extra_hosts|container_name|links:|docker\.sock|privileged|devices:|cap_add/);
    // Nome de serviço do CRM aqui seria o primeiro passo de juntar os dois arquivos.
    const doCrm = new Set(nomesDe("docker-compose.trabalhadores.yml"));
    expect(servicos.map(([n]) => n).filter((n) => doCrm.has(n))).toEqual([]);
    expect(Object.values(compose.volumes)).toEqual([null, null, null, null, null]);
  });

  it.each(servicos)("%s roda sem privilégio, com limites, e não fica de pé sozinho", (_nome, s) => {
    expect(s.user).toMatch(/^100[0-3]:100[0-3]$/);
    expect(s.read_only).toBe(true);
    expect(s.cap_drop).toEqual(["ALL"]);
    expect(s.security_opt).toEqual(["no-new-privileges:true"]);
    expect(s.mem_limit).toMatch(/^(\d+m|2g)$/);
    expect(s.memswap_limit).toBe(s.mem_limit);
    expect(s.pids_limit).toBeLessThanOrEqual(512);
    expect(s.restart).toBe("no");
    expect(Object.keys(s)).not.toContain("ports");
    // Só volume deste projeto: caminho do servidor não entra.
    for (const v of s.volumes ?? []) expect(Object.keys(compose.volumes)).toContain(v.split(":")[0]);
  });

  it("o programa só enxerga a porta, e a rede dele não tem saída nem o endereço do servidor", () => {
    expect(servico("programa").networks).toEqual(["interna"]);
    expect(compose.networks.interna).toMatchObject({
      internal: true,
      driver_opts: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" },
    });
    expect(servicos.filter(([, s]) => s.networks?.includes("interna")).map(([n]) => n)).toEqual(["porta", "programa"]);
  });

  it("quem fala com a internet não tem o pedido nem a pasta de trabalho, e quem roda código da mudança não tem rede", () => {
    const comSaida = servicos.filter(([, s]) => s.networks?.includes("saida"));
    expect(comSaida.map(([n]) => n)).toEqual(["instalar", "preparar", "porta"]);
    for (const [, s] of comSaida) expect((s.volumes ?? []).some((v) => /^(trabalho|prova|saida):/.test(v))).toBe(false);
    for (const n of ["pastas", "conferir", "testar"]) expect(servico(n).network_mode).toBe("none");
    expect(compose.networks.saida?.driver_opts).toEqual({ "com.docker.network.bridge.enable_icc": "false" });
  });

  it("o programa não escreve no código original, no próprio executável nem no resultado", () => {
    expect(servico("programa").volumes).toEqual(["programas:/programas:ro", "base:/base:ro", "trabalho:/trabalho"]);
    expect(servico("testar").volumes).toEqual(["programas:/programas:ro", "base:/base:ro", "prova:/prova"]);
    expect(servico("conferir").volumes).toContain("trabalho:/trabalho:ro");
    expect(new Set(["programa", "testar", "conferir", "porta"].map((n) => servico(n).user)).size).toBe(4);
  });

  it("quem roda código da mudança não grava arquivo sem tamanho, e o teste não deixa processo para trás", () => {
    for (const n of ["programa", "testar"]) expect(servico(n).ulimits).toEqual({ fsize: 1024 ** 3 });
    expect(servico("testar").init).toBe(true);
  });

  it("a imagem leva todos os arquivos do Contribuidor", () => {
    const dockerfile = readFileSync("docker/trabalhadores/Dockerfile", "utf8");
    const arquivos = readdirSync("docker/contribuidor").filter((f) => /\.(py|md)$/.test(f) && !/^(test_|falsos)/.test(f));
    expect(arquivos.length).toBeGreaterThan(8);
    expect(arquivos.filter((f) => !dockerfile.includes(`docker/contribuidor/${f} `))).toEqual([]);
  });

  it("nenhuma chave passa por variável", () => {
    for (const [, s] of servicos) {
      for (const nome of Object.keys(s.environment ?? {})) expect(nome).not.toMatch(/KEY|TOKEN|SECRET|CHAVE|SENHA/i);
    }
  });

  it("a imagem de terceiro é presa pela soma", () => {
    const imagens = [...new Set(servicos.map(([, s]) => s.image))];
    expect(imagens).toHaveLength(2);
    expect(imagens.find((i) => i.startsWith("node:"))).toMatch(/^node:\d+\.\d+\.\d+-trixie@sha256:[0-9a-f]{64}$/);
  });
});
