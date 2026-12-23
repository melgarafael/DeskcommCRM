/**
 * ABA OCULTA DERRUBA A ASSINATURA DE `postgres_changes` (#6138).
 *
 * O poller do Realtime fica ligado enquanto existir qualquer assinatura e, em
 * produção, responde por ~66% do tempo do banco. O `useRealtimeChannel` só
 * removia o canal ao desmontar: uma aba esquecida em segundo plano segurava o
 * poller a noite inteira.
 *
 * A regra tem três pontas, e as três estão presas aqui:
 *  - oculto por mais de `TEMPO_PARA_PAUSAR_OCULTA_MS` remove o canal de vez;
 *  - oculto por menos que isso (troca rápida de aba) não pisca nem reassina;
 *  - ao voltar, reassina e invalida as chaves afetadas;
 *  - os três canais que existem justamente para avisar com a aba escondida
 *    continuam de pé: `useInboundMessageAlerts`, `useInboundCallAlerts` e o
 *    `voice-calls` de `useVoiceCallSession` (o banner de ligação recebida só
 *    escuta este último; pausado, a ligação que toca com a aba oculta se perde).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type * as Prefs from "@/lib/notifications/prefs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Callback = (s: string) => void;
const mock = vi.hoisted(() => ({
  prepare: vi.fn(),
  channel: vi.fn(),
  remove: vi.fn(),
  callbacks: [] as Callback[],
}));

vi.mock("@/lib/supabase/browser", () => ({
  prepareRealtimeAuthentication: mock.prepare,
  createClient: () => ({ channel: mock.channel, removeChannel: mock.remove }),
}));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-do-6138" }),
  usePermission: () => true,
}));

vi.mock("@/lib/notifications/push_client", () => ({
  syncPushSubscription: async () => undefined,
}));

vi.mock("@/lib/notifications/prefs", async (importOriginal) => ({
  ...(await importOriginal<typeof Prefs>()),
  canalLigado: () => false,
}));

vi.mock("@/lib/notifications/deliver", () => ({
  entregarAviso: () => undefined,
}));

import { useInboundCallAlerts } from "@/hooks/calls/useInboundCallAlerts";
import { useInboundMessageAlerts } from "@/hooks/notifications/useInboundMessageAlerts";
import { useRealtimeChannel, type UseRealtimeChannelOpts } from "./useRealtimeChannel";
import { __zerarTrocasParaTeste, abrirTroca, trocaDeOrganizacaoEmCurso } from "@/lib/realtime/troca-de-organizacao";

/** Contrato da issue #6138: 60 s de carência antes de derrubar o canal. */
const TEMPO_PARA_PAUSAR_OCULTA_MS = 60_000;

let visibilidade: DocumentVisibilityState = "visible";

function definirVisibilidade(valor: DocumentVisibilityState) {
  visibilidade = valor;
  document.dispatchEvent(new Event("visibilitychange"));
}

function montar(opcoes: Partial<UseRealtimeChannelOpts> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidar = vi.spyOn(qc, "invalidateQueries");
  const entregas: unknown[] = [];
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    () =>
      useRealtimeChannel({
        name: "inbox-teste",
        postgresChanges: { event: "*", schema: "public", table: "conversations" },
        onChange: (payload) => entregas.push(payload),
        queryKeys: [["conversas"], ["contagem"]],
        ...opcoes,
      }),
    { wrapper },
  );
  return { hook, invalidar, entregas };
}

