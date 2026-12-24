/**
 * O MODAL QUE MOSTRA UMA VEZ O QUE MUDOU.
 *
 * O que este arquivo prende, e o defeito de cada caso:
 *
 * - "uma vez, mesmo com recarga": o "já vi" é gravado AO ABRIR. Gravar ao fechar
 *   devolveria o modal a quem navegou pelo link sem clicar em "Entendi".
 * - o filtro de visibilidade: link para tela que o papel não alcança é um beco.
 * - a convivência: com outro diálogo aberto o modal espera, e abre quando ele sai.
 * - o cadastro de MFA: travado na primeira renderização, porque a revalidação da
 *   Server Action muda o `enrolled` no meio do fluxo.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArquivoDeNovidades } from "@/lib/novidades/tipos";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import {
  __zerarRegistroDasNovidadesParaTeste,
  chaveDasNovidadesVistas,
  NovidadesModal,
  TETO_DA_ESPERA_MS,
} from "./NovidadesModal";

const sessao = vi.hoisted(() => ({
  user: { id: "user-1", is_platform_admin: false, support: null as unknown },
  activeOrg: { orgId: "org-1", name: "Loja", role: "viewer" } as {
    orgId: string;
    name: string;
    role: string;
  },
}));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: sessao.user, activeOrg: sessao.activeOrg }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useIdioma: () => "pt-BR" }));
/** O aviso de atualização agendada. Padrão: respondido, sem aviso. */
const consulta = vi.hoisted(() => ({ isPending: false, fetchStatus: "idle", isError: false }));
vi.mock("@/hooks/system/useAtualizacaoAgendada", () => ({
  useAtualizacaoAgendada: () => ({ ...consulta }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));

// Relógio e data FIXOS: nada na suíte deve depender do dia em que ela roda.
const AGORA = new Date("2026-12-20T15:00:00Z");
const hoje = "2026-12-20";
/** Organização que já existia bem antes das releases: o aviso vale para ela. */
const ANTIGA = "2024-03-01T12:00:00Z";

/** `/app/inbox` o viewer alcança; `/app/agenda/avisos` pede admin. */
const ARQUIVO: ArquivoDeNovidades = {
  formato: 1,
  releases: [
    {
      versao: "1.5.0",
      data: hoje,
      itens: [
        { texto: "Agora dá para filtrar as conversas por etiqueta", tela: "/app/inbox" },
        { texto: "O aviso de agendamento chega no WhatsApp", tela: "/app/agenda/avisos" },
      ],
    },
  ],
};

/** A tela é olhada num quadro de animação: sem avançar um, nada abriria. */
function quadro() {
  act(() => {
    vi.advanceTimersByTime(16);
  });
}

function montar(props: Partial<React.ComponentProps<typeof NovidadesModal>> = {}) {
  const tela = render(
    <NovidadesModal
      arquivo={ARQUIVO}
      versaoInstalada="1.5.0"
      cadastroDeMfaPendente={false}
      empresaConfiguradaEm={ANTIGA}
      {...props}
    />,
  );
  quadro();
  return tela;
}

const CHAVE = chaveDasNovidadesVistas("user-1");

beforeEach(() => {
  vi.useFakeTimers({
    now: AGORA,
    toFake: ["Date", "setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  window.localStorage.clear();
  __zerarRegistroDasNovidadesParaTeste();
  Object.assign(consulta, { isPending: false, fetchStatus: "idle", isError: false });
  sessao.user = { id: "user-1", is_platform_admin: false, support: null };
  sessao.activeOrg = { orgId: "org-1", name: "Loja", role: "viewer" };
});
// Diálogos postiços ficam no `body`: se um caso falhar antes de removê-los, o
// seguinte os veria como diálogo aberto e falharia por tabela.
const postiços: HTMLElement[] = [];
function dialogoPostico(role: "dialog" | "alertdialog"): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("role", role);
  el.setAttribute("data-state", "open");
  document.body.appendChild(el);
  postiços.push(el);
  return el;
}
afterEach(() => {
  cleanup();
  for (const el of postiços.splice(0)) el.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Deixa o observador avisar e o quadro de animação rodar. */
async function passarUmQuadro(ms = 20) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("o modal de novidades", () => {
  it("abre com os itens e um link para cada tela, no rótulo do menu", () => {
    sessao.activeOrg.role = "admin";
    montar();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Agora dá para filtrar as conversas por etiqueta")).toBeTruthy();
    expect(screen.getByText("Abrir Inbox").closest("a")?.getAttribute("href")).toBe("/app/inbox");
    expect(screen.getByText("Abrir Aviso de agendamento").closest("a")?.getAttribute("href")).toBe(
      "/app/agenda/avisos",
    );
  });

  it("quem é viewer não vê o item da tela que só o admin alcança", () => {
    montar();
    expect(screen.getByText("Agora dá para filtrar as conversas por etiqueta")).toBeTruthy();
    expect(screen.queryByText("O aviso de agendamento chega no WhatsApp")).toBeNull();
  });

  it("grava o 'já vi' ao ABRIR, sem esperar o clique, e não reabre na recarga", () => {
    const primeira = montar();
    expect(screen.getByRole("dialog")).toBeTruthy();
    // Nenhum clique: a pessoa seguiu por um link, ou recarregou a página.
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
    primeira.unmount();
    // Recarregar o documento zera o módulo; o registro é zerado como ele.
    __zerarRegistroDasNovidadesParaTeste();

    montar();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("'Entendi' fecha o modal", () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Entendi" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("fechado nesta carga, um componente remontado SEM recarregar não reabre", () => {
    const primeira = montar();
    fireEvent.click(screen.getByRole("button", { name: "Entendi" }));
    primeira.unmount();
    // Sem zerar o registro: é o mesmo documento, só o componente foi remontado.
    montar();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("o 'já vi' é de cada pessoa: outra conta no mesmo navegador ainda vê", () => {
    window.localStorage.setItem(chaveDasNovidadesVistas("outra-pessoa"), "1.5.0");
    montar();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("versão já vista: não abre", () => {
    window.localStorage.setItem(CHAVE, "1.5.0");
    montar();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("versão que não é número (imagem de desenvolvimento): não abre nem grava", () => {
    montar({ versaoInstalada: "dev" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("sessão de suporte (impersonação): não abre nem grava", () => {
    sessao.user = { ...sessao.user, support: { id: "s-1" } };
    montar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });
});

/** O arquivo de uma atualização: uma release por versão, cada uma com o seu texto. */
function arquivoCom(...versoes: string[]): ArquivoDeNovidades {
  return {
    formato: 1,
    releases: versoes.map((versao) => ({
      versao,
      data: hoje,
      itens: [{ texto: `Novidade da ${versao} para quem usa`, tela: "/app/inbox" }],
    })),
  };
}

/** Recarregar o documento: desmonta e esquece o que a carga tinha decidido. */
function recarregar() {
  cleanup();
  __zerarRegistroDasNovidadesParaTeste();
}

describe("o modal em instalação nova", () => {
  /** Terminou o onboarding no mesmo dia da release: para ela nada "mudou". */
  const NOVA = "2026-12-20T10:00:00Z";

  it.each([
    ["no dia da release", NOVA],
    ["sem onboarding", null],
  ])("%s: não abre, grava a versão instalada, e a atualização seguinte aparece", (_c, em) => {
    montar({ empresaConfiguradaEm: em });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");

    recarregar();
    montar({ empresaConfiguradaEm: em, versaoInstalada: "1.6.0", arquivo: arquivoCom("1.6.0") });
    expect(screen.getByText("Novidade da 1.6.0 para quem usa")).toBeTruthy();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.6.0");
  });

  it("com registro de versão anterior, abre mesmo em organização nova", () => {
    window.localStorage.setItem(CHAVE, "1.4.0");
    montar({ empresaConfiguradaEm: NOVA });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });

  it("a gravação silenciosa não espera a tela ficar livre", () => {
    dialogoPostico("dialog");
    montar({ empresaConfiguradaEm: NOVA });
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });

  it("arquivo vazio grava a linha de base, e pular a versão com novidades ainda avisa", () => {
    montar({ arquivo: arquivoCom() });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");

    recarregar();
    // Da 1.5.0 direto para a 1.7.0: as novidades são da 1.6.0.
    montar({ versaoInstalada: "1.7.0", arquivo: arquivoCom("1.6.0") });
    expect(screen.getByText("Novidade da 1.6.0 para quem usa")).toBeTruthy();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.7.0");
  });

  it.each([
    ["sessão de suporte", {}, true],
    ["cadastro de MFA pendente", { cadastroDeMfaPendente: true }, false],
    ["versão que não é número", { versaoInstalada: "dev" }, false],
  ])("%s: não grava nem a linha de base", (_c, props, suporte) => {
    if (suporte) sessao.user = { ...sessao.user, support: { organization_id: "org-1" } };
    montar({ empresaConfiguradaEm: NOVA, ...props });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("o MFA concluído no meio do fluxo não libera a gravação na mesma carga", () => {
    const tela = (pendente: boolean) => (
      <NovidadesModal
        arquivo={ARQUIVO}
        versaoInstalada="1.5.0"
        cadastroDeMfaPendente={pendente}
        empresaConfiguradaEm={NOVA}
      />
    );
    const { rerender } = render(tela(true));
    rerender(tela(false));
    quadro();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("downgrade não regrava o registro", () => {
    window.localStorage.setItem(CHAVE, "1.9.0");
    montar({ empresaConfiguradaEm: NOVA });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.9.0");
  });
});

describe("o modal e o aviso da atualização agendada", () => {
  const redesenhar = (rerender: (ui: React.ReactElement) => void) => {
    rerender(
      <NovidadesModal
        arquivo={ARQUIVO}
        versaoInstalada="1.5.0"
        cadastroDeMfaPendente={false}
        empresaConfiguradaEm={ANTIGA}
      />,
    );
    quadro();
  };

  it("com o aviso pendente não abre nem grava; chegando sem aviso, abre", async () => {
    Object.assign(consulta, { isPending: true, fetchStatus: "fetching" });
    const { rerender } = montar();
    // Passado o teto da espera: ela nem começou, então não há prazo correndo.
    await passarUmQuadro(TETO_DA_ESPERA_MS + 1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();

    Object.assign(consulta, { isPending: false, fetchStatus: "idle" });
    redesenhar(rerender);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });

  it.each([
    ["erro na consulta", { isPending: false, fetchStatus: "idle", isError: true }],
    ["rede parada", { isPending: true, fetchStatus: "paused" }],
  ])("%s: não segura o modal", (_caso, estadoDaConsulta) => {
    Object.assign(consulta, estadoDaConsulta);
    montar();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("já aberto, uma nova consulta pendente não tira o modal da frente", () => {
    Object.assign(consulta, { isError: true });
    const { rerender } = montar();
    Object.assign(consulta, { isPending: true, fetchStatus: "fetching", isError: false });
    redesenhar(rerender);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("outra pessoa na mesma aba, sem recarregar, espera o aviso desde o começo", () => {
    const primeira = montar();
    expect(screen.getByRole("dialog")).toBeTruthy();
    // Sai e entra outra conta: o documento é o mesmo, então o módulo não é zerado.
    primeira.unmount();
    sessao.user = { ...sessao.user, id: "user-2" };
    Object.assign(consulta, { isPending: true, fetchStatus: "fetching" });

    const { rerender } = montar();
    expect(screen.queryByRole("dialog")).toBeNull();
    Object.assign(consulta, { isPending: false, fetchStatus: "idle" });
    redesenhar(rerender);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("instalação nova grava a linha de base sem esperar o aviso", () => {
    Object.assign(consulta, { isPending: true, fetchStatus: "fetching" });
    montar({ empresaConfiguradaEm: null });
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });
});

describe("o modal e os outros diálogos", () => {
  it("espera um diálogo aberto e abre quando ele fecha", async () => {
    const outro = dialogoPostico("dialog");

    montar();
    expect(screen.queryByText("Novidades")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();

    outro.setAttribute("data-state", "closed");
    await passarUmQuadro();
    expect(screen.getByText("Novidades")).toBeTruthy();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });

  it("um alertdialog aberto também segura o modal", () => {
    dialogoPostico("alertdialog");
    montar();
    expect(screen.queryByText("Novidades")).toBeNull();
  });

  it('um diálogo que declara aria-modal="true" segura o modal', () => {
    dialogoPostico("dialog").setAttribute("aria-modal", "true");
    montar();
    expect(screen.queryByText("Novidades")).toBeNull();
  });

  it("um Popover aberto (role=dialog, sem aria-modal) NÃO segura o modal", () => {
    // O Popover do Radix é um `role="dialog"` aberto que não trava a tela: se
    // segurasse, a novidade ficaria adiada enquanto houvesse um seletor aberto.
    render(
      <Popover open>
        <PopoverTrigger>abrir seletor</PopoverTrigger>
        <PopoverContent>conteúdo do seletor</PopoverContent>
      </Popover>,
    );
    const popover = screen.getByText("conteúdo do seletor").closest('[role="dialog"]');
    expect(popover?.getAttribute("data-state")).toBe("open");
    expect(popover?.getAttribute("aria-modal")).toBeNull();

    montar();
    expect(screen.getByText("Novidades")).toBeTruthy();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });

  it('um role=dialog solto com aria-modal="false" também não segura', () => {
    dialogoPostico("dialog").setAttribute("aria-modal", "false");
    montar();
    expect(screen.getByText("Novidades")).toBeTruthy();
  });
});

/**
 * Troca o `MutationObserver` por um que anota o que cada instância observou e
 * quando foi desligada. O Radix cria os seus próprios observadores, então só
 * contam os que observam o `documentElement`: são os da espera do modal.
 */
function espiarObservadores() {
  const Original = MutationObserver;
  const instancias: {
    daEspera: boolean;
    chamadas: Array<[Node, MutationObserverInit | undefined]>;
    desligou: number;
  }[] = [];
  class Espiao extends Original {
    registro = {
      daEspera: false,
      chamadas: [] as Array<[Node, MutationObserverInit | undefined]>,
      desligou: 0,
    };
    constructor(cb: MutationCallback) {
      super(cb);
      instancias.push(this.registro);
    }
    observe(alvo: Node, opcoes?: MutationObserverInit) {
      if (alvo === document.documentElement) this.registro.daEspera = true;
      this.registro.chamadas.push([alvo, opcoes]);
      super.observe(alvo, opcoes);
    }
    disconnect() {
      this.registro.desligou += 1;
      super.disconnect();
    }
  }
  vi.stubGlobal("MutationObserver", Espiao);
  return { daEspera: () => instancias.filter((i) => i.daEspera) };
}

describe("o observador da espera", () => {
  it("só existe enquanto há o que esperar: tela livre não cria observador", () => {
    const obs = espiarObservadores();
    montar();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(obs.daEspera()).toHaveLength(0);
  });

  it("observa só o body (childList) e o data-state, e se desliga (disconnect) ao abrir", async () => {
    const obs = espiarObservadores();
    const outro = dialogoPostico("dialog");
    montar();
    const [espera] = obs.daEspera();
    expect(obs.daEspera()).toHaveLength(1);
    expect(espera?.chamadas).toEqual([
      [document.body, { childList: true }],
      [
        document.documentElement,
        { attributes: true, attributeFilter: ["data-state"], subtree: true },
      ],
    ]);
    expect(espera?.desligou).toBe(0);

    outro.setAttribute("data-state", "closed");
    await passarUmQuadro();
    expect(screen.getByText("Novidades")).toBeTruthy();
    expect(espera?.desligou).toBeGreaterThan(0);
  });

  it("se desliga (disconnect) ao desmontar, sem abrir", () => {
    const obs = espiarObservadores();
    dialogoPostico("dialog");
    const { unmount } = montar();
    const [espera] = obs.daEspera();
    expect(espera?.desligou).toBe(0);
    unmount();
    expect(espera?.desligou).toBeGreaterThan(0);
  });

  it("agrupa várias mutações num só quadro de animação", async () => {
    const quadro = vi.spyOn(window, "requestAnimationFrame");
    const outro = dialogoPostico("dialog");
    montar();
    quadro.mockClear(); // o que o React ou o Radix tenham pedido até aqui não conta
    for (let n = 0; n < 5; n++) outro.setAttribute("data-state", n % 2 ? "open" : "closed");
    outro.setAttribute("data-state", "open");
    await act(async () => {
      await Promise.resolve();
    });
    expect(quadro).toHaveBeenCalledTimes(1);
  });

  it("depois de 30 s desiste (disconnect) e não abre mais nesta carga, nem quando o diálogo sai", async () => {
    const obs = espiarObservadores();
    const outro = dialogoPostico("dialog");
    montar();
    const [espera] = obs.daEspera();

    await passarUmQuadro(TETO_DA_ESPERA_MS - 1);
    expect(espera?.desligou).toBe(0);
    await passarUmQuadro(2);
    expect(espera?.desligou).toBeGreaterThan(0);

    outro.setAttribute("data-state", "closed");
    await passarUmQuadro(100);
    expect(screen.queryByText("Novidades")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("abrir dentro do teto não deixa o relógio de 30 s ligado", async () => {
    const outro = dialogoPostico("dialog");
    montar();
    outro.setAttribute("data-state", "closed");
    await passarUmQuadro();
    expect(screen.getByText("Novidades")).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("o link do item", () => {
  it("clique simples fecha o modal", () => {
    montar();
    fireEvent.click(screen.getAllByRole("link")[0]!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["ctrl", { ctrlKey: true }],
    ["meta", { metaKey: true }],
    ["shift", { shiftKey: true }],
    ["alt", { altKey: true }],
    ["botão do meio", { button: 1 }],
  ])("clique com %s não fecha o modal", (_nome, init) => {
    montar();
    fireEvent.click(screen.getAllByRole("link")[0]!, init);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("o modal e o cadastro obrigatório de MFA", () => {
  it("não abre enquanto o cadastro está pendente", () => {
    montar({ cadastroDeMfaPendente: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("a decisão é travada: o servidor passar a dizer 'cadastrado' no meio do fluxo não abre o modal", () => {
    const { rerender } = montar({ cadastroDeMfaPendente: true });
    rerender(
      <NovidadesModal arquivo={ARQUIVO} versaoInstalada="1.5.0" cadastroDeMfaPendente={false} empresaConfiguradaEm={ANTIGA} />,
    );
    quadro();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("quem já tinha o MFA cadastrado vê o modal normalmente", () => {
    montar({ cadastroDeMfaPendente: false });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("o modal com MFA pendente e remonte sem recarregar", () => {
  const tela = (pendente: boolean, versaoInstalada = "1.5.0") => (
    <NovidadesModal
      arquivo={ARQUIVO}
      versaoInstalada={versaoInstalada}
      cadastroDeMfaPendente={pendente}
      empresaConfiguradaEm={ANTIGA}
    />
  );

  it("carga que começou com o MFA pendente não abre nem grava num remonte, já cadastrado", () => {
    // O remonte relê a prop (agora `false`): quem segura é a carga desabilitada.
    render(tela(true)).unmount();
    render(tela(false));
    quadro();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("remonte já com o MFA pendente não grava a linha de base por cima da novidade não vista", () => {
    // Tela ocupada: há o que mostrar, o modal não abriu e nada foi gravado.
    dialogoPostico("dialog");
    render(tela(false)).unmount();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();

    // A carga já está habilitada; só a trava do componente impede a gravação.
    render(tela(true));
    quadro();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });
});

describe("o modal em StrictMode (efeitos e estados montados duas vezes)", () => {
  const tela = (empresaConfiguradaEm: string | null) => (
    <StrictMode>
      <NovidadesModal
        arquivo={ARQUIVO}
        versaoInstalada="1.5.0"
        cadastroDeMfaPendente={false}
        empresaConfiguradaEm={empresaConfiguradaEm}
      />
    </StrictMode>
  );

  it("organização antiga sem registro: abre um só diálogo, que continua aberto", async () => {
    render(tela(ANTIGA));
    await passarUmQuadro();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });

  it("instalação nova: não abre, e grava a linha de base", async () => {
    render(tela(null));
    await passarUmQuadro();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });
});
