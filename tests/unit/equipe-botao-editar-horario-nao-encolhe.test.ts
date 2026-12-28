import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Regressão do #7074: o botão "Editar horário" divide uma linha flex com o
// resumo da jornada. Sem `shrink-0`, o flex encolhe o botão para ~19,5 px no
// celular (390 px) quando a jornada publicada é longa; o alvo de toque tem de
// ficar com os 44 px.
describe("Equipe › Atendimento: botão Editar horário não encolhe", () => {
  it("o botão do relógio declara shrink-0 na linha flex", () => {
    const src = readFileSync(
      path.resolve(__dirname, "../../app/app/team/_components/AttendantsClient.tsx"),
      "utf8",
    );
    const idx = src.indexOf('aria-label={t("Editar horário de {nome}")');
    expect(idx, "botão Editar horário não encontrado").toBeGreaterThan(-1);
    const bloco = src.slice(src.lastIndexOf("<Button", idx), idx);
    expect(bloco).toMatch(/\sclassName="[^"]*\bshrink-0\b[^"]*"/);
    // Nenhuma classe pode anular o shrink-0 (ex.: `shrink`, `shrink-[1]`, `!shrink`).
    const classes = bloco.match(/className="([^"]*)"/)?.[1]?.split(/\s+/) ?? [];
    expect(classes.filter((c) => /^!?shrink(-\[.*\])?$/.test(c) && c !== "shrink-0")).toEqual([]);
  });
});
