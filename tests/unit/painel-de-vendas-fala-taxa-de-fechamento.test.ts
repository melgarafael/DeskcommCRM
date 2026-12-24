import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { NAV_CATALOG } from "@/lib/navigation/catalogo";

// O cartão do Painel de vendas chama a conta de "Taxa de fechamento" (ganhos ÷ fechados),
// para não ser confundida com a conversão do funil. O texto ao redor tem de falar igual.
describe("Painel de vendas — uma palavra por conta", () => {
  it("o subtítulo da página não chama o número de conversão", () => {
    const pagina = fs.readFileSync(path.join(process.cwd(), "app/app/vendas/page.tsx"), "utf8");
    expect(pagina).toContain("taxa de fechamento");
    expect(pagina).not.toMatch(/convers[ãa]o/i);
  });

  it("a descrição no hub e no ⌘K não chama o número de conversão", () => {
    const destino = NAV_CATALOG.find((d) => d.href === "/app/vendas");
    expect(destino?.description).toContain("taxa de fechamento");
    expect(destino?.description).not.toMatch(/convers[ãa]o/i);
  });
});
