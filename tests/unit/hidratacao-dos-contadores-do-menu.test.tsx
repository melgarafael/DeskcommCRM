/**
 * OS CONTADORES DO MENU NÃO DIVERGEM NA HIDRATAÇÃO (#5996).
 *
 * Mesma família do #3736 (`hidratacao-do-badge-das-abas.test.tsx`): o `<span>`
 * do número ao lado de "Inbox", "Casos" e "Tarefas" é alimentado por
 * react-query, que **não existe no servidor**. O HTML do SSR sai sem o nó; se a
 * resposta chega DURANTE a hidratação, o primeiro render do cliente já traz o
 * `<span>` e o React compara com um HTML que não o tem — `Minified React error
 * #418` (`isText=false`, divergência de NÓ).
 *
 * É a assinatura medida na #5996: numa instalação nova (banco sem conversas,
 * sem casos, sem tarefas) os três contadores valem zero e o HTML é idêntico ao
 * primeiro render; a partir da segunda rodada no MESMO banco há o que contar, e
 * o erro aparece.
 *
 * Aqui os componentes são os de produção; só as consultas são dublês. O HTML do
 * servidor vem de `renderToString` de verdade e a hidratação é `hydrateRoot` de
 * verdade — o erro perseguido só aparece nesse caminho.
 */
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** O que "chega" do servidor de dados. `null`/vazio = ainda não chegou. */
let contagemDaFila: { fila: number } | null = null;
let casos: { status: string }[] = [];
let tarefas: { due_date: string | null; status: string }[] = [];

vi.mock("@/hooks/inbox/useConversationCounts", () => ({
  useConversationCounts: () => ({ data: contagemDaFila }),
}));
let sessoesDeCanal: { status: string }[] | undefined = undefined;
vi.mock("@/hooks/channels/useChannelSessions", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/channels/useChannelSessions")>();
  return {
    ...real,
    useChannelSessions: () => ({ data: sessoesDeCanal, isError: false }),
  };
});
vi.mock("@/hooks/ai/useCases", () => ({
  useCases: () => ({ data: { cases: casos } }),
}));
vi.mock("@/hooks/tasks/useTasks", () => ({
  useTasks: () => ({ tarefas }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { orgId: "org-1", role: "admin" } }),
}));

import { ConnectionHealthDot } from "@/components/connections/ConnectionHealthDot";
import { ContadorDaFila } from "@/components/shell/ContadorDaFila";
import { ContadorDeCasos } from "@/components/shell/ContadorDeCasos";
import { ContadorDeTarefas } from "@/components/shell/ContadorDeTarefas";

beforeEach(() => {
  contagemDaFila = null;
  casos = [];
  tarefas = [];
  sessoesDeCanal = undefined;
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

/** HTML do servidor com o dado AUSENTE, e o dado chegando antes da hidratação. */
async function hidratarComDadoChegando(
  elemento: () => React.ReactElement,
  entregar: () => void,
): Promise<{ erros: unknown[]; container: HTMLElement }> {
  const html = renderToString(elemento());
  entregar();

  const erros: unknown[] = [];
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);

  await act(async () => {
    hydrateRoot(container, elemento(), {
      onRecoverableError: (erro) => erros.push(erro),
    });
  });
  erros.push(...consoleError.mock.calls.filter((c) => /hydrat/i.test(String(c[0]))));
  return { erros, container };
}

describe("shell › os contadores do menu hidratam sem divergir", () => {
  it("controle: com o dado ausente o SSR não imprime contador nenhum", () => {
    const html = renderToString(
      <>
        <ContadorDaFila compacto={false} />
        <ContadorDeCasos compacto={false} />
        <ContadorDeTarefas compacto={false} />
      </>,
    );
    expect(html).not.toContain("contador-da-fila");
    expect(html).not.toContain("contador-de-casos");
    expect(html).not.toContain("contador-de-tarefas");
  });

  it("o contador da FILA que chega durante a hidratação não força o React a refazer a árvore", async () => {
    const { erros, container } = await hidratarComDadoChegando(
      () => <ContadorDaFila compacto={false} />,
      () => {
        contagemDaFila = { fila: 4 };
      },
    );
    expect(erros, "o React teve de recuperar a árvore: o contador da fila divergiu do HTML").toEqual([]);
    expect(container.textContent).toContain("4");
  });

  it("o contador de CASOS que chega durante a hidratação não força o React a refazer a árvore", async () => {
    const { erros, container } = await hidratarComDadoChegando(
      () => <ContadorDeCasos compacto={false} />,
      () => {
        casos = [{ status: "awaiting_human" }, { status: "awaiting_human" }];
      },
    );
    expect(erros, "o React teve de recuperar a árvore: o contador de casos divergiu do HTML").toEqual([]);
    expect(container.textContent).toContain("2");
  });

  it("o contador de TAREFAS que chega durante a hidratação não força o React a refazer a árvore", async () => {
    const { erros, container } = await hidratarComDadoChegando(
      () => <ContadorDeTarefas compacto={false} />,
      () => {
        tarefas = [
          { due_date: null, status: "pending" },
          { due_date: null, status: "in_progress" },
          { due_date: null, status: "pending" },
        ];
      },
    );
    expect(erros, "o React teve de recuperar a árvore: o contador de tarefas divergiu do HTML").toEqual([]);
    expect(container.textContent).toContain("3");
  });

  it("a bolinha de saúde do canal que chega durante a hidratação não troca a classe nem o rótulo do HTML", async () => {
    const { erros, container } = await hidratarComDadoChegando(
      () => <ConnectionHealthDot />,
      () => {
        sessoesDeCanal = [{ status: "WORKING" }];
      },
    );
    expect(erros, "o React teve de recuperar a árvore: a bolinha de saúde divergiu do HTML").toEqual([]);
    expect(container.querySelector(".bg-success"), "a bolinha não ficou verde depois de montar").not.toBeNull();
  });
});
