/**
 * A ACOLHIDA AUTOMÁTICA NÃO PODE ENCOSTAR NO CÓDIGO DE QUEM ABRIU O PR.
 *
 * ## O que está sendo vigiado, e por que este arquivo existe
 *
 * `.github/workflows/acolhida.yml` roda num evento privilegiado. Ele nasceu em
 * `pull_request_target` — a única maneira de comentar num PR de fork, já que o
 * `GITHUB_TOKEN` de `pull_request` em fork é read-only — e migrou para
 * `workflow_run` quando o GitHub passou a bloquear `pull_request_target` em
 * repositório público por policy padrão (#5946). Os dois rodam no contexto da
 * BASE: arquivo da `main`, os SEGREDOS do repositório e permissão de escrita,
 * num evento cujo conteúdo é escolhido por quem é de fora.
 *
 * Todo o desenho daquele arquivo é uma única aposta: o job não encosta em NADA que
 * venha do PR. As quatro propriedades abaixo são essa aposta escrita como gate.
 * Nenhuma delas é opinião de estilo — cada uma corresponde a um caminho publicado
 * de escalada em `pull_request_target`:
 *
 *   1. ZERO `uses:` (⇒ zero `actions/checkout`) e zero chave `ref:`. Um checkout com
 *      `ref: github.event.pull_request.head.sha` põe a árvore do fork no runner que
 *      já tem os segredos; a partir daí qualquer `npm install`, script de
 *      `package.json` ou action local do fork executa com eles à mão.
 *   2. `permissions` é EXATAMENTE `pull-requests: write`. Declarar o bloco zera todo
 *      escopo não citado. `contents: write` aqui daria commit na `main` a um evento
 *      disparado por terceiro; `actions: write` daria aprovar e re-executar workflow.
 *   3. NENHUM `${{ }}` dentro de `run:`. Título, corpo e nome de branch são texto
 *      escolhido pelo autor do PR, e a interpolação acontece ANTES de o shell
 *      existir: `${{ github.event.pull_request.title }}` num `run:` é execução de
 *      comando, não leitura de string. A asserção é sobre a linha CRUA, comentário
 *      de shell incluído — o Actions interpola lá também.
 *   4. O gatilho é um só: `workflow_run` do `ci` concluído. Trocar de evento não
 *      pode reabrir por outro lado a janela que o `opened` fechava — nada de
 *      `synchronize`/`reopened`, e a repetição (o `ci` conclui mais de uma vez por
 *      PR) fica contida pela âncora da triagem, não por um gatilho mais estreito.
 *
 * ## O instrumento, e por que ele começa por um controle positivo
 *
 * Não há parser YAML nas dependências (`yaml`/`js-yaml` não estão em `dependencies`
 * nem `devDependencies` — js-yaml só existe como transitiva do eslint, e depender de
 * transitiva é dívida): a mesma constatação de `tests/unit/workflows-tem-permissions.test.ts`
 * e `tests/unit/gatilho-dos-jobs-de-entrega.test.ts`. Então: recorte por indentação
 * + CONTROLE POSITIVO. Sem o controle, um recorte que parou de casar devolve lista
 * vazia, "nenhum `${{ }}` em `run:`" fica verde por vacuidade, e o gate vigia nada.
 *
 * ## O que ele NÃO prova
 *
 * Nada aqui executa o workflow. Que o `gh api` responda, que o token com
 * `pull-requests: write` consiga comentar, e que o `if:` de fork case como escrito —
 * isso só a primeira execução real prova. O que este arquivo garante é que as
 * propriedades de segurança do desenho não sejam apagadas por uma edição futura.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ARQUIVO = join(process.cwd(), ".github/workflows/acolhida.yml");
const LINHAS = readFileSync(ARQUIVO, "utf8").split("\n");

/**
 * Linhas com o comentário YAML zerado, preservando a numeração.
 *
 * Vale para as asserções de ESTRUTURA: o cabeçalho daquele arquivo explica por
 * escrito o que ele não faz, e cita `actions/checkout`, `actions: write` e
 * `${{ }}`. Um `#` não pode reprovar o gate — nem satisfazê-lo.
 */
