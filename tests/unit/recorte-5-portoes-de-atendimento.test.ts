/**
 * Recorte 5 do #636 — os dois pedidos do cliente e as quatro réguas de atendimento
 * fora do arquivo do turno.
 *
 * ─── O que este arquivo vigia ───────────────────────────────────────────────
 *
 * 1. A ORDEM, que ficou no turno: pedido de pessoa → pedido de parar → público →
 *    palavra-chave → horário → intervalo → roteiro. Cada um numa linha, e só no
 *    turno real.
 * 2. CADA LEITURA NA SUA VEZ. O turno não lê, nem entrega pronto, o que uma régua
 *    consulta no banco: adiantar a leitura faz a régua julgar fato velho.
 * 3. FRONTEIRA. `portoes/` não importa o turno de volta nem conhece a prévia.
 *
 * O COMPORTAMENTO (quem cala, quem adia, o que fica no banco) é de
 * `tests/invariants/portoes-de-atendimento-no-turno.test.ts`.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const DIR = join(process.cwd(), "lib", "agent-engine", "agent");
const ler = (nome: string): string => readFileSync(join(DIR, nome), "utf8");

describe("o turno chama os pedidos e as réguas", () => {
  const fonte = ler("inbound-turn.ts");
  const turno = fonte.slice(fonte.indexOf("async function executarTurnoDoAgente("));

  it("na ordem, antes do roteiro", () => {
    const marcos = [
      "if (await passarQuemPediuPessoa(turnoNoPortao, pedidos)) return;",
      "if (await passarQuemPediuParaParar(turnoNoPortao, pedidos)) return;",
      "if (foraDoPublico(turnoNoPortao, routed)) return;",
      "if (await foraDoFiltroDePalavraChave(turnoNoPortao, { inboundsPendentes, mensagemDoJob })) return;",
      "await adiarForaDoHorario(turnoNoPortao, deps);",
      "await adiarPeloIntervaloMinimo(turnoNoPortao);",
      "await prepararRoteiroDoTurno(",
    ];
    const posicoes = marcos.map((m) => turno.indexOf(m));
    expect(posicoes, marcos.join("\n")).not.toContain(-1);
    expect(posicoes).toEqual([...posicoes].sort((a, b) => a - b));
  });

  it("só no turno real", () => {
    const antes = turno.slice(0, turno.indexOf("if (await passarQuemPediuPessoa("));
    expect(antes.trimEnd()).toMatch(
      /if \(!preview\) \{\s*const turnoNoPortao: TurnoNoPortao = \{[^}]*\};\s*const pedidos: PedidosDoCliente = \{[^}]*\};$/,
    );
  });

  it.each(["agenteJaRespondeuNoAtendimento(", "ultimaRespostaDaIa("])("não adianta a leitura de `%s`", (leitura) => {
    expect(turno).not.toContain(leitura);
  });
});

describe("fronteira", () => {
  const arquivos = readdirSync(join(DIR, "portoes")).filter((f) => f.endsWith(".ts"));

  it("a varredura enxerga o módulo", () => {
    expect(arquivos).toEqual(expect.arrayContaining(["atendimento.ts", "pedidos-do-cliente.ts"]));
  });

  it.each(arquivos)("%s não importa o turno de volta nem conhece a prévia", (arquivo) => {
    const fonte = ler(join("portoes", arquivo));
    expect(fonte).not.toMatch(/from ["'][^"']*inbound-turn["']/);
    expect(fonte).not.toMatch(/\bpreview\b/);
  });
});
