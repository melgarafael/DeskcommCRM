import type { ReactNode } from "react";

import { estadoDoProvedorGoogle } from "@/lib/auth/provedor-google";

/**
 * Mostra a entrada com Google só quando a instalação NÃO disse que ela está
 * desligada — issue #5504.
 *
 * ─── O defeito ──────────────────────────────────────────────────────────────
 *
 * `/login` e `/signup` renderizavam o `EntrarComGoogle` sem perguntar ao
 * GoTrue. Numa instalação sem o provedor Google, a tela oferecia uma entrada
 * que não existe, e quem clicava só então lia a recusa da #1652 ("O Google não
 * está habilitado nesta instalação..."). A pergunta já existia
 * (`estadoDoProvedorGoogle`, lida no clique pela `signInWithGoogle`); faltava
 * fazê-la ANTES de oferecer o botão.
 *
 * ─── A régua é a da #1652, sem mudar nada ───────────────────────────────────
 *
 * Só `desligado` — o `external.google: false` lido nas settings — esconde.
 * `ligado` mostra, e `desconhecido` (rede fora, GoTrue mudo, corpo ilegível)
 * também mostra: "não sei" não prova que o provedor está desligado, e esconder
 * aí tiraria a entrada de uma instalação que a tem. No pior caso é o
 * comportamento de antes desta leitura, e o clique segue recusando com a frase
 * da #1652.
 *
 * ─── Por que um componente assíncrono, e por que dentro de `<Suspense>` ─────
 *
 * A leitura tem prazo de até 4 s (`PRAZO_MS` em `lib/auth/provedor-google.ts`).
 * No clique isso é aceitável; no render, um GoTrue mudo seguraria a tela de
 * entrada inteira. Quem usa este componente o põe dentro de
 * `<Suspense fallback={null}>`: o formulário de e-mail e senha sai na hora, e
 * só o botão espera a resposta. O precedente de leitura das settings no render
 * é o aviso de `/admin/cadastro` (`lib/auth/aviso-da-troca-de-modo.ts`) — lá a
 * tela inteira espera porque é do admin; aqui é a porta de entrada pública, e
 * o que espera é só o botão.
 *
 * `children` em vez de montar o botão aqui: o cadastro esconde junto a frase
 * sobre o plano padrão do Google, que sem o botão não teria do que falar.
 */
export async function SeOGoogleNaoEstiverDesligado({ children }: { children: ReactNode }) {
  const estado = await estadoDoProvedorGoogle();
  if (estado === "desligado") return null;
  return <>{children}</>;
}