const EFETIVAS = LINHAS.map((l) => (l.trimStart().startsWith("#") ? "" : l));

const recuo = (l: string) => l.length - l.trimStart().length;

/**
 * O conteúdo CRU de cada `run:`, comentário de shell incluído.
 *
 * Cru de propósito: o Actions substitui `${{ }}` no texto inteiro do script antes
 * de entregá-lo ao shell, então um `${{ }}` dentro de um `# comentário` do bash é
 * exatamente tão executável quanto um fora dele.
 */
function blocosRun(): { linha: number; conteudo: string[] }[] {
  const blocos: { linha: number; conteudo: string[] }[] = [];

  for (let i = 0; i < EFETIVAS.length; i++) {
    const m = EFETIVAS[i]!.match(/^(\s*)(?:- )?run:(.*)$/);
    if (!m) continue;

    const dentro = recuo(EFETIVAS[i]!);
    const resto = m[2]!.trim();

    // `run: comando` numa linha só — o conteúdo é o próprio resto.
    if (resto !== "" && !/^[|>][-+]?$/.test(resto)) {
      blocos.push({ linha: i + 1, conteudo: [resto] });
      continue;
    }

    // Escalar de bloco: vai até a próxima linha não-vazia com recuo <= o da chave.
    const conteudo: string[] = [];
    for (let j = i + 1; j < LINHAS.length; j++) {
      const bruta = LINHAS[j]!;
      if (bruta.trim() === "") {
        conteudo.push(bruta);
        continue;
      }
      if (recuo(bruta) <= dentro) break;
      conteudo.push(bruta);
    }
    blocos.push({ linha: i + 1, conteudo });
  }

  return blocos;
}

/** As linhas do mapeamento aberto por `chave:` na coluna `col`, uma por entrada. */
function mapeamento(chave: string, col: number): string[] {
  const i = EFETIVAS.findIndex((l) => new RegExp(`^ {${col}}${chave}:\\s*$`).test(l));
  if (i === -1) return [];
  const dentro: string[] = [];
  for (let j = i + 1; j < EFETIVAS.length; j++) {
    const l = EFETIVAS[j]!;
    if (l.trim() === "") continue;
    if (recuo(l) <= col) break;
    dentro.push(l.trim());
  }
  return dentro;
}

const runs = blocosRun();
const textoDosRuns = runs.flatMap((b) => b.conteudo).join("\n");

