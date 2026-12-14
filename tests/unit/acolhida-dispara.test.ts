/**
 * A ACOLHIDA TEM DE DISPARAR — E O GATILHO TEM DE SER UM QUE O GITHUB HONRA.
 *
 * ## O defeito que este arquivo existe para pegar (issue #5946)
 *
 * `.github/workflows/acolhida.yml` disparava em `pull_request_target`. Em
 * 2026-12-02 o GitHub passou a aplicar a policy padrão de eventos, que BLOQUEIA
 * esse evento em repositório público. O workflow continuou registrado e
 * `active` na API — o que quebrou foi o run: ele nasce e morre em
 * `startup_failure`, com ZERO jobs, e nenhum aviso chega a quem abriu o PR.
 *
 * Medido em 2026-12-14 sobre os 1000 runs mais recentes do workflow:
 *
 *   último run com `success` ... 46942586373 · 2026-12-02T18:38:48Z
 *   primeiro `startup_failure` ... 47017297403 · 2026-12-03T02:08:27Z
 *   `startup_failure` desde então  437 de 437
 *
 * E aqui está a razão de a cerca ser sobre o TEXTO do YAML, e não sobre a
 * execução: **nada no repositório reprovava**. `actionlint` passava, o YAML era
 * válido, as permissões eram as mínimas, e as quatro cercas de segurança
 * (`acolhida-nao-toca-no-fork`) seguiam verdes — porque todas mediam o que o
 * arquivo FAZ QUANDO RODA. Nenhuma media se ele RODA. O gate que faltava é este:
 * um evento bloqueado por policy é invisível para lint e para a suíte.
 *
 * ## O que é exigido aqui, e por quê
 *
 *   1. GATILHO HONRADO: `schedule` (com `cron:`) + `workflow_dispatch`, e
 *      NENHUM `pull_request_target` efetivo no arquivo. `schedule` roda na branch
 *      default com o token do repositório e não depende de evento disparado por
 *      terceiro — é o formato que a policy padrão não bloqueia.
 *   2. FREQUÊNCIA: o relógio não bate mais de uma vez a cada 5 min. A promessa
 *      ao contribuidor é de um dia útil; bater de minuto em minuto gastaria 1440
 *      rodadas por dia para adiantar segundos de um prazo de horas.
 *   3. CAMINHO: o arquivo está em `.github/workflows/acolhida.yml` — o caminho
 *      que o `schedule` agenda — e é o ÚNICO que declara `name: acolhida`.
 *      `schedule` só existe na branch default, e o nome é a chave que
 *      `gh run list -w acolhida.yml` usa; dois arquivos com o mesmo nome fazem o
 *      relógio de um sobrescrever a leitura do outro.
 *   4. ROTA: o job descobre os PRs pela API (`/pulls?state=open`), não pelo
 *      payload do evento. Sob `schedule` não existe
 *      `github.event.pull_request`: um script que dependesse dele acordaria a
 *      cada dez minutos e nunca acharia ninguém — verde, silencioso e inútil,
 *      que é o mesmo desfecho do `startup_failure`.
 *
 * ## O instrumento, e por que ele recorta por regex
 *
 * Não há parser YAML nas dependências (`yaml`/`js-yaml` não estão em
 * `dependencies` nem `devDependencies`) — a mesma constatação de
 * `tests/unit/workflows-tem-permissions.test.ts` e
 * `tests/unit/gatilho-dos-jobs-de-entrega.test.ts`. Então: recorte por
 * indentação + CONTROLE POSITIVO. Sem o controle, um recorte que parou de casar
 * devolve lista vazia, "nenhum evento bloqueado" fica verde por vacuidade, e a
 * cerca vigia nada.
 *
 * ## O que ele NÃO prova
 *
 * Nada aqui executa o workflow. Que o `schedule` seja de fato agendado, que o
 * `gh api` responda, que o token com `pull-requests: write` consiga comentar e
 * que a policy padrão aceite o evento novo — isso só o primeiro run real prova,
 * e ele só existe depois do merge (o `schedule` lê o arquivo da branch default).
 * O que este arquivo garante é que o gatilho não volte a ser um evento que o
 * GitHub recusa em silêncio, nem que a descoberta de PRs volte a depender de um
 * payload que não existe no relógio.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const DIR = join(process.cwd(), ".github/workflows");
const CAMINHO = join(DIR, "acolhida.yml");

const BRUTAS = readFileSync(CAMINHO, "utf8").split("\n");
/** Linhas com o comentário YAML zerado, preservando a numeração. */
const LINHAS = BRUTAS.map((l) => (l.trimStart().startsWith("#") ? "" : l));
const TEXTO = LINHAS.join("\n");

