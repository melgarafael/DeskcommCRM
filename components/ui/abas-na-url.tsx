"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * As abas de uma tela, com a aba na URL (`?aba=`).
 *
 * Tela que passou de um assunto se divide aqui, e não em rolagem. A aba na URL é
 * o que deixa o link colado no chat, o botão "Ajustar" e a busca do painel (⌘K)
 * abrirem no lugar certo; aba só em `useState` faz todo link salvo cair na
 * primeira.
 *
 * `history.replaceState` e não `router.replace`: os painéis já vieram prontos do
 * servidor, e navegar buscaria a tela inteira de novo a cada clique. O Next
 * acompanha a troca em `useSearchParams`.
 *
 * Os painéis ficam montados (`forceMount`) e só somem da vista: desmontar perderia
 * o que a pessoa digitou e ainda não salvou.
 */
export interface AbaDaTela {
  id: string;
  /** Já traduzido por quem chama. */
  rotulo: string;
  painel: ReactNode;
}

export function AbasNaUrl({
  abas,
  rotulo,
  inicial,
}: {
  abas: readonly AbaDaTela[];
  rotulo: string;
  /** A aba de quem chega sem `?aba=`. Padrão: a primeira. */
  inicial?: string;
}) {
  const caminho = usePathname();
  const params = useSearchParams();
  const pedida = params?.get("aba");
  const primeira = inicial ?? abas[0]?.id ?? "";
  const ativa = abas.some((a) => a.id === pedida) ? pedida! : primeira;

  function irPara(id: string) {
    const q = new URLSearchParams(params?.toString());
    if (id === primeira) q.delete("aba");
    else q.set("aba", id);
    const texto = q.toString();
    window.history.replaceState(null, "", texto ? `${caminho}?${texto}` : caminho);
  }

  return (
    <Tabs value={ativa} onValueChange={irPara} className="space-y-4">
      <TabsList aria-label={rotulo} className="h-auto max-w-full flex-wrap justify-start">
        {abas.map((a) => (
          <TabsTrigger key={a.id} value={a.id}>
            {a.rotulo}
          </TabsTrigger>
        ))}
      </TabsList>
      {abas.map((a) => (
        <TabsContent
          key={a.id}
          value={a.id}
          forceMount
          className="mt-0 space-y-4 data-[state=inactive]:hidden"
        >
          {a.painel}
        </TabsContent>
      ))}
    </Tabs>
  );
}