describe("acolhida: um workflow privilegiado que não toca no código do fork", () => {
  it("o instrumento está vivo: acha o job, o `run:` e as interpolações do arquivo", () => {
    // Controle positivo das quatro asserções seguintes. Sem ele, um recorte que
    // parou de casar devolve lista vazia e tudo passa por vacuidade — o modo de
    // falha mais comum desta classe de teste.
    expect(LINHAS.length, "linhas lidas de acolhida.yml").toBeGreaterThan(50);
    expect(runs.length, "blocos `run:` recortados").toBe(1);
    expect(runs[0]!.conteudo.length, "linhas dentro do `run:`").toBeGreaterThan(20);
    // E o recorte de `${{ }}` enxerga alguma coisa: o arquivo TEM interpolação —
    // ela vive em `env:`, que é o lugar seguro. Se nem essa fosse vista, a
    // asserção "nenhuma em `run:`" não estaria medindo nada.
    const emEnv = mapeamento("env", 8).filter((l) => l.includes("${{"));
    expect(emEnv.length, "interpolações lidas no bloco `env:` do passo").toBeGreaterThanOrEqual(4);
  });

  it("não baixa uma linha de código: nenhum `uses:`, nenhum `ref:`", () => {
    const usos = EFETIVAS.map((l, i) => ({ l, i }))
      .filter(({ l }) => /^\s*(?:- )?uses:/.test(l))
      .map(({ i }) => `acolhida.yml:${i + 1} — ${LINHAS[i]!.trim()}`);

    expect(
      usos,
      [
        "Este job roda em `pull_request_target`: contexto da base, com segredos e escrita.",
        "Ele não pode baixar NADA — nem `actions/checkout` (que traria a árvore do fork),",
        "nem action de terceiro (que roda com o mesmo token). Zero `uses:` é a aposta inteira.",
      ].join("\n"),
    ).toEqual([]);

    const refs = EFETIVAS.map((l, i) => ({ l, i }))
      .filter(({ l }) => /^\s*ref:/.test(l))
      .map(({ i }) => `acolhida.yml:${i + 1}`);
    expect(refs, "`ref:` é a chave que aponta um checkout para o código do PR").toEqual([]);

    const cabecaDoPr = EFETIVAS.map((l, i) => ({ l, i }))
      .filter(({ l }) => /pull_request\.head\.(sha|ref)\b/.test(l))
      .map(({ i }) => `acolhida.yml:${i + 1}`);
    // `head.repo.full_name` PODE aparecer — é a comparação que detecta fork, e
    // comparar não é buscar. `head.sha`/`head.ref` só servem para ir buscar.
    expect(cabecaDoPr, "`head.sha`/`head.ref` só existem para ir buscar o código do PR").toEqual(
      [],
    );
  });

  it("a permissão é exatamente `pull-requests: write` — nada mais", () => {
    const blocos = EFETIVAS.map((l, i) => ({ l, i })).filter(({ l }) => /^\s*permissions:/.test(l));
    expect(blocos.length, "há exatamente um bloco `permissions:` (no topo do arquivo)").toBe(1);
    expect(recuo(blocos[0]!.l), "o bloco fica no topo: job novo neste arquivo nasce restrito").toBe(
      0,
    );

    expect(
      mapeamento("permissions", 0),
      [
        "O escopo deste token mudou. Declarar o bloco zera tudo que não está citado —",
        "então cada linha aqui é um privilégio novo dado a um evento que QUEM É DE FORA",
        "dispara. `contents: write` = commit na main; `actions: write` = aprovar e",
        "re-executar workflow. A acolhida só precisa comentar.",
      ].join("\n"),
    ).toEqual(["pull-requests: write"]);
  });

  it("nenhum dado do PR entra em `run:` — nem dentro de comentário de shell", () => {
    const interpoladas = runs.flatMap((b) =>
      b.conteudo
        .map((l, k) => ({ l, k }))
        .filter(({ l }) => l.includes("${{"))
        .map(({ l, k }) => `acolhida.yml:${b.linha + 1 + k} — ${l.trim()}`),
    );

    expect(
      interpoladas,
      [
        "`${{ }}` dentro de `run:` é substituição de TEXTO feita antes de o shell existir:",
        "o valor vira código-fonte do script. Título, corpo e branch do PR são escolhidos",
        "por quem o abriu. O caminho seguro é `env:` + citação com aspas — que é o que",
        "este workflow faz com o login. Comentário de shell conta: o Actions interpola lá também.",
      ].join("\n"),
    ).toEqual([]);
  });

  it("dispara só em `workflow_run` do `ci` concluído — o evento que a policy padrão permite", () => {
    expect(mapeamento("on", 0)).toEqual([
      "workflow_run:",
      "workflows: [ci]",
      "types: [completed]",
    ]);

    // `pull_request_target` está BLOQUEADO pela policy padrão do GitHub em
    // repositório público (#5946): o run termina em `startup_failure`, sem job
    // nenhum, e a acolhida morre em silêncio. Voltar a ele sem uma Actions event
    // policy — que é decisão de administrador, não deste arquivo — é reabrir o
    // defeito.
    expect(EFETIVAS.join("\n")).not.toContain("pull_request_target:");
  });

  it("só acolhe PR de fork vindo de `pull_request`, e não fala pelos forks deste repositório", () => {
    // O `if:` pode ser escalar dobrado (`>-`) com a expressão nas linhas
    // seguintes. Recolher a continuação é o que impede a asserção de olhar só a
    // primeira linha e passar por vacuidade — os gates deste repo seguem esse
    // mesmo cuidado em `gatilho-dos-jobs-de-entrega.test.ts`.
    const i = EFETIVAS.findIndex((l) => /^ {4}if:/.test(l));
    expect(i, "o job tem `if:` na altura do job (4 espaços)").toBeGreaterThanOrEqual(0);

    const partes = [EFETIVAS[i]!.replace(/^ {4}if:/, "")];
    for (let j = i + 1; j < EFETIVAS.length && /^ {6,}\S/.test(EFETIVAS[j]!); j++) {
      partes.push(EFETIVAS[j]!);
    }
    const condicao = partes.join(" ").replace(/\s+/g, " ");

    expect(condicao).toContain(
      "github.event.workflow_run.head_repository.full_name != github.repository",
    );
    // Sem esta, todo `ci` de `push` na `main` acorda o job — e ele comentaria num
    // PR que não é deste run —, e PR interno receberia boas-vindas de robô.
    expect(condicao).toContain("github.event.workflow_run.event == 'pull_request'");
    // Este arquivo vai para a `main` de um produto self-host: sem a guarda de dono,
    // o fork de cada pessoa herda um bot que fala pela gente no repositório dela.
    expect(condicao).toContain("github.repository_owner == 'melgarafael'");
  });

  it("lê os comentários e desiste se a conversa já começou — ANTES de postar", () => {
    const conteudo = runs[0]!.conteudo;
    const iLeitura = conteudo.findIndex((l) => /gh api .*\/comments/.test(l));
    const iAncora = conteudo.findIndex((l) => /grep -qF 'triagem-de-pr:v1:'/.test(l));
    const iPost = conteudo.findIndex((l) => /--method POST/.test(l));

    expect(iLeitura, "o job lista os comentários existentes").toBeGreaterThanOrEqual(0);
    expect(iAncora, "o job procura a âncora da triagem").toBeGreaterThanOrEqual(0);
    expect(iPost, "o job posta o comentário").toBeGreaterThanOrEqual(0);

    // A ordem é a propriedade — ter as três chamadas não diz nada se o POST vier
    // primeiro. Um humano pode ter acolhido (ou já ter dado o veredito) antes.
    expect(iLeitura, "listar vem antes de procurar a âncora").toBeLessThan(iAncora);
    expect(iAncora, "procurar a âncora vem antes de postar").toBeLessThan(iPost);

    // E a âncora postada é a canônica da triagem — é ela que a própria releitura
    // encontra na próxima execução, e é ela que um mantenedor reconhece.
    expect(textoDosRuns).toContain("<!-- triagem-de-pr:v1:pass=1 -->");
  });

  it("a mensagem continua dizendo as três coisas, e nenhuma delas avalia o PR", () => {
    // O molde é `triagem/references/resposta-ao-contribuidor.md`, seção "Acolhida".
    // A acolhida é segura de ser automática porque não fala do mérito; se alguém
    // esvaziar o texto, ela deixa de fazer o trabalho pelo qual existe.
    //
    // A primeira asserção cobra o PONTEIRO, nunca a lista: a mensagem manda olhar os
    // checks `Required` do próprio PR porque quem mexe na branch protection não passa
    // por aqui. Uma lista de nomes escrita nesta mensagem envelheceria sozinha, no PR
    // de um estranho e sem nenhum gate para avisar — foi o que aconteceu com o bullet
    // que esta asserção substituiu, sobre um check que este repositório deixou de
    // receber.
    expect(
      textoDosRuns,
      "a mensagem diz onde olhar o CI: os checks `Required` do próprio PR",
    ).toMatch(/trava o merge[\s\S]*?Required/);
    expect(textoDosRuns, "os workflows podem estar parados esperando liberação").toMatch(
      /esperando[\s\S]*?libera/,
    );
    expect(textoDosRuns, "e quando vem o veredito — a promessa que este arquivo faz").toContain(
      "um dia útil",
    );
  });
});
