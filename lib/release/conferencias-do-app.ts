/**
 * O que a novidade de um fragmento confere e só o aplicativo inteiro sabe: as
 * rotas do menu e o nome do produto.
 *
 * Fonte única das conferências: o CLI de corte (`scripts/cortar-release.ts`) e
 * os testes que exercitam o catálogo real chamam esta função, em vez de cada um
 * montar o seu `Set` de rotas e o seu `replace` do nome.
 *
 * Este módulo importa o catálogo de navegação e a marca, que puxam o logger e o
 * ambiente. Por isso `lib/release/fragmento.ts` NÃO o importa (ele é cerca, e
 * cerca é selecionada pelo import), e o CLI só o carrega, com `import()`, no
 * caminho que confere ou escreve fragmentos — nunca em `--versao-do-changelog`.
 */
import { DEFAULT_APP_NAME } from "@/lib/branding";
import { NAV_CATALOG } from "@/lib/navigation/catalogo";

import type { ConferenciasDaNovidade } from "./fragmento";

export function conferenciasDoApp(): ConferenciasDaNovidade {
  return {
    telasConhecidas: new Set(NAV_CATALOG.map((d) => d.href)),
    nomeDoProduto: DEFAULT_APP_NAME.replace(/crm$/i, ""),
  };
}
