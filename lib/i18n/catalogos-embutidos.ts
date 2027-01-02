/**
 * Os catálogos que já nascem carregados — NO SERVIDOR, NO WORKER E NOS TESTES.
 *
 * No navegador este arquivo é trocado por `catalogos-embutidos.navegador.ts`,
 * que é vazio. A troca é a entrada `#catalogos-embutidos` de `imports` no
 * `package.json`, pela condição `browser`: o processo do servidor atende
 * qualquer idioma a qualquer momento e lê de forma síncrona; o navegador serve
 * uma pessoa só, e baixa o catálogo dela em `catalogos.ts`.
 *
 * Importe sempre `#catalogos-embutidos`, nunca este caminho: o caminho direto
 * põe todos os catálogos no pacote de todo usuário.
 */
import type { Idioma } from "./idiomas";

import en from "./traducoes/en.json";
import fr from "./traducoes/fr.json";
import ptPT from "./traducoes/pt-PT.json";
import tr from "./traducoes/tr.json";
import uk from "./traducoes/uk.json";

export const CATALOGOS_EMBUTIDOS: Partial<Record<Idioma, Readonly<Record<string, string>>>> = {
  en,
  fr,
  "pt-PT": ptPT,
  tr,
  uk,
};
