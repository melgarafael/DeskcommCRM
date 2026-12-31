import { useSyncExternalStore } from "react";
import type { UseQueryResult } from "@tanstack/react-query";

/** Loja que nunca muda: o valor não vem de fora, vem de ONDE a leitura acontece. */
const semAssinatura = () => () => {};
const noCliente = () => true;
const noServidor = () => false;

/**
 * `true` só DEPOIS da hidratação — e `false` no servidor E no primeiro render do
 * cliente, que é justamente o da hidratação (`getServerSnapshot`).
 *
 * Existe por causa da #3736: o badge de contagem das abas do Inbox é alimentado
 * por `useConversationCounts` (react-query). No SSR não há contagem e o HTML sai
 * sem o `<span>`; quando a resposta chegava DURANTE a hidratação, o render do
 * cliente já trazia o badge, o React comparava com um HTML que não tinha o nó, e
 * a carga virava React #418 (`Minified React error #418`, `isText=false`).
 *
 * Com esta marca, o primeiro render do cliente é idêntico ao do servidor por
 * CONSTRUÇÃO — e a contagem aparece logo em seguida, na re-renderização que o
 * `useSyncExternalStore` provoca ao trocar o snapshot. Não é `useEffect`
 * copiando para estado (que renderiza duas vezes e ainda deixa a janela aberta):
 * é a mesma leitura que o React usa para decidir se o HTML bate.
 */
export function useDepoisDeMontar(): boolean {
  return useSyncExternalStore(semAssinatura, noCliente, noServidor);
}

/**
 * A consulta como o SERVIDOR a vê, até a árvore montar.
 *
 * A casca (`app/app/layout.tsx`) busca canais, avisos, casos, versão e tarefas
 * antes de a página hidratar. Quando a resposta chegava primeiro, a página lia o
 * cache já cheio no render da hidratação e montava outra árvore que a do HTML —
 * React #418, três vezes no mesmo dia (#6555, #6697, #6743), sempre por um
 * consumidor novo que não sabia que precisava da marca. A marca mora aqui, no
 * hook que a casca compartilha, e não em cada tela: quem consome não tem como
 * esquecê-la. Vigiado por `tests/unit/hidratacao-hooks-da-casca-com-a-marca.test.ts`.
 *
 * Antes de montar devolve o que o SSR devolve para uma consulta sem cache:
 * `pending`, sem dado, sem erro, e carregando se (e só se) ela está habilitada —
 * uma consulta desligada no servidor não carrega, e a tela que mostra "sem
 * permissão" não pode virar esqueleto na hidratação. Na navegação pelo cliente
 * `useDepoisDeMontar` já é `true` no primeiro render: nada pisca.
 *
 * Proxy, e não `{ ...consulta }`: o resultado do react-query é ele mesmo um
 * Proxy que anota cada campo LIDO e só re-renderiza quem consome quando um
 * campo anotado muda (`QueryObserver.trackResult`). O espalhamento lia TODOS os
 * campos no render da hidratação, e a anotação não se desfaz: quem lê só `data`
 * passava a renderizar a cada `isFetching` da sondagem. Aqui o campo do estado
 * do servidor sai da tabela, e o resto é lido — e anotado — só quando quem
 * consome o lê. Vigiado por `tests/unit/consulta-depois-de-montar-rastreia-so-o-lido.test.tsx`.
 */
export function useConsultaDepoisDeMontar<TData, TError>(
  consulta: UseQueryResult<TData, TError>,
  habilitada: boolean,
): UseQueryResult<TData, TError> {
  const montado = useDepoisDeMontar();
  if (montado) return consulta;
  const doServidor: Readonly<Record<PropertyKey, unknown>> = {
    data: undefined,
    dataUpdatedAt: 0,
    error: null,
    isError: false,
    isFetched: false,
    isFetchedAfterMount: false,
    isFetching: habilitada,
    fetchStatus: habilitada ? "fetching" : "idle",
    isLoading: habilitada,
    isInitialLoading: habilitada,
    isLoadingError: false,
    isPending: true,
    isPlaceholderData: false,
    isRefetchError: false,
    isRefetching: false,
    isSuccess: false,
    status: "pending",
  } satisfies Partial<UseQueryResult<TData, TError>>;
  return new Proxy(consulta, {
    get: (alvo, campo) => (Object.hasOwn(doServidor, campo) ? doServidor[campo] : Reflect.get(alvo, campo)),
  });
}