const recuo = (l: string) => l.length - l.trimStart().length;

/** As linhas do mapeamento aberto por `chave:` na coluna `col`, uma por entrada. */
function mapeamento(chave: string, col: number): string[] {
  const i = LINHAS.findIndex((l) => new RegExp(`^ {${col}}${chave}:\\s*$`).test(l));
  if (i === -1) return [];
  const dentro: string[] = [];
  for (let j = i + 1; j < LINHAS.length; j++) {
    const l = LINHAS[j]!;
    if (l.trim() === "") continue;
    if (recuo(l) <= col) break;
    dentro.push(l.trim());
  }
  return dentro;
}

/** O corpo CRU de cada `run:` — comentário de shell incluído, como o Actions vê. */
function blocosRun(): string[] {
  const blocos: string[] = [];
  for (let i = 0; i < LINHAS.length; i++) {
    const m = LINHAS[i]!.match(/^(\s*)(?:- )?run:(.*)$/);
    if (!m) continue;
    const dentro = recuo(LINHAS[i]!);
    const resto = m[2]!.trim();
    if (resto !== "" && !/^[|>][-+]?$/.test(resto)) {
      blocos.push(resto);
      continue;
    }
    const conteudo: string[] = [];
    for (let j = i + 1; j < LINHAS.length; j++) {
      if (LINHAS[j]!.trim() === "") {
        conteudo.push("");
        continue;
      }
      if (recuo(LINHAS[j]!) <= dentro) break;
      conteudo.push(LINHAS[j]!);
    }
    blocos.push(conteudo.join("\n"));
  }
  return blocos;
}

const RUNS = blocosRun();
const CORPO_DOS_RUNS = RUNS.join("\n");

const GATILHO = mapeamento("on", 0);

