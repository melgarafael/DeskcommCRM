/**
 * `encerrarPushDesteAparelho` — desligar os alertas e sair encerram o push do
 * aparelho: o servidor esquece a inscrição (DELETE, que precisa da sessão) e o
 * navegador cancela a dele. Nunca lança: a saída não pode depender da rede.
 *
 * Roda com: npx vitest run lib/notifications/push_client.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MOTIVOS_DO_APARELHO,
  MOTIVOS_QUE_DESLIGAM,
  encerrarPushDesteAparelho,
  pushNaoEntrega,
  syncPushSubscription,
  type MotivoDoIgnorado,
} from "./push_client";
import { NOTIFY_UI_CATEGORIES } from "./prefs";

/** Todos os motivos de `ignorado`: a tabela abaixo não pode deixar nenhum de fora. */
const TODOS_OS_MOTIVOS: MotivoDoIgnorado[] = [
  "fora_do_navegador",
  "preferencia_do_usuario",
  "em_acompanhamento",
  ...MOTIVOS_DO_APARELHO,
];

const ordem: string[] = [];
const fetchFalso = vi.fn(async (..._args: unknown[]) => {
  ordem.push("delete");
  return new Response(null, { status: 200 });
});
const unsubscribe = vi.fn(async () => {
  ordem.push("unsubscribe");
  return true;
});
const register = vi.fn();

function comServiceWorker(sub: { endpoint: string; unsubscribe: typeof unsubscribe } | null) {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      register,
      getRegistration: vi.fn(async () => ({ pushManager: { getSubscription: async () => sub } })),
    },
  });
}

