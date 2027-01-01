import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { AUTONOMIA, FUNCAO, TIPO_DE_TAREFA } from "@/components/trabalhadores/rotulos";
import { LIMITES } from "@/lib/trabalhadores/contratos";
import { RETENCAO_TRABALHADORES_DIAS_PADRAO, RETENCAO_TRABALHADORES_DIAS_PISO } from "@/lib/retencao/politica";

/**
 * O guia manda a pessoa tocar em botões e rodar comandos. Nome que mudou na tela ou no kit deixa quem o segue
 * parado, sem saber por quê. No guia, negrito quer dizer uma coisa só: o texto exato de algo na tela.
 */
const ler = (arquivo: string) => readFileSync(arquivo, "utf8");
const GUIA = ler("docs/runbooks/trabalhadores.md");
const secao = (titulo: string) => {
  const [, corpo] = GUIA.split(`\n${titulo}\n`);
  if (!corpo) throw new Error(`o guia não tem a seção "${titulo}"`);
  return corpo.split(new RegExp(`\n#{2,${titulo.indexOf(" ")}} `))[0]!;
};

const TELAS = execFileSync("git", ["ls-files", "components/trabalhadores", "components/modulos", "app/app/ai/credentials"], { encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.tsx?$/.test(f) && !f.includes(".test.") && existsSync(f))
  .concat(["app/app/ai/agents/[id]/_components/BasesDoAgente.tsx", "components/shell/UserMenu.tsx", "lib/admin/navegacao.ts", "lib/navigation/catalogo.ts", "lib/modulos/catalogo.ts", "lib/trabalhadores/modelos.ts"])
  .map(ler)
  .join("\n");

const rotulos = [...new Set([...GUIA.matchAll(/\*\*(.+?)\*\*/g)].flatMap((m) => m[1]!.split(" › ")))];
const KIT = "hostgator-setup-kit/trabalhadores.sh";
const comandos = [...new Set([...GUIA.matchAll(/bash (hostgator-setup-kit\/\S+?\.sh)([^`#\n]*)/g)].map((m) => `${m[1]} ${m[2]!.trim()}`))];

describe("guia dos Trabalhadores", () => {
  it("acha rótulos e comandos para conferir", () => {
    expect(rotulos.length).toBeGreaterThan(25);
    expect(comandos.length).toBeGreaterThan(7);
  });

  it.each(rotulos)("“%s” existe na tela com esse nome", (rotulo) => {
    expect(TELAS.includes(`"${rotulo}"`)).toBe(true);
  });

  it.each(comandos)("%s é um comando do kit", (comando) => {
    const [arquivo, acao, ...resto] = comando.split(" ");
    expect(arquivo).toBe(KIT);
    const aceitos = /^ {2}(ligar\|[a-z|]+)\) ;;$/m.exec(ler(KIT))![1]!.split("|");
    expect(aceitos).toContain(acao);
    const opcoes = acao === "desligar" ? ["--esquecer-contas"] : acao === "situacao" ? [] : ["claude", "codex"];
    for (const opcao of resto) expect(opcoes).toContain(opcao);
    if (["entrar", "sair", "codigo"].includes(acao!)) expect(resto).toHaveLength(1);
  });

  it("os comandos de quem desenvolve existem no package.json", () => {
    const { scripts } = JSON.parse(ler("package.json")) as { scripts: Record<string, string> };
    const citados = [...GUIA.matchAll(/pnpm ((?!exec)[a-z0-9:]+)/g)].map((m) => m[1]!);
    expect(citados).toContain("demo:trabalhadores");
    for (const nome of citados) expect(scripts).toHaveProperty([nome]);
  });

  it("os números são os do sistema", () => {
    const limites = secao("## Quanto custa e quais são os limites");
    expect(limites).toContain(`| Execuções por dia, na empresa toda | ${LIMITES.execucoesPorDia.max}, que é o máximo |`);
    expect(limites).toContain(`| Gasto por mês com chave, na empresa toda | US$ ${LIMITES.custoPorMes.padrao / 100} |`);
    expect(limites).toContain(`| Execuções por dia, de cada trabalhador | ${LIMITES.execucoesPorDia.padrao} |`);
    expect(limites).toContain(`| Tempo de cada execução | ${LIMITES.minutosPorExecucao.padrao} minutos |`);
    expect(limites).toContain(`| Gasto de cada execução com chave | US$ ${LIMITES.custoPorExecucao.padrao / 100} |`);
    expect(limites).toContain(`| Gasto por mês com chave, de cada trabalhador | US$ ${LIMITES.custoPorMes.padrao / 100} |`);
    expect(GUIA).toContain(`espera ${LIMITES.validadeDaPropostaHoras} horas`);
    expect(GUIA).toContain(`depois de ${RETENCAO_TRABALHADORES_DIAS_PADRAO} dias`);
    expect(GUIA).toContain(`mínimo de ${RETENCAO_TRABALHADORES_DIAS_PISO}`);
  });

  it("aplicar sozinho pede a permissão do trabalhador e a regra da tarefa", () => {
    const regra = secao("## Autorizar antes, com um limite");
    for (const nome of [AUTONOMIA[4], FUNCAO.operador, TIPO_DE_TAREFA.executar]) expect(regra).toContain(`**${nome}**`);
  });

  it("junto dos limites, diz que quem cadastra a base de conhecimento é a pessoa, e onde", () => {
    const limites = secao("## Quanto custa e quais são os limites");
    expect(limites).toContain("A base de conhecimento é cadastrada por você, em **Agente de IA › Ver tudo em IA › Conhecimento**.");
    // O trabalhador liga ao agente o que já existe, com aprovação; a pessoa também marca na tela dele.
    expect(limites).toContain("a ligação só vale depois que você aprovar");
    expect(limites).toContain("em **O que ele consulta antes de responder**");
    expect(ler("app/app/ai/agents/[id]/_components/BasesDoAgente.tsx")).toContain('t("O que ele consulta antes de responder")');
  });

  it("a primeira tarefa manda tocar no botão que a tarefa concluída tem", () => {
    const passo = secao("## A primeira tarefa").split("\n").find((l) => l.startsWith("4. "))!;
    expect(passo).toContain("em **Entregas**, toque em **Abrir**");
    expect(ler("components/trabalhadores/DetalheDaTarefa.tsx")).toMatch(/<Link href=\{enderecoDaEntrega\(e\)\}>\{t\("Abrir"\)\}/);
  });

  it("CRM que não responde ao programa: o conselho é o módulo, o CRM e ligar de novo", () => {
    const linha = GUIA.split("\n").find((l) => l.startsWith("| O CRM não está respondendo ao programa |"))!;
    expect(linha).toContain("**Modo administrador › Módulos**");
    expect(linha).toContain("trabalhadores.sh ligar claude");
    // A chave da empresa não muda essa resposta (lib/trabalhadores/executor-porta.ts).
    expect(linha).not.toContain("Usar trabalhadores nesta empresa");
  });

  it("diz qual programa ligar para cada chave, antes de ligar e ao conectar", () => {
    for (const parte of [secao("### 2. Ligar o programa no servidor"), secao("### Com uma chave de API")]) {
      expect(parte).toMatch(/Anthropic[^.]*`ligar claude`|`ligar claude`[^.,]*Anthropic/);
      expect(parte).toMatch(/OpenAI[^.]*`ligar codex`|`ligar codex`[^.,]*OpenAI/);
    }
  });

  it("separa o código do fornecedor do código do CRM", () => {
    const conta = secao("### Com a sua conta do programa");
    expect(conta).toContain("Ele não é o código do CRM.");
    expect(conta).toMatch(/No Codex, o terminal mostra um código/);
    // As frases que a pessoa procura no terminal são as que ele escreve.
    expect(ler("docker/trabalhadores/iniciar.py")).toContain('print("Conta conectada."');
    expect(ler(KIT)).toContain("digite este código na tela do CRM");
  });
});
