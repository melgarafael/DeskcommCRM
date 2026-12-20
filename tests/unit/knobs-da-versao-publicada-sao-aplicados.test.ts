/**
 * TODO CONTROLE QUE A TELA GRAVA TEM DE SER APLICADO PELO MOTOR.
 *
 * ─── O defeito que este arquivo existe para impedir ─────────────────────────
 *
 * A tela do agente oferece "Tamanho máximo desse histórico" e grava
 * `ai_agent_versions.history_token_window` (default 8.000). O turno carregava a
 * coluna, montava `historyTokenWindow` na config… e passava ao contexto o valor
 * de `LEAD_CONTEXT_MAX_TOKENS` — uma env com default 1.000 que sequer aparece no
 * `.env.example`. Quem configurava 8.000 recebia 1.000, e nada dizia isso.
 *
 * O campo ficou assim desde o commit que trouxe a leitura da versão publicada:
 * metade dela era lida, metade não. Ninguém percebeu porque a coluna ESTAVA no
 * SELECT — e "está no SELECT" é o proxy errado. É por isso que a régua aqui é
 * outra: cada campo carregado precisa ter ao menos um CONSUMIDOR fora do próprio
 * mapeamento.
 *
 * ─── Por que estático, e qual a fraqueza ────────────────────────────────────
 *
 * A propriedade é enumerável a partir do repositório, e o comportamento só
 * apareceria num turno real com modelo e fila — a mesma régua de
 * `camada-lida-no-motor.test.ts` e `navegacao-completude.test.ts`.
 *
 * A fraqueza, declarada: isto mede TEXTO. Um consumidor que leia o campo por um
 * caminho que o padrão abaixo não conhece passaria batido. Por isso existe o
 * controle positivo — instrumento que não acha nada devolve verde igual a
 * instrumento que não achou problema.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

const RAIZ = process.cwd();
const CONFIG = path.join("lib", "agent-engine", "agent", "agent-config.ts");

/**
 * Campos carregados de propósito SEM consumidor de comportamento. Cada entrada
 * é uma dívida declarada — e a lista só encolhe.
 */
const SEM_CONSUMIDOR_ACEITO: Readonly<Record<string, string>> = {
  // Nome só para o log do turno: não muda o que o agente faz nem o que o
  // cliente recebe. Sai daqui no dia em que virar comportamento.
  agentName: "usado apenas no log do run, nunca em decisão",
};

function camposDaConfig(): string[] {
  const src = readFileSync(path.join(RAIZ, CONFIG), "utf8");
  const ini = src.indexOf("export interface PublishedAgentConfig");
  const fim = src.indexOf("interface Row", ini);
  expect(ini, "não achei a interface da config publicada").toBeGreaterThan(-1);
  expect(fim, "não achei o fim da interface da config publicada").toBeGreaterThan(ini);
  return [...src.slice(ini, fim).matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]!);
}

/**
 * Os nomes EXATOS pelos quais o motor lê a config publicada. Lista fechada, com
 * borda de palavra: um nome que só CONTÉM um destes não conta (controle negativo
 * abaixo).
 *
 * `agentConfigDaReacao` é a do dreno (#6519): na reação o agente é lido antes do
 * portão de elegibilidade, e a leitura de `reacaoAbreTurno` ali é o consumidor real.
 */
const LEITORES = ["agentConfig", "agentConfigDaReacao"] as const;

function padroesDeLeitura(campos: string[]): string[] {
  return campos.flatMap((campo) =>
    LEITORES.flatMap((leitor) => ["-e", `${leitor}.${campo}`, "-e", `${leitor}?.${campo}`]),
  );
}

/** `git grep -o` devolve a leitura inteira; o campo é o que vem depois do último ponto. */
function camposDaSaida(saida: string): Set<string> {
  return new Set(saida.trimEnd().split("\n").map((match) => match.slice(match.lastIndexOf(".") + 1)));
}

