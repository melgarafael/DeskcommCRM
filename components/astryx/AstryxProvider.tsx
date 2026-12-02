"use client";

/**
 * A porta do Astryx (piloto: tela de Contatos).
 *
 * Só a tela que migrou importa este provedor, e é isso que mantém o CSS do
 * Astryx (~47 KB gzip, monolítico) fora das outras ~190 telas enquanto a
 * migração é incremental. A ordem das camadas fica declarada no topo de
 * `app/globals.css` — sem ela, `reset` e `astryx-base` carregados depois do
 * Tailwind passariam a valer MAIS que os utilitários do produto inteiro.
 *
 * Três coisas que este provedor NÃO decide, e lê de quem decide:
 *  - o tema claro/escuro vem de `useTheme()` (`lib/theme.tsx`). O `<Theme>` em
 *    modo `system` seguiria o sistema operacional e ignoraria a escolha feita no
 *    produto; em modo explícito ele escreve no `<html>` o mesmo `data-theme`
 *    que `lib/theme.tsx` já escreveu.
 *  - a cor vem dos tokens do produto e da marca do banco, pela ponte
 *    (`./ponte.css`) — o tema do Astryx aqui não declara cor nenhuma.
 *  - o idioma vem de `useIdioma()`; os textos internos dos componentes (fechar,
 *    paginação, datas) usam o catálogo do Astryx no mesmo idioma.
 */

import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "./ponte.css";

import Link from "next/link";
import type { ReactNode } from "react";
import { Theme, defineTheme } from "@astryxdesign/core/theme";
import { LinkProvider } from "@astryxdesign/core/Link";
import { InternationalizationProvider } from "@astryxdesign/core/i18n";
import ptBR from "@astryxdesign/core/locales/pt-BR.generated.js";
import esES from "@astryxdesign/core/locales/es-ES.generated.js";
import { useTheme } from "@/lib/theme";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import type { Idioma } from "@/lib/i18n/idiomas";

/** Sem token: quem pinta é a ponte. O nome só identifica o escopo no DOM. */
const TEMA_DO_PRODUTO = defineTheme({ name: "produto" });

const CATALOGOS = { "pt-BR": ptBR, "es-ES": esES };

/**
 * Idioma do produto → locale do Astryx. Idioma sem catálogo do Astryx cai no
 * inglês embutido, que é o mesmo comportamento do componente sem provedor.
 */
export function localeDoAstryx(idioma: Idioma): string {
  if (idioma === "pt-BR") return "pt-BR";
  if (idioma === "es") return "es-ES";
  return "en";
}

export function AstryxProvider({ children }: { children: ReactNode }) {
  const { resolvedTheme } = useTheme();
  const idioma = useIdioma();
  return (
    <Theme theme={TEMA_DO_PRODUTO} mode={resolvedTheme}>
      <LinkProvider component={Link}>
        <InternationalizationProvider locale={localeDoAstryx(idioma)} messages={CATALOGOS}>
          {children}
        </InternationalizationProvider>
      </LinkProvider>
    </Theme>
  );
}
