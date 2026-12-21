/**
 * A janela do React #418 das consultas que a casca compartilha, reproduzida com
 * os hooks DE VERDADE: o HTML sai de `renderToString` com o cache VAZIO (o
 * servidor nunca tem a resposta), e o `hydrateRoot` roda com o cache JÁ CHEIO —
 * a resposta que a casca (`app/app/layout.tsx`) pediu chegou antes de a página
 * hidratar. Os hooks rodam inteiros; quem chama dubla só o transporte (o
 * `apiClient` ou o `fetch`), para nenhuma busca sair do teste.
 */
import type { ReactElement } from "react";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";

function novoCliente(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

export async function hidratarComCacheCheio(
  tela: () => ReactElement,
  encher: (cache: QueryClient) => void,
): Promise<{ erros: unknown[]; container: HTMLElement; desmontar: () => void }> {
  const html = renderToString(<QueryClientProvider client={novoCliente()}>{tela()}</QueryClientProvider>);

  const cache = novoCliente();
  encher(cache);

  const erros: unknown[] = [];
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);

  let raiz: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    raiz = hydrateRoot(container, <QueryClientProvider client={cache}>{tela()}</QueryClientProvider>, {
      onRecoverableError: (erro) => erros.push(erro),
    });
  });
  erros.push(...consoleError.mock.calls.filter((c) => /hydrat/i.test(String(c[0]))));
  consoleError.mockRestore();
  // Desmontar para os `refetchInterval` dos hooks não seguirem batendo depois do caso.
  return { erros, container, desmontar: () => act(() => raiz?.unmount()) };
}
