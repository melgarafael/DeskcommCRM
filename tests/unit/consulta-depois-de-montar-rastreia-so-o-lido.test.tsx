/**
 * A MARCA DE HIDRATAÇÃO NÃO FAZ QUEM LÊ SÓ `data` RENDERIZAR A CADA SONDAGEM.
 *
 * O resultado do react-query é um Proxy que anota os campos lidos e só
 * re-renderiza quem consome quando um campo anotado muda. A anotação acumula e
 * não se desfaz. Se `useConsultaDepoisDeMontar` lê todos os campos no render da
 * hidratação (um `{ ...consulta }`), todos ficam anotados para sempre, e um
 * `isFetching` que vai e volta a cada sondagem (30 s no `InboxFilters`, 10 s no
 * `ConnectionsClient`) re-renderiza a tela sem nada ter mudado nela.
 *
 * O caminho é o da produção: HTML de `renderToString` e `hydrateRoot` com o cache
 * cheio, e só então a sondagem. O segundo caso é o controle: quando o `data`
 * muda, o contador TEM de andar, senão o primeiro passa por contador morto.
 */
import { act, Profiler } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";

import { useConsultaDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { hidratarComCacheCheio } from "@/tests/helpers/hidratar-com-cache";

const CHAVE = ["consulta-rastreada"];
let resposta = { n: 1 };
let renders = 0;

function LeSoOData() {
  const { data } = useConsultaDepoisDeMontar(
    useQuery({ queryKey: CHAVE, queryFn: () => Promise.resolve(resposta) }),
    true,
  );
  return <span>{data?.n ?? "-"}</span>;
}

/** Conta os commits pelo `Profiler`: render que não houve não chega aqui. */
function Contado() {
  return (
    <Profiler id="le-so-o-data" onRender={() => (renders += 1)}>
      <LeSoOData />
    </Profiler>
  );
}

/** Espera a busca acabar e as notificações (agendadas em `setTimeout`) saírem. */
async function assentar(cliente: QueryClient) {
  await act(async () => {
    while (cliente.isFetching() > 0) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
  });
}

async function hidratar() {
  let cliente: QueryClient | undefined;
  const r = await hidratarComCacheCheio(
    () => <Contado />,
    (cache) => {
      cliente = cache;
      cache.setQueryData(CHAVE, resposta);
    },
  );
  if (!cliente) throw new Error("o cache não foi entregue ao teste");
  await assentar(cliente);
  return { ...r, cliente };
}

let desmontar: (() => void) | undefined;
afterEach(() => {
  desmontar?.();
  desmontar = undefined;
  document.body.innerHTML = "";
  resposta = { n: 1 };
  renders = 0;
});

describe("useConsultaDepoisDeMontar › só o campo lido re-renderiza", () => {
  it("a sondagem que só mexe no isFetching não renderiza de novo quem lê só data", async () => {
    const { cliente, container, erros, desmontar: d } = await hidratar();
    desmontar = d;
    expect(erros).toEqual([]);
    expect(container.textContent).toBe("1");

    const antes = renders;
    await act(async () => {
      await cliente.refetchQueries({ queryKey: CHAVE });
    });
    await assentar(cliente);

    expect(renders - antes).toBe(0);
  });

  it("controle: quando o data muda, o contador anda e a tela mostra o novo valor", async () => {
    const { cliente, container, desmontar: d } = await hidratar();
    desmontar = d;

    const antes = renders;
    resposta = { n: 2 };
    await act(async () => {
      await cliente.refetchQueries({ queryKey: CHAVE });
    });
    await assentar(cliente);

    expect(renders - antes).toBeGreaterThan(0);
    expect(container.textContent).toBe("2");
  });
});