/** Busca as leituras exatas em uma só varredura, fora do módulo que carrega a configuração. */
function camposConsumidos(campos: string[]): Set<string> {
  const saida = execFileSync(
    "git",
    [
      "grep", "-h", "-o", "-F", "-w", ...padroesDeLeitura(campos), "--", "lib", "workers", "app",
      ":(exclude,glob)**/*agent-config*",
    ],
    { cwd: RAIZ, encoding: "utf8" },
  );
  return camposDaSaida(saida);
}

describe("knobs da versão publicada", () => {
  let campos: string[];
  let consumidos: Set<string>;

  beforeAll(() => {
    campos = camposDaConfig();
    consumidos = camposConsumidos(campos);
  }, 60_000);

  it("o instrumento enxerga (controle positivo)", () => {
    expect(campos.length, "a interface da config veio vazia — o parser quebrou").toBeGreaterThan(15);
    expect(campos).toContain("systemPrompt");
    expect(
      consumidos.has("systemPrompt"),
      "a busca no repositório não encontrou leituras de systemPrompt",
    ).toBe(true);
  });

  it("só os leitores da lista contam (controle negativo)", () => {
    // A mesma busca, sobre um arquivo que traz um leitor válido e três quase
    // iguais. Se a lista afrouxar (prefixo, outro nome, sem borda de palavra), um
    // campo sem consumidor real passa a contar como aplicado e a cerca cala.
    const pasta = mkdtempSync(path.join(tmpdir(), "knobs-leitores-"));
    try {
      writeFileSync(
        path.join(pasta, "amostra.ts"),
        [
          "const a = agentConfigDaReacao?.reacaoAbreTurno;",
          "const b = outraConfig?.systemPrompt;",
          "const c = meuagentConfigDaReacao?.historyTokenWindow;",
          "const d = agentConfigDaReacaoAntiga?.model;",
          "const e = agentConfigDaReacao?.maxStepsX;",
        ].join("\n"),
      );
      const saida = execFileSync(
        "git",
        [
          "grep", "--no-index", "-h", "-o", "-F", "-w",
          ...padroesDeLeitura(["reacaoAbreTurno", "systemPrompt", "historyTokenWindow", "model", "maxSteps"]),
          "--", ".",
        ],
        { cwd: pasta, encoding: "utf8" },
      );
      expect([...camposDaSaida(saida)]).toEqual(["reacaoAbreTurno"]);
    } finally {
      rmSync(pasta, { recursive: true, force: true });
    }
  });

  it("todo campo carregado tem quem o aplique", () => {
    const orfaos = campos.filter(
      (c) => !(c in SEM_CONSUMIDOR_ACEITO) && !consumidos.has(c),
    );
    expect(
      orfaos,
      `campo carregado da versão publicada e nunca aplicado: ${orfaos.join(", ")}. ` +
        "A tela grava, o dono acredita que vale, e o motor ignora. Ligue o campo, " +
        "tire-o da tela, ou declare a dívida em SEM_CONSUMIDOR_ACEITO com o porquê.",
    ).toEqual([]);
  });

  it("a janela de tokens do histórico vem da versão, não da instalação", () => {
    // O caso concreto que originou o arquivo. Explícito porque o teste genérico
    // acima ficaria verde com um uso qualquer do campo em outro lugar — e o que
    // importa é este ponto, o que monta o contexto do turno.
    const turno = readFileSync(
      path.join(RAIZ, "lib", "agent-engine", "agent", "inbound-turn.ts"),
      "utf8",
    );
    const ramo = /const turnContextKnobs =[\s\S]{0,300}?: contextKnobs;/.exec(turno)?.[0] ?? "";
    expect(ramo, "não achei a montagem dos knobs do turno").not.toBe("");
    expect(ramo).toContain("agentConfig.historyTokenWindow");
    expect(
      ramo,
      "o turno voltou a preferir a env ao valor que a tela grava por agente",
    ).not.toContain("deps.knobs.maxContextTokens");
  });
});
