// @vitest-environment node
/**
 * Cerca do desfazer importação (A24): cada tabela que `TABELAS_COM_ATIVIDADE_DO_CONTATO` consulta
 * existe no `baseline.sql` e tem a coluna `contact_id`. Um nome errado faria a consulta de
 * atividade falhar — e o desfazer fecha (não apaga), então a funcionalidade morreria calada.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { TABELAS_COM_ATIVIDADE_DO_CONTATO } from "@/lib/crm-b2b/import-undo";

const baseline = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8").replace(/"/g, "");

function corpoDaTabela(nome: string): string | null {
  const m = new RegExp(`create table (?:if not exists )?public\\.${nome}\\s*\\((.*?)\\n\\)\\s*;`, "is").exec(baseline);
  return m?.[1] ?? null;
}

describe("tabelas de atividade do contato (desfazer importação)", () => {
  it.each([...TABELAS_COM_ATIVIDADE_DO_CONTATO])("%s existe e tem contact_id", (tabela) => {
    const corpo = corpoDaTabela(tabela);
    expect(corpo, `${tabela} não encontrada no baseline`).not.toBeNull();
    expect(corpo).toMatch(/^\s+contact_id\s/m);
  });

  it("a lista não repete tabela", () => {
    expect(new Set(TABELAS_COM_ATIVIDADE_DO_CONTATO).size).toBe(TABELAS_COM_ATIVIDADE_DO_CONTATO.length);
  });
});