beforeEach(() => {
  ordem.length = 0;
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchFalso);
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("encerrarPushDesteAparelho", () => {
  it("manda o DELETE com o endpoint ANTES de cancelar a inscrição no navegador", async () => {
    comServiceWorker({ endpoint: "https://push/1", unsubscribe });
    await encerrarPushDesteAparelho();
    expect(ordem).toEqual(["delete", "unsubscribe"]);
    const [url, init] = fetchFalso.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/notifications/push");
    expect(init.method).toBe("DELETE");
    expect(init.body).toBe(JSON.stringify({ endpoint: "https://push/1" }));
  });

  it("DELETE falhando não impede o cancelamento, e a promessa resolve", async () => {
    fetchFalso.mockRejectedValueOnce(new Error("rede fora"));
    comServiceWorker({ endpoint: "https://push/1", unsubscribe });
    await expect(encerrarPushDesteAparelho()).resolves.toBeUndefined();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("cancelamento falhando também não lança", async () => {
    unsubscribe.mockRejectedValueOnce(new Error("x"));
    comServiceWorker({ endpoint: "https://push/1", unsubscribe });
    await expect(encerrarPushDesteAparelho()).resolves.toBeUndefined();
  });

  it("sem inscrição: nenhum pedido ao servidor", async () => {
    comServiceWorker(null);
    await encerrarPushDesteAparelho();
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("sem service worker no navegador: nenhum pedido e nenhum lançamento", async () => {
    await expect(encerrarPushDesteAparelho()).resolves.toBeUndefined();
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("não registra service worker para sair", async () => {
    comServiceWorker({ endpoint: "https://push/1", unsubscribe });
    await encerrarPushDesteAparelho();
    expect(register).not.toHaveBeenCalled();
  });
});

describe("syncPushSubscription", () => {
  const subscribe = vi.fn(async () => ({
    toJSON: () => ({ endpoint: "https://push/1", keys: { p256dh: "p", auth: "a" } }),
  }));

  beforeEach(() => {
    vi.stubGlobal("Notification", { permission: "granted" });
    fetchFalso.mockImplementation(async () =>
      new Response(JSON.stringify({ data: { enabled: true, public_key: "AAAA" } }), { status: 200 }),
    );
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register: vi.fn(async () => ({ pushManager: { getSubscription: async () => null, subscribe } })) },
    });
  });

  afterEach(() => {
    window.localStorage.clear();
    fetchFalso.mockReset();
  });

  // `alerts.enabled` é espelho: a permissão concedida para outra linha da tela o
  // regrava como "1" sem tocar no interruptor de mensagem. A fonte é a preferência.
  it("todos os pushes desligados: não inscreve nem manda PUT, mesmo com o espelho em 1", async () => {
    window.localStorage.setItem("notify.prefs.v1", JSON.stringify(Object.fromEntries(NOTIFY_UI_CATEGORIES.map((c) => [c, { in_app: true, push: false }]))));
    window.localStorage.setItem("alerts.enabled", "1");
    await syncPushSubscription();
    expect(subscribe).not.toHaveBeenCalled();
    expect(fetchFalso.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PUT")).toBe(false);
  });

  it("push de mensagem ligado: inscreve e manda PUT (controle positivo)", async () => {
    await syncPushSubscription();
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(fetchFalso.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PUT")).toBe(true);
  });

  // #7206: no acompanhamento a empresa ativa é a do cliente. Regravar a inscrição
  // ali a prendia na empresa dele quando o acompanhamento terminava.
  it("em acompanhamento: não inscreve, não manda PUT e não desliga o interruptor", async () => {
    fetchFalso.mockImplementation(async () =>
      new Response(
        JSON.stringify({ data: { enabled: true, public_key: "AAAA", em_acompanhamento: true } }),
        { status: 200 },
      ),
    );
    const resultado = await syncPushSubscription();
    expect(subscribe).not.toHaveBeenCalled();
    expect(fetchFalso.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PUT")).toBe(false);
    expect(resultado).toEqual({ situacao: "ignorado", motivo: "em_acompanhamento" });
    expect(pushNaoEntrega(resultado)).toBe(false);
  });

  it("só o de mensagem desligado: o aparelho segue inscrito e o PUT leva o tipo calado", async () => {
    window.localStorage.setItem("notify.prefs.v1", JSON.stringify({ message: { in_app: true, push: false } }));
    await syncPushSubscription();
    expect(subscribe).toHaveBeenCalledTimes(1);
    const put = fetchFalso.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "PUT");
    expect(JSON.parse(String((put![1] as RequestInit).body)).tipos_calados).toEqual(["message"]);
  });

  /**
   * ISSUE #3116 — a recusa 422 da rota não pode ser engolida.
   *
   * O PUT responde `{ error: { code, message } }` com 422 (o serviço de push
   * fora da lista de `servicos-de-push.ts`). No código ANTIGO a função não
   * olhava `res.ok` e devolvia `void`: a tela ligava o interruptor e nada
   * avisava. Este caso é o que fica VERMELHO se o tratamento de `!res.ok` sair
   * — a sabotagem do PR exercita exatamente isto.
   */
  it("PUT recusado (422): a função REPORTA a recusa com a frase do servidor", async () => {
    fetchFalso.mockImplementation(async (...args: unknown[]) => {
      const init = args[1] as RequestInit | undefined;
      return init?.method === "PUT"
        ? new Response(JSON.stringify({ error: { code: "validation_failed", message: "Campos inválidos." } }), {
            status: 422,
          })
        : new Response(JSON.stringify({ data: { enabled: true, public_key: "AAAA" } }), { status: 200 });
    });

    const resultado = await syncPushSubscription();

    expect(resultado.situacao).toBe("recusado");
    expect(resultado.motivo).toBe("Campos inválidos.");
  });

  /**
   * O SERVIÇO DE PUSH FORA DA LISTA TEM RECUSA PRÓPRIA (#3116): a tela precisa
   * do `codigo` para oferecer o caminho de ação (refazer a inscrição) e da
   * frase que diz o que fazer — "Campos inválidos." não dizia nada disso.
   */
  it("PUT 422 de serviço fora da lista: `recusado` com o código e a frase da rota", async () => {
    const frase =
      "O serviço de push deste navegador não está entre os que esta instalação entrega — atualize o navegador e refaça a inscrição.";
    fetchFalso.mockImplementation(async (...args: unknown[]) => {
      const init = args[1] as RequestInit | undefined;
      return init?.method === "PUT"
        ? new Response(
            JSON.stringify({ error: { code: "push_service_unsupported", message: frase } }),
            { status: 422 },
          )
        : new Response(JSON.stringify({ data: { enabled: true, public_key: "AAAA" } }), { status: 200 });
    });

    const resultado = await syncPushSubscription();

    expect(resultado).toEqual({
      situacao: "recusado",
      motivo: frase,
      status: 422,
      codigo: "push_service_unsupported",
    });
    expect(pushNaoEntrega(resultado)).toBe(true);
  });

  /**
   * O OUTRO LADO DO DEFEITO (#3116): 5xx, 429 e 408 são "não deu AGORA".
   *
   * A inscrição que a pessoa já tinha continua gravada no servidor; tratar o
   * 502 do proxy como recusa derrubava um interruptor que funcionava — e quem
   * pegasse a instalação instável ficava sem conseguir ligar os alertas.
   */
  it("PUT 500/502/503: `indisponivel` — a tela pede para tentar de novo e NÃO desliga", async () => {
    for (const status of [500, 502, 503]) {
      fetchFalso.mockImplementation(async (...args: unknown[]) => {
        const init = args[1] as RequestInit | undefined;
        return init?.method === "PUT"
          ? new Response(JSON.stringify({ error: { code: "internal_error", message: "upstream timeout" } }), {
              status,
            })
          : new Response(JSON.stringify({ data: { enabled: true, public_key: "AAAA" } }), { status: 200 });
      });

      const resultado = await syncPushSubscription();

      expect(resultado, String(status)).toEqual({ situacao: "indisponivel", motivo: "upstream timeout" });
      expect(pushNaoEntrega(resultado), String(status)).toBe(false);
    }
  });

  it("PUT 429 e 408 (vai com calma / demorou): também `indisponivel`, nunca recusa", async () => {
    for (const status of [429, 408]) {
      fetchFalso.mockImplementation(async (...args: unknown[]) => {
        const init = args[1] as RequestInit | undefined;
        return init?.method === "PUT"
          ? new Response(null, { status })
          : new Response(JSON.stringify({ data: { enabled: true, public_key: "AAAA" } }), { status: 200 });
      });

      const resultado = await syncPushSubscription();

      expect(resultado, String(status)).toEqual({ situacao: "indisponivel", motivo: "" });
      expect(pushNaoEntrega(resultado), String(status)).toBe(false);
    }
  });

  // Sem rede o PUT LANÇA: não é recusa do servidor, e a tela não pode dizer que foi.
  it("PUT sem rede (fetch lança): reporta sem_rede, não recusado, e NÃO desliga o interruptor", async () => {
    fetchFalso.mockImplementation(async (...args: unknown[]) => {
      const init = args[1] as RequestInit | undefined;
      if (init?.method === "PUT") throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ data: { enabled: true, public_key: "AAAA" } }), { status: 200 });
    });

    const resultado = await syncPushSubscription();

    expect(resultado.situacao).toBe("sem_rede");
    expect(resultado.motivo).toBe("");
    // Erro passageiro (metrô, wi-fi caindo): a inscrição anterior pode estar de
    // pé, e derrubar o interruptor aqui é o defeito espelhado da #3116.
    expect(pushNaoEntrega(resultado)).toBe(false);
  });

  // CONTROLE: o PUT aceito (200) segue igual ao que era — nada de recusa.
  it("PUT aceito (200): reporta ativo, sem recusa (controle)", async () => {
    const resultado = await syncPushSubscription();

    expect(resultado.situacao).toBe("ativo");
    expect(resultado.motivo).toBe("");
  });

  /**
   * O CAMINHO DE AÇÃO (#3116): `refazer` desfaz a inscrição que o servidor
   * recusou e cria outra — é o que resolve a inscrição ANTIGA de serviço
   * desconhecido, que, reaproveitada, seria recusada para sempre.
   */
  it("`refazer`: desfaz a inscrição antiga e inscreve de novo antes do PUT", async () => {
    const antiga = {
      options: { applicationServerKey: null },
      unsubscribe: vi.fn(async () => true),
      toJSON: () => ({ endpoint: "https://push/antiga", keys: { p256dh: "p", auth: "a" } }),
    };
    const nova = {
      options: { applicationServerKey: null },
      unsubscribe: vi.fn(async () => true),
      toJSON: () => ({ endpoint: "https://push/nova", keys: { p256dh: "p", auth: "a" } }),
    };
    const getSubscription = vi.fn(async () => antiga);
    const subscribe = vi.fn(async () => nova);
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register: vi.fn(async () => ({ pushManager: { getSubscription, subscribe } })) },
    });

    const resultado = await syncPushSubscription({ refazer: true });

    expect(antiga.unsubscribe).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    const put = fetchFalso.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "PUT");
    expect(JSON.parse(String((put![1] as RequestInit).body)).endpoint).toBe("https://push/nova");
    expect(resultado.situacao).toBe("ativo");
  });

  it("sem `refazer`, a inscrição existente é reaproveitada (controle)", async () => {
    const atual = {
      options: { applicationServerKey: null },
      unsubscribe: vi.fn(async () => true),
      toJSON: () => ({ endpoint: "https://push/atual", keys: { p256dh: "p", auth: "a" } }),
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        register: vi.fn(async () => ({ pushManager: { getSubscription: async () => atual, subscribe } })),
      },
    });

    await syncPushSubscription();

    expect(atual.unsubscribe).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });

  /**
   * ═══ ISSUE #3164 — O `ignorado` DIZ QUAL CAMINHO FOI ═══
   *
   * Estes caminhos devolviam TODOS o mesmo `ignorado`, sem motivo, e a tela só
   * tratava `recusado`/`sem_rede`: nesse caso o interruptor de Push ficava
   * ligado, nenhum aviso chegava e nada era dito. Cada caso abaixo NOMEIA um
   * caminho — sem eles, um motivo trocado (dizer "sem VAPID" a quem está sem
   * service worker) passaria despercebido, e a frase na tela daria a causa
   * errada.
   */
  describe("o `ignorado` diz QUAL caminho não inscreveu", () => {
    it("sem o par VAPID na instalação: motivo `sem_vapid`", async () => {
      fetchFalso.mockImplementation(async () =>
        new Response(JSON.stringify({ data: { enabled: false, public_key: "" } }), { status: 200 }),
      );

      const resultado = await syncPushSubscription();

      expect(resultado).toEqual({ situacao: "ignorado", motivo: "sem_vapid" });
      // NÃO desliga: o aviso com a aba aberta não depende de VAPID (#3157).
      expect(pushNaoEntrega(resultado)).toBe(false);
    });

    it("sem o service worker registrado: motivo `sem_service_worker`", async () => {
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        // O navegador aceitou o `register` mas não devolveu `pushManager`.
        value: { register: vi.fn(async () => ({})) },
      });

      const resultado = await syncPushSubscription();

      expect(resultado).toEqual({ situacao: "ignorado", motivo: "sem_service_worker" });
      expect(pushNaoEntrega(resultado)).toBe(false);
    });

    it("inscrição sem endpoint e sem as chaves: motivo `inscricao_incompleta`", async () => {
      subscribe.mockResolvedValueOnce({
        toJSON: () => ({ endpoint: "", keys: {} }),
      } as unknown as Awaited<ReturnType<typeof subscribe>>);

      const resultado = await syncPushSubscription();

      expect(resultado).toEqual({ situacao: "ignorado", motivo: "inscricao_incompleta" });
      expect(pushNaoEntrega(resultado)).toBe(true);
    });

    // O navegador LANÇA aqui (NotAllowedError, modo privado, Push desligado no
    // sistema). Antes esta rejeição escapava: `onToggle` a descartava e o
    // interruptor ficava ligado na tela — a mesma classe da #3116.
    it("o navegador recusa criar a inscrição: motivo `navegador_recusou`, sem rejeitar", async () => {
      subscribe.mockRejectedValueOnce(new Error("NotAllowedError"));

      const resultado = await syncPushSubscription();

      expect(resultado).toEqual({ situacao: "ignorado", motivo: "navegador_recusou" });
      expect(pushNaoEntrega(resultado)).toBe(true);
    });

    it("preferência da pessoa (todos os pushes desligados): motivo `preferencia_do_usuario`", async () => {
      window.localStorage.setItem("notify.prefs.v1", JSON.stringify(Object.fromEntries(NOTIFY_UI_CATEGORIES.map((c) => [c, { in_app: true, push: false }]))));

      const resultado = await syncPushSubscription();

      expect(resultado).toEqual({ situacao: "ignorado", motivo: "preferencia_do_usuario" });
      // ⚠️ E NÃO desliga o interruptor: aqui ele diz uma escolha da pessoa, não
      // uma promessa de entrega. Ver o controle em `_client.test.tsx`.
      expect(pushNaoEntrega(resultado)).toBe(false);
    });

    it("fora do navegador (SSR): motivo `fora_do_navegador`", async () => {
      const janelaReal = globalThis.window;
      // @ts-expect-error — apagar de propósito para `typeof window === "undefined"` ser verdade.
      delete globalThis.window;
      try {
        const resultado = await syncPushSubscription();

        expect(resultado).toEqual({ situacao: "ignorado", motivo: "fora_do_navegador" });
        expect(pushNaoEntrega(resultado)).toBe(false);
      } finally {
        globalThis.window = janelaReal;
      }
    });

    // Não dá para LER a configuração: o `fetch` do GET não chegou ao servidor ou
    // a resposta não era JSON. Dizer "esta instalação não tem o par VAPID" aqui
    // seria chutar a causa — é o mesmo caso do PUT sem rede, e a tela já diz esse.
    it("GET da configuração não responde: `sem_rede`, nunca `sem_vapid`", async () => {
      fetchFalso.mockRejectedValueOnce(new TypeError("Failed to fetch"));

      const resultado = await syncPushSubscription();

      expect(resultado).toEqual({ situacao: "sem_rede", motivo: "" });
      // Não desliga: a inscrição anterior não foi tocada por um erro de rede.
      expect(pushNaoEntrega(resultado)).toBe(false);
    });
  });

  /**
   * A TABELA, EM UM LUGAR SÓ (issue #3164): qual causa desliga o interruptor.
   *
   * É a decisão que a tela executa — deixá-la espalhada em `if`s é como o
   * defeito nasceu.
   */
  describe("pushNaoEntrega — a tabela causa × interruptor", () => {
    it("`ativo` não desliga; `recusado` desliga; erro PASSAGEIRO não desliga (#3116)", () => {
      expect(pushNaoEntrega({ situacao: "ativo", motivo: "" })).toBe(false);
      expect(pushNaoEntrega({ situacao: "recusado", motivo: "Campos inválidos.", status: 422, codigo: "validation_failed" })).toBe(true);
      // O outro lado do defeito: 5xx/429/408 e a rede fora não derrubam o
      // interruptor de quem já tinha inscrição — é o caso da #3116 espelhado.
      expect(pushNaoEntrega({ situacao: "indisponivel", motivo: "upstream timeout" })).toBe(false);
      expect(pushNaoEntrega({ situacao: "sem_rede", motivo: "" })).toBe(false);
    });

    it("CONTROLE: preferência da pessoa e `fora do navegador` NÃO desligam", () => {
      expect(pushNaoEntrega({ situacao: "ignorado", motivo: "preferencia_do_usuario" })).toBe(false);
      expect(pushNaoEntrega({ situacao: "ignorado", motivo: "fora_do_navegador" })).toBe(false);
    });

    // A tabela escrita à mão, e não derivada de `MOTIVOS_QUE_DESLIGAM`: um
    // motivo que entre na lista por engano tem de reprovar aqui (#3157).
    it("só o navegador que recusa ou devolve inscrição incompleta desliga; sem VAPID e sem service worker NÃO", () => {
      const esperado: Record<MotivoDoIgnorado, boolean> = {
        fora_do_navegador: false,
        preferencia_do_usuario: false,
        em_acompanhamento: false,
        sem_vapid: false,
        sem_service_worker: false,
        inscricao_incompleta: true,
        navegador_recusou: true,
      };
      expect(MOTIVOS_DO_APARELHO.length, "a lista de motivos encolheu para nada").toBe(4);
      expect([...MOTIVOS_QUE_DESLIGAM].sort()).toEqual(["inscricao_incompleta", "navegador_recusou"]);
      for (const motivo of TODOS_OS_MOTIVOS) {
        expect(pushNaoEntrega({ situacao: "ignorado", motivo }), motivo).toBe(esperado[motivo]);
      }
    });

    it("sem notícia nenhuma (undefined), não mexe no interruptor", () => {
      expect(pushNaoEntrega(undefined)).toBe(false);
      expect(pushNaoEntrega(null)).toBe(false);
    });
  });
});