const avancar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  visibilidade = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibilidade,
  });
  mock.callbacks = [];
  mock.prepare.mockResolvedValue(undefined);
  mock.channel.mockImplementation(() => {
    const indice = mock.callbacks.length;
    const canal = {
      indice,
      on: vi.fn(() => canal),
      subscribe: vi.fn((cb: Callback) => {
        mock.callbacks[indice] = cb;
        return canal;
      }),
    };
    return canal;
  });
  mock.remove.mockImplementation((canal: { indice: number }) => {
    mock.callbacks[canal.indice]?.("CLOSED");
    return Promise.resolve("ok");
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("canal de tela para com a aba oculta (#6138)", () => {
  it("oculto por mais que a carência remove o canal e não volta a assinar enquanto escondido", async () => {
    const { hook } = montar();
    await act(async () => {});
    expect(mock.channel).toHaveBeenCalledTimes(1);

    await act(async () => definirVisibilidade("hidden"));
    await avancar(TEMPO_PARA_PAUSAR_OCULTA_MS - 1);
    expect(mock.remove, "removeu antes da carência").not.toHaveBeenCalled();

    await avancar(1);
    expect(mock.remove, "o canal continuou de pé com a aba oculta").toHaveBeenCalledTimes(1);
    expect(hook.result.current.status).toBe("closed");

    await avancar(5 * TEMPO_PARA_PAUSAR_OCULTA_MS);
    expect(mock.channel, "reassou canal com a aba ainda oculta").toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it("troca rápida de aba (menos que a carência) não derruba nem reassina o canal", async () => {
    const { hook, invalidar } = montar();
    await act(async () => {});
    expect(mock.channel).toHaveBeenCalledTimes(1);

    await act(async () => definirVisibilidade("hidden"));
    await avancar(TEMPO_PARA_PAUSAR_OCULTA_MS - 1);
    await act(async () => definirVisibilidade("visible"));
    await avancar(1);
    await act(async () => {});

    expect(mock.remove).not.toHaveBeenCalled();
    expect(mock.channel).toHaveBeenCalledTimes(1);
    expect(invalidar, "invalidou consultas sem ter havido pausa").not.toHaveBeenCalled();
    hook.unmount();
  });

  it("ao voltar depois da pausa reassina e invalida as chaves afetadas", async () => {
    const { hook, invalidar, entregas } = montar();
    await act(async () => {});
    mock.callbacks[0]!("SUBSCRIBED");

    await act(async () => definirVisibilidade("hidden"));
    await avancar(TEMPO_PARA_PAUSAR_OCULTA_MS);
    expect(mock.remove).toHaveBeenCalledTimes(1);
    expect(mock.channel).toHaveBeenCalledTimes(1);

    await act(async () => definirVisibilidade("visible"));
    await act(async () => {});
    expect(mock.channel, "não reassinou ao voltar").toHaveBeenCalledTimes(2);

    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["conversas"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["contagem"] });

    mock.callbacks[1]!("SUBSCRIBED");
    expect(entregas).toContainEqual({ tipo: "reassinado" });
    hook.unmount();
  });

  it("canal de alerta opta por não pausar e continua assinado com a aba oculta", async () => {
    const { hook } = montar({ pausarOculta: false });
    await act(async () => {});

    await act(async () => definirVisibilidade("hidden"));
    await avancar(TEMPO_PARA_PAUSAR_OCULTA_MS * 2);

    expect(mock.remove).not.toHaveBeenCalled();
    expect(mock.channel).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it("os dois canais de alerta reais não caem na aba oculta", async () => {
    const hook = renderHook(() => {
      useInboundCallAlerts();
      useInboundMessageAlerts();
    });
    await act(async () => {});
    expect(mock.channel).toHaveBeenCalledTimes(2);

    await act(async () => definirVisibilidade("hidden"));
    await avancar(TEMPO_PARA_PAUSAR_OCULTA_MS * 2);

    expect(mock.remove, "um canal de alerta caiu com a aba oculta").not.toHaveBeenCalled();
    expect(mock.channel).toHaveBeenCalledTimes(2);
    hook.unmount();
  });

  /**
   * Quem fica de pé com a aba oculta é lista FECHADA. Um canal a mais volta a
   * segurar assinatura de tela na aba esquecida; um a menos cala um aviso que existe justamente
   * para tocar com a aba escondida (o `voice-calls` já saiu assim uma vez).
   */
  it("só os três canais de aviso ficam de pé com a aba oculta", () => {
    const contagem: Record<string, number> = {};
    for (const raiz of ["app", "components", "hooks", "lib"]) {
      for (const arquivo of readdirSync(raiz, { recursive: true }) as string[]) {
        if (!/\.tsx?$/.test(arquivo) || /\.test\.tsx?$/.test(arquivo)) continue;
        const caminho = join(raiz, arquivo);
        const vezes = readFileSync(caminho, "utf8").match(/pausarOculta:\s*false/g)?.length ?? 0;
        if (vezes > 0) contagem[caminho] = vezes;
      }
    }
    expect(contagem).toEqual({
      [join("hooks", "notifications", "useInboundMessageAlerts.ts")]: 1,
      [join("hooks", "calls", "useInboundCallAlerts.ts")]: 1,
      [join("hooks", "voice", "useVoiceCallSession.ts")]: 1,
    });
  });
});

/**
 * Troca de organização: entre o cookie novo e a descarga do documento, o canal
 * da organização anterior ainda recebe. Entregue, o consumidor buscava o
 * detalhe com o cookie novo e levava 404 — e o aviso de mensagem saía sem nome,
 * para conversa de outra organização (TL06 do turno de laudos, run 51119676184).
 */
describe("canal cala durante a troca de organização", () => {
  afterEach(() => __zerarTrocasParaTeste());

  const entregarPeloCanal = (payload: unknown) => {
    const canal = mock.channel.mock.results[0]!.value as { on: { mock: { calls: unknown[][] } } };
    (canal.on.mock.calls[0]![2] as (p: unknown) => void)(payload);
  };

  it("evento que chega com a troca em curso não chega ao consumidor", async () => {
    const { hook, entregas } = montar();
    await act(async () => {});

    entregarPeloCanal({ new: { id: "antes" } });
    abrirTroca();
    entregarPeloCanal({ new: { id: "durante" } });

    expect(entregas).toEqual([{ new: { id: "antes" } }]);
    hook.unmount();
  });

  it("troca cancelada relê o que calou: invalida as chaves e avisa reassinado", async () => {
    const { hook, entregas, invalidar } = montar();
    await act(async () => {});

    const fechar = abrirTroca();
    entregarPeloCanal({ new: { id: "perdido" } });
    fechar();

    expect(entregas).toEqual([{ tipo: "reassinado" }]);
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["conversas"] });
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ["contagem"] });
    hook.unmount();
  });

  it("canal desmontado não ouve o cancelamento", async () => {
    const { hook, entregas, invalidar } = montar();
    await act(async () => {});
    hook.unmount();

    abrirTroca()();

    expect(entregas).toEqual([]);
    expect(invalidar).not.toHaveBeenCalled();
  });

  it("troca cancelada volta a entregar", async () => {
    const { hook, entregas } = montar();
    await act(async () => {});

    abrirTroca()();
    entregarPeloCanal({ new: { id: "depois" } });

    expect(entregas).toEqual([{ tipo: "reassinado" }, { new: { id: "depois" } }]);
    hook.unmount();
  });
  // Sonda da segunda revisão do #6889: a action do link em voo, a pessoa abre o
  // seletor, o link é recusado. Com liga/desliga, a recusa reabria os canais
  // com o seletor ainda trocando.
  it("duas trocas em voo: fechar a primeira não reabre os canais", async () => {
    const { hook, entregas } = montar();
    await act(async () => {});

    const fecharLink = abrirTroca();
    const fecharSeletor = abrirTroca();
    fecharLink();
    fecharLink(); // fechar de novo não desconta a troca do seletor

    expect(trocaDeOrganizacaoEmCurso(), "reabriu com o seletor ainda trocando").toBe(true);
    entregarPeloCanal({ new: { id: "do-seletor" } });
    expect(entregas, "entregou ou releu no meio da troca do seletor").toEqual([]);

    fecharSeletor();
    expect(trocaDeOrganizacaoEmCurso()).toBe(false);
    expect(entregas).toEqual([{ tipo: "reassinado" }]);
    hook.unmount();
  });

  it("canais sem chaves no mesmo QueryClient releem tudo UMA vez por cancelamento", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidar = vi.spyOn(qc, "invalidateQueries");
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const entregas: unknown[] = [];
    const useCanal = (name: string) =>
      useRealtimeChannel({ name, broadcast: { event: "x" }, onChange: (p) => entregas.push(p) });
    const hook = renderHook(() => { useCanal("a"); useCanal("b"); useCanal("c"); }, { wrapper });
    await act(async () => {});

    abrirTroca()();

    expect(invalidar).toHaveBeenCalledTimes(1);
    expect(invalidar).toHaveBeenCalledWith();
    expect(entregas).toEqual([{ tipo: "reassinado" }, { tipo: "reassinado" }, { tipo: "reassinado" }]);
    hook.unmount();
  });
});
