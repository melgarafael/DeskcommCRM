/**
 * AS TELAS DO ADMIN MONTAM COM AS PEÇAS DO PADRÃO.
 *
 * Cada tela de `/admin` tinha a sua caixa de aviso, a sua altura de filtro e a sua
 * largura. O padrão está em `docs/design-system/10-telas-de-configuracao.md`; este
 * arquivo impede a volta das cópias. As listas de dívida só ENCOLHEM.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const RAIZ = process.cwd();

function arquivos(pasta: string): string[] {
  return readdirSync(join(RAIZ, pasta), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".tsx") && !e.name.includes(".test."))
    .map((e) => relative(RAIZ, join(e.parentPath, e.name)).replaceAll("\\", "/"));
}

const TELAS = [...arquivos("app/admin/(protected)"), ...arquivos("components/admin")];
const COR_FIXA =
  /\b(?:bg|text|border)-(?:amber|blue|emerald|red|green|yellow|orange|sky)-\d{2,3}\b/;

/** Quem ainda usa cor fixa. Arquivo consertado sai daqui; arquivo novo não entra. */
const DIVIDA_DE_COR = new Set([
  "app/admin/(protected)/cobranca/_planos.tsx",
  "app/admin/(protected)/lgpd/requests/[id]/_client.tsx",
  "components/admin/PlatformModeBanner.tsx",
  "components/admin/tenants/HealthCard.tsx",
  "components/admin/tenants/SuspendedBanner.tsx",
  "components/admin/tenants/TenantOverview.tsx",
]);

describe("telas do admin usam as peças do padrão", () => {
  it("nenhuma tela nova pinta aviso com cor fixa do Tailwind", () => {
    const comCor = TELAS.filter((f) => COR_FIXA.test(readFileSync(join(RAIZ, f), "utf8")));
    expect(
      comCor.filter((f) => !DIVIDA_DE_COR.has(f)),
      "cor fixa ignora o tema escuro e a marca: use <Aviso> ou <Badge>",
    ).toEqual([]);
    expect(
      [...DIVIDA_DE_COR].filter((f) => !comCor.includes(f)),
      "já consertado: tire da lista",
    ).toEqual([]);
  });

  it("filtro de lista não encolhe o controle à mão", () => {
    const encolhido = TELAS.filter((f) =>
      /<SelectTrigger[^>]*className="[^"]*\bh-8\b/.test(readFileSync(join(RAIZ, f), "utf8")),
    );
    expect(encolhido, "use <FiltroDeLista> de components/ui/barra-de-filtros.tsx").toEqual([]);
  });
});
