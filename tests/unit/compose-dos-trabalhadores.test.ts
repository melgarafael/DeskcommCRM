/**
 * Trabalhadores de IA: as travas do contêiner e a peça que ninguém é obrigado a ter.
 *
 * O programa de IA é de terceiros e lê texto de fora. O que o segura não é o pedido
 * que ele recebe, é a rede e o que está montado: tirar uma linha do compose abre o
 * caminho sem nada ficar vermelho na tela. O efeito (o que sai e o que não sai) é medido
 * com contêiner de verdade; aqui se guarda a forma que o produz.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { lerYaml } from "@/tests/helpers/ler-yaml";

interface Servico {
  profiles?: string[];
  image?: string;
  user?: string;
  read_only?: boolean;
  cap_drop?: string[];
  security_opt?: string[];
  mem_limit?: string;
  memswap_limit?: string;
  pids_limit?: number;
  networks?: string[];
  volumes?: string[];
  environment?: Record<string, string>;
  logging?: { driver: string };
  ports?: unknown;
  privileged?: unknown;
  network_mode?: unknown;
  env_file?: unknown;
}
interface Compose {
  services: Record<string, Servico>;
  networks: Record<string, { internal?: boolean; driver_opts?: Record<string, string> } | null>;
}

const compose = lerYaml(readFileSync("docker-compose.trabalhadores.yml", "utf8")) as Compose;
const servicos = Object.entries(compose.services).filter(([nome]) => nome !== "app");
const de = (tipo: string) => servicos.filter(([nome]) => nome.startsWith(tipo));

describe("docker-compose.trabalhadores.yml", () => {
  it("tem os quatro pares e o baixador", () => {
    expect(de("trabalhador-").map(([n]) => n).sort()).toEqual([
      "trabalhador-claude", "trabalhador-claude-chave", "trabalhador-codex", "trabalhador-codex-chave",
    ]);
    expect(de("porteiro-")).toHaveLength(4);
    expect(servicos).toHaveLength(9);
  });

  it.each(servicos)("%s: opcional, sem privilégio, com teto e sem porta", (_, s) => {
    expect(s.profiles).toHaveLength(1);
    expect(s.image).toMatch(/^\$\{TRABALHADORES_IMAGE:-/);
    expect(s.user).toMatch(/^100[0-2]:100[0-2]$/);
    expect(s.read_only).toBe(true);
    expect(s.cap_drop).toEqual(["ALL"]);
    expect(s.security_opt).toEqual(["no-new-privileges:true"]);
    expect(s.mem_limit).toBeTruthy();
    expect(s.memswap_limit).toBe(s.mem_limit);
    expect(s.pids_limit).toBeGreaterThan(0);
    expect([s.ports, s.privileged, s.network_mode, s.env_file]).toEqual([undefined, undefined, undefined, undefined]);
    expect(JSON.stringify(s.volumes ?? [])).not.toMatch(/docker\.sock|"\/|"\.|\.env/);
  });

  it.each(de("trabalhador-"))("%s: só alcança o porteiro dele e não recebe segredo", (nome, s) => {
    const par = nome.replace("trabalhador-", "");
    const redes = s.networks ?? [];
    expect(redes).toEqual([`trabalhadores-${par}`]);
    const rede = compose.networks[redes[0] ?? ""];
    expect(rede?.internal).toBe(true);
    expect(rede?.driver_opts?.["com.docker.network.bridge.gateway_mode_ipv4"]).toBe("isolated");
    const naRede = Object.entries(compose.services).filter(([, x]) => x.networks?.includes(redes[0] ?? ""));
    expect(naRede.map(([n]) => n).sort()).toEqual([`porteiro-${par}`, nome]);
    expect(Object.keys(s.environment ?? {}).sort()).toEqual(["HOME", "MODALIDADE", "PORTEIRO", "PROGRAMA"]);
    expect(s.volumes).toContain("trabalhadores-programas:/programas:ro");
  });

  it("o par da chave não monta o login nem tem saída para a internet", () => {
    for (const [nome, s] of servicos.filter(([n]) => n.endsWith("-chave"))) {
      expect(s.environment?.MODALIDADE, nome).toBe("chave");
      expect(JSON.stringify(s.volumes ?? []), nome).not.toContain("login");
      expect(s.networks, nome).not.toContain("trabalhadores-saida");
    }
    for (const [nome, s] of de("trabalhador-").filter(([n]) => !n.endsWith("-chave"))) {
      expect(s.volumes, nome).toContain(`trabalhadores-login-${nome.replace("trabalhador-", "")}:/login`);
      expect(s.logging?.driver, nome).toBe("none"); // o código de entrada na conta não fica gravado
    }
  });

  it("o CRM só ganha a rede dos porteiros, e nenhum programa entra nela", () => {
    expect(compose.services.app).toEqual({ networks: ["trabalhadores-app"] });
    expect(compose.networks["trabalhadores-app"]?.internal).toBe(true);
    for (const [nome, s] of servicos.filter(([n]) => !n.startsWith("porteiro-")))
      expect(s.networks, nome).not.toContain("trabalhadores-app");
  });
});

describe("a publicação da imagem é opcional", () => {
  const fluxo = readFileSync(".github/workflows/publish-image.yml", "utf8");
  const jobs = Object.fromEntries(
    fluxo.slice(fluxo.indexOf("\njobs:\n")).split(/\n(?= {2}[\w-]+:\n)/).slice(1).map((bloco) => {
      const nome = bloco.trimStart().split(":")[0] ?? "";
      const permissoes = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(bloco)?.[1];
      return [nome, { needs: /^ {4}needs: \[(.*)\]$/m.exec(bloco)?.[1]?.split(", ") ?? [], permissoes, bloco }];
    }),
  );

  it("das outras imagens, só o portão do PR olha para ela", () => {
    const dela = Object.keys(jobs).filter((j) => j.includes("trabalhadores"));
    expect(dela.sort()).toEqual([
      "imagem-dos-trabalhadores", "publicar-trabalhadores", "stable-dos-trabalhadores", "trabalhadores-baixam-sem-login",
    ]);
    expect(jobs["imagens-ok"]?.needs.length).toBeGreaterThan(2);
    for (const [nome, { bloco }] of Object.entries(jobs).filter(([n]) => !dela.includes(n)))
      for (const job of dela)
        if (nome !== "imagens-ok" || job !== "imagem-dos-trabalhadores") expect(bloco, nome).not.toContain(job);
    // O que ele aceita em cada evento está em imagens-ok-so-aceita-pulo-declarado.test.ts.
    expect(jobs["imagens-ok"]?.needs).toContain("imagem-dos-trabalhadores");
  });

  it("o que roda em PR não pode publicar, e `stable` espera o canal das outras", () => {
    expect(jobs["imagem-dos-trabalhadores"]?.permissoes).toBe("      contents: read\n");
    expect(jobs["stable-dos-trabalhadores"]?.needs).toEqual(["publicar-trabalhadores", "promover-stable"]);
  });

  it("o teste dentro da imagem roda todos os testes e monta tudo o que eles leem", () => {
    const comando = /docker run ([\s\S]*?)deskcomm-trabalhadores:pr bash (\S+) \\\n\s+(\S.*)\n/.exec(jobs["imagem-dos-trabalhadores"]?.bloco ?? "");
    const [, opcoes = "", script = "", citados = ""] = comando ?? [];
    const raiz = / -w (\S+)/.exec(opcoes)?.[1];
    // Só vale a montagem que mantém o lugar do arquivo na árvore: os testes sobem de pasta a partir de si.
    const montadas = [...opcoes.matchAll(/-v "\$PWD(?:\/([^:"]+))?:([^:"]+):ro"/g)]
      .filter(([, pasta, destino]) => destino === (pasta ? `${raiz}/${pasta}` : raiz))
      .map(([, pasta]) => pasta ?? "");
    const montado = (arquivo: string) => montadas.some((p) => p === "" || arquivo === p || arquivo.startsWith(`${p}/`));

    const testes = ["trabalhadores", "contribuidor"].flatMap((pasta) =>
      readdirSync(`docker/${pasta}`).filter((f) => /^test_.*\.py$/.test(f)).map((f) => `docker/${pasta}/${f}`));
    const arquivos = (nomes: string) => nomes.split(" ").map((t) => `docker/${t.replace("/", "/test_")}.py`).sort();
    expect(arquivos(/\|\| set -- (.*)$/m.exec(readFileSync(script, "utf8"))?.[1] ?? "")).toEqual(testes.sort());
    // O `conferir` do Contribuidor não roda nesta imagem: a dele é a do Node, com git.
    expect(readFileSync("docker-compose.contribuidor.yml", "utf8")).toMatch(/\n {2}conferir:\n {4}image: node:/);
    expect(arquivos(citados)).toEqual(testes.filter((t) => t !== "docker/contribuidor/test_conferir.py").sort());

    const lidos = testes.flatMap((teste) => {
      const fonte = readFileSync(teste, "utf8");
      const fora = [...fonte.matchAll(/Path\(__file__\)\.resolve\(\)\.parents\[2\] \/ "([^"]+)"/g)].map((m) => m[1] ?? "");
      const aoLado = fonte.match(/Path\(__file__\)\.with_name\(/g) ?? [];
      // Outra forma de achar arquivo escaparia desta conferência: escreva-a aqui também.
      expect(fonte.match(/__file__/g)?.length ?? 0, teste).toBe(fora.length + aoLado.length);
      return fora;
    });
    expect(lidos.length).toBeGreaterThan(3);
    expect(lidos.filter((f) => !existsSync(f))).toEqual([]);
    expect([script, ...testes, ...lidos].filter((f) => !montado(f))).toEqual([]);
  });

  describe("em versão, a imagem é lida sem login", () => {
    const linhas = (jobs["trabalhadores-baixam-sem-login"]?.bloco ?? "").split("\n");
    const passo = linhas.slice(linhas.findIndex((l) => l === "        run: |") + 1)
      .filter((l) => l.startsWith("          ")).map((l) => l.slice(10)).join("\n");
    const conferir = (passe: string, codigo: string) => {
      const pasta = mkdtempSync(join(tmpdir(), "sem-login-"));
      try {
        writeFileSync(join(pasta, "curl"), `#!/bin/sh\ncase "$*" in *"/token?"*) printf '%s' '${passe}' ;; */deskcomm-trabalhadores/manifests/2.0.0) printf ${codigo} ;; *) printf 599 ;; esac\n`);
        writeFileSync(join(pasta, "sleep"), "#!/bin/sh\n");
        for (const f of ["curl", "sleep"]) chmodSync(join(pasta, f), 0o755);
        const r = spawnSync("bash", ["-c", passo], {
          encoding: "utf8",
          env: { ...process.env, PATH: `${pasta}:${process.env.PATH}`, REGISTRY: "ghcr.io", GITHUB_REPOSITORY_OWNER: "Dono", VERSAO: "v2.0.0" },
        });
        return { codigo: r.status, saida: r.stdout };
      } finally {
        rmSync(pasta, { recursive: true, force: true });
      }
    };

    it("pública passa; privada reprova dizendo quem faz o quê; registro fora não manda mexer no pacote", () => {
      expect(conferir('{"token":"x"}', "200").codigo).toBe(0);
      const privada = conferir('{"errors":[{"code":"DENIED"}]}', "403");
      expect(privada.codigo).toBe(1);
      expect(privada.saida).toContain("packages/container/deskcomm-trabalhadores/settings");
      expect(privada.saida).toContain("Change visibility → Public");
      const fora = conferir("", "000");
      expect(fora.codigo).toBe(1);
      expect(fora.saida).not.toContain("PRIVADO");
    });

    it("só em versão, sem permissão nenhuma, e ninguém espera por ela", () => {
      expect(jobs["trabalhadores-baixam-sem-login"]?.bloco).toMatch(/if: github\.event_name == 'push' && github\.ref_type == 'tag'/);
      expect(jobs["trabalhadores-baixam-sem-login"]?.bloco).toContain("permissions: {}");
      expect(Object.entries(jobs).filter(([, j]) => j.needs.includes("trabalhadores-baixam-sem-login"))).toEqual([]);
    });
  });

  it("kit, compose e workflow falam da mesma imagem", () => {
    const kit = readFileSync("hostgator-setup-kit/_common.sh", "utf8");
    const dono = /^IMG_NS="([^"]+)"$/m.exec(kit)?.[1];
    const nome = /^IMG_TRABALHADORES="\$\{IMG_NS\}\/([^"]+)"$/m.exec(kit)?.[1];
    expect(servicos[0]?.[1].image).toBe(`\${TRABALHADORES_IMAGE:-${dono}/${nome}:stable}`);
    expect(fluxo).toContain(`/${nome}\n`);
  });

  it("a falta dela não reprova o pré-voo de quem não a usa", () => {
    const kit = readFileSync("hostgator-setup-kit/_common.sh", "utf8") + readFileSync("hostgator-setup-kit/_manifestos.sh", "utf8");
    for (const funcao of ["trio_publicado", "preflight_imagens_crm"])
      expect(new RegExp(`^${funcao}\\(\\)\\s*\\{([\\s\\S]*?)\\n\\}`, "m").exec(kit)?.[1], funcao).toMatch(/^(?![\s\S]*trabalhadores)[\s\S]+$/);
  });
});