describe("acolhida dispara — o gatilho é um que o GitHub honra", () => {
  it("o instrumento está vivo: acha o `on:`, o `run:` e a rota da API", () => {
    // Controle positivo. Recorte que parou de casar devolve lista vazia, e a
    // asserção "nenhum evento bloqueado" passaria vigiando arquivo nenhum.
    expect(BRUTAS.length, "linhas lidas de acolhida.yml").toBeGreaterThan(100);
    expect(GATILHO.length, "entradas recortadas em `on:`").toBeGreaterThanOrEqual(2);
    expect(RUNS.length, "blocos `run:` recortados").toBe(1);
    expect(CORPO_DOS_RUNS, "o corpo do `run:` foi lido").toContain("gh api");
  });

  it("o gatilho é `schedule` + `workflow_dispatch` — e não o evento que a policy bloqueia", () => {
    expect(
      GATILHO,
      [
        "O gatilho de `acolhida.yml` mudou de forma.",
        "",
        "`pull_request_target` está BLOQUEADO por policy padrão em repositório público desde",
        "2026-12-02: o run nasce e morre em `startup_failure`, com zero jobs, e o workflow",
        "continua `active` na API — nenhum lint e nenhum check reprovam (issue #5946).",
        "",
        "O formato que roda sem depender de evento disparado por terceiro é o relógio",
        "(`schedule`, que só existe na branch default) mais `workflow_dispatch` para o",
        "disparo manual. Se a intenção é acolher no instante do `opened`, isso é uma Actions",
        "event policy — decisão de administrador, documentada no cabeçalho do arquivo.",
      ].join("\n"),
    ).toEqual(["schedule:", '- cron: "*/10 * * * *"', "workflow_dispatch:"]);

    const bloqueados = LINHAS.map((l, i) => ({ l, i })).filter(({ l }) =>
      /^\s*(?:- )?(?:pull_request_target|pull_request):/.test(l),
    );
    expect(
      bloqueados.map(({ i }) => `acolhida.yml:${i + 1} — ${BRUTAS[i]!.trim()}`),
      "evento de PR de volta num workflow que comenta com token de escrita",
    ).toEqual([]);
  });

  it("o relógio não bate mais de uma vez a cada 5 min", () => {
    // O prazo prometido é de um dia útil. De minuto em minuto seriam 1440 rodadas
    // por dia para adiantar segundos de um prazo de horas — e o custo apareceria
    // na conta de quem hospeda, não na tela de ninguém.
    const cron = /-\s*cron:\s*"([^"]+)"/.exec(GATILHO.join("\n"))?.[1];
    expect(cron, "há `cron:` com valor entre aspas dentro de `schedule:`").toBeTruthy();

    const minuto = cron!.trim().split(/\s+/)[0]!;
    const passo = /^\*\/(\d+)$/.exec(minuto)?.[1];
    const cadaMinutos = passo ? Number(passo) : 60;
    expect(cadaMinutos, `cron "${cron}" — o passo em minutos tem de ser >= 5`).toBeGreaterThanOrEqual(5);
  });

  it("o arquivo está no caminho que o GitHub agenda, e é o único com este nome", () => {
    // `schedule` só é agendado a partir da branch DEFAULT, e o nome é a chave que
    // `gh run list -w acolhida.yml` usa (é assim que a issue #5946 mediu o
    // defeito). Dois arquivos com `name: acolhida` fariam a leitura apontar para
    // o run do outro.
    expect(existsSync(CAMINHO), "`.github/workflows/acolhida.yml` é o caminho agendado").toBe(true);

    const comEsteNome = readdirSync(DIR)
      .filter((f) => /\.ya?ml$/.test(f))
      .filter((f) =>
        readFileSync(join(DIR, f), "utf8")
          .split("\n")
          .some((l) => /^name:\s*acolhida\s*$/.test(l)),
      );
    expect(comEsteNome, "um workflow, um nome — `gh run list -w acolhida.yml` não pode ser ambíguo").toEqual([
      "acolhida.yml",
    ]);

    expect(TEXTO, "o `name:` é literal, não interpolado").toMatch(/^name: acolhida$/m);
  });

  it("o job acha os PRs pela API, não pelo payload do evento", () => {
    // Sob `schedule` não existe `github.event.pull_request`. O script que
    // dependesse dele acordaria de dez em dez minutos e nunca acharia ninguém:
    // verde, silencioso e inútil — o mesmo desfecho do `startup_failure`, por
    // outro caminho.
    expect(CORPO_DOS_RUNS, "a lista de PRs vem de `/pulls?state=open`").toMatch(
      /repos\/\$\{REPO\}\/pulls\?state=open/,
    );
    expect(CORPO_DOS_RUNS, "os comentários de cada PR vêm de `/issues/<n>/comments`").toMatch(
      /repos\/\$\{REPO\}\/issues\/\$\{PR\}\/comments/,
    );
    expect(CORPO_DOS_RUNS, "o recorte de fork compara o repositório de origem").toContain(
      "head.repo.full_name",
    );

    const doPayload = LINHAS.map((l, i) => ({ l, i })).filter(({ l }) =>
      /github\.event\.pull_request\b/.test(l),
    );
    expect(
      doPayload.map(({ i }) => `acolhida.yml:${i + 1} — ${BRUTAS[i]!.trim()}`),
      "`github.event.pull_request` não existe em `schedule` — quem depender dele não acha PR nenhum",
    ).toEqual([]);
  });

  it("duas rodadas não podem postar a mesma acolhida ao mesmo tempo", () => {
    // A âncora no texto protege contra repetição, mas ela é LIDA numa rodada e
    // ESCRITA em outra: duas sobrepostas leem "sem âncora" as duas e postam
    // duas vezes. A trava de concorrência fecha a janela entre a leitura e o POST.
    expect(mapeamento("concurrency", 0).join(" "), "há `concurrency:` no topo do arquivo").toContain(
      "group: acolhida",
    );
  });
});
