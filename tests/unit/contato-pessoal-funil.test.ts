import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * BOARD ESCONDE PESSOAL, LINHA FICA (spec 21, etapa 8 — critério 4, decisão 2).
 *
 * Negócio aberto de contato pessoal não é listado no board; a linha continua
 * no banco e volta ao desmarcar. Mensagem nova de marcado não abre negócio
 * (isso é a etapa 6, coberta em `contato-pessoal-entrada.test.ts`).
 *
 * ─── SABOTAGEM (prova no CI) ───────────────────────────────────────────────
 * - Trocar o filtro por `delete`: a volta vem vazia (critério 4 acusa — aqui,
 *   o caso "nenhum delete" cai porque o fonte passa a conter `delete`/`remove`
 *   no caminho dos leads).
 * - Tirar o `.eq("contato_pessoal", false)` da query do board: o caso "board
 *   filtra" cai.
 * Linha para reverter: `app/api/v1/pipelines/[id]/board/route.ts`.
 */

const RAIZ = process.cwd();
const fonte = (...partes: string[]) => fs.readFileSync(path.join(RAIZ, ...partes), "utf8");
const semComentarios = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const QUADRO = semComentarios(
  fonte("app", "api", "v1", "pipelines", "[id]", "board", "route.ts"),
);

describe("board do funil esconde pessoal sem apagar (critério 4)", () => {
  it("filtra os leads de contatos pessoais pelo campo calculado na query", () => {
    // Novo contrato (9765): o corte é `.eq("contato_pessoal", false)` direto na
    // consulta do board — acabou a lista de ids (`idsDeContatosPessoais`) e o
    // filtro em memória sobre `leadsVisiveis`.
    expect(QUADRO).toMatch(/\.eq\("contato_pessoal", false\)/);
    expect(QUADRO).not.toMatch(/idsDeContatosPessoais/);
    // `leadsVisiveis` sobrevive como alias direto da leitura, sem filtro em
    // memória de pessoal (o corte já veio no banco).
    expect(QUADRO).toMatch(/const leadsVisiveis = \(leads \?\? \[\]\) as Lead\[\];/);
    expect(QUADRO).not.toMatch(/leadsVisiveis\.filter/);
  });

  it("o corte está na query, antes de order/range para count e paginação", () => {
    // O corte tem que compor a própria consulta paginada: se fosse em memória
    // depois de ler, o `count` exato e o `range` descreveriam o conjunto com
    // pessoal. A ordem no fonte: org → pipeline → status → contato_pessoal →
    // order → range.
    expect(QUADRO).toMatch(
      /\.eq\("organization_id", orgId\)\s*\.eq\("pipeline_id", pipelineId\)\s*\.neq\("status", "archived"\)\s*\.eq\("contato_pessoal", false\)\s*\.order\("position_in_stage"\)[\s\S]*?\.range\(inicio, fim\)/,
    );
  });

  it("nenhum delete/remove no caminho dos leads (esconder não é apagar)", () => {
    expect(QUADRO).not.toMatch(/\.delete\(\)/);
    expect(QUADRO).not.toMatch(/\.remove\(/);
  });
});
