import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * #6124 — `send_template` respeita `turnoDescartado` e `respostaFicouObsoleta`.
 *
 * O comportamento ponta a ponta com banco real fica em
 * `tests/invariants/agent-send-template-turn.test.ts` (rodado pelo `pnpm test:db`).
 * Este teste unitário trava a estrutura em `lib/agent-engine/agent/inbound-turn.ts`
 * para que nenhuma mudança futura reabra o desvio no envio de template.
 */
describe("send_template — guarda de turno descartado e resposta obsoleta (#6124)", () => {
  const fonte = readFileSync(
    join(process.cwd(), "lib", "agent-engine", "agent", "inbound-turn.ts"),
    "utf8",
  );

  const blocoSendTemplate = (() => {
    const inicio = fonte.indexOf("send_template: tool({");
    const fim = fonte.indexOf("send_message: tool({", inicio);
    expect(inicio).toBeGreaterThan(-1);
    expect(fim).toBeGreaterThan(inicio);
    return fonte.slice(inicio, fim);
  })();

  it("recusa `send_template` antes de consultar template ou enviar quando `turnoDescartado` já está ligado", () => {
    const iDescartado = blocoSendTemplate.indexOf("if (turnoDescartado)");
    const iDefinicao = blocoSendTemplate.indexOf("definicaoNaConexao");
    const iCadeia = blocoSendTemplate.indexOf("runBeforeSend(");
    expect(iDescartado).toBeGreaterThan(-1);
    expect(iDefinicao).toBeGreaterThan(iDescartado);
    expect(iCadeia).toBeGreaterThan(iDescartado);
  });

  it("consulta `respostaFicouObsoleta` antes do primeiro envio (`!preview && seq === 0`), liga `turnoDescartado` e devolve `resposta_obsoleta`", () => {
    const iObs = blocoSendTemplate.indexOf("await respostaFicouObsoleta(");
    const iDefinicao = blocoSendTemplate.indexOf("definicaoNaConexao");
    expect(iObs).toBeGreaterThan(-1);
    expect(iObs).toBeLessThan(iDefinicao);

    const janelaAntes = blocoSendTemplate.slice(Math.max(0, iObs - 120), iObs);
    expect(janelaAntes).toContain("!preview");
    expect(janelaAntes).toContain("seq === 0");

    const iTeto = blocoSendTemplate.indexOf("if (seq >= maxSendsPerTurn)");
    expect(iTeto).toBeGreaterThan(iObs);
    const janelaDepois = blocoSendTemplate.slice(iObs, iTeto);
    expect(janelaDepois).toContain("turnoDescartado = true;");
    expect(janelaDepois).toContain("ERRO_RESPOSTA_OBSOLETA");
  });

  it("o erro de `resposta_obsoleta` proíbe qualquer novo envio, inclusive template", () => {
    const iErro = fonte.indexOf("const ERRO_RESPOSTA_OBSOLETA =");
    expect(iErro).toBeGreaterThan(-1);
    const decl = fonte.slice(iErro, fonte.indexOf("};", iErro) + 2);
    expect(decl).toContain("code: 'resposta_obsoleta'");
    expect(decl).toMatch(/template/i);
    expect(decl).not.toContain("NÃO chame send_message de novo");
  });

  it("`send_message` também respeita `turnoDescartado` logo na entrada", () => {
    const inicioMsg = fonte.indexOf("send_message: tool({");
    expect(inicioMsg).toBeGreaterThan(-1);
    const inicioExec = fonte.indexOf("const numeroDaCandidata = ++tentativasDeEnvio;", inicioMsg);
    expect(inicioExec).toBeGreaterThan(inicioMsg);
    const topoMsg = fonte.slice(inicioExec, inicioExec + 400);
    expect(topoMsg).toContain("if (turnoDescartado)");
  });
});
