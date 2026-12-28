// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { roleAtLeast } from "@/lib/auth/types";
import { allTools } from "@/lib/mcp/tools";
import { NAV_CATALOG } from "@/lib/navigation/catalogo";
import { operacoes } from "./operacoes-revisaveis";

it("mantém os vínculos de tela, rota e papel mínimo das ferramentas do operador", () => {
  const telas = new Set<string>(NAV_CATALOG.map((t) => t.href));
  const ferramentas = new Map(allTools.map((t) => [t.name, t]));
  for (const o of operacoes) {
    expect(telas.has(o.tela), o.id).toBe(true);
    if (o.mcp) {
      const contrato = ferramentas.get(o.mcp);
      expect(contrato?.handler, o.id).toBeTypeOf("function");
      expect(contrato?.category, o.id).toBe("write");
      expect(roleAtLeast(o.papel, contrato!.requiresRole), o.id).toBe(true);
    }
    if (o.rota) {
      const [metodo, caminho] = o.rota.split(" ");
      const fonte = readFileSync("app" + caminho + "/route.ts", "utf8");
      expect(fonte, o.id).toContain("export async function " + metodo + "(");
    }
  }
});
