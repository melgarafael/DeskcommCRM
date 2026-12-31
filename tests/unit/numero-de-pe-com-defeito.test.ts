import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O NÚMERO DE PÉ, MAS NÃO INTEIRO — que a tela dizia "Conectado".
 *
 * ─── O defeito (27/10/2026) ─────────────────────────────────────────────────
 *
 * A sonda de saúde do canal intermediado (`GET /v1/accounts/{id}/health`)
 * traz dois campos que `checkHealth` ignorava:
 *
 *   - `platformConnection.inboundWebhookSubscribed: false` — a Meta diz que o
 *     webhook de mensagens do número não chega ao provedor: ele ENVIA e não
 *     RECEBE. As mensagens dos clientes somem sem sintoma nenhum no envio;
 *   - `messagingRestriction` — a plataforma recusou envio do número com 131042
 *     (pagamento), 131031 (conta bloqueada) ou 368 (política).
 *
 * Com os dois ignorados, o número figurava `WORKING`, sem aviso e sem motivo.
 *
 * ─── O que este arquivo prende ──────────────────────────────────────────────
 *
 * - a leitura dos dois campos, na forma MEDIDA numa instalação real
 *   (27/10/2026: `inboundWebhookSubscribed` booleano dentro de
 *   `platformConnection`; `messagingRestriction` na RAIZ, `null` sem restrição);
 * - que o status continua `WORKING` — barrar o envio seria pior (a restrição só
 *   se desfaz quando uma mensagem volta a ser entregue);
 * - o aviso na Central (crítico, no idioma da organização, uma vez por episódio,
 *   fechado quando a sonda volta limpa) e o motivo em `status_reason`, que a
 *   tela de Conexões mostra.
 */

const ORG = "00000000-0000-4000-8000-000000000297";

const zernioCreds = vi.fn(async () => ({
  accountId: "conta-1",
  apiKey: "chave",
  baseUrl: "https://z.example",
  source: "session" as const,
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) as never }));
vi.mock("@/lib/channels/zernio/credentials", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveZernioCreds: (...a: unknown[]) => zernioCreds(...(a as [])),
}));

import {
  DETALHE_NAO_RECEBE,
  PREFIXO_ENVIO_RESTRITO,
  avisoDaConexao,
  defeitoDoNumero,
  motivoParaGravar,
  sincronizarSaudeDaConexao,
} from "@/lib/channels/health";

function respondeCom(body: unknown) {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: "",
    json: async () => body,
  })) as unknown as typeof fetch;
}

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

async function saude() {
  const { zernioAdapter } = await import("@/lib/channels/adapters/zernio");
  return zernioAdapter.checkHealth!({ organizationId: ORG, sessionRef: "conta-1" });
}

/** A forma MEDIDA numa instalação real em 27/10/2026, com os valores de um número inteiro. */
const MEDIDA = {
  status: "healthy",
  messagingRestriction: null,
  issues: [],
  platformConnection: {
    status: "connected",
    phoneStatus: "CONNECTED",
    metaError: null,
    inboundWebhookSubscribed: true,
    checkedAt: "2026-10-27T03:12:00.000Z",
  },
};

describe("a sonda lê os dois campos", () => {
  it("controle: o número inteiro, na forma medida, segue de pé e sem defeito", async () => {
    globalThis.fetch = respondeCom(MEDIDA);
    expect(await saude()).toEqual({ reachable: true, status: "WORKING", detail: null });
  });

  it("⭐ envia mas NÃO recebe: continua WORKING, com o defeito no detalhe", async () => {
    globalThis.fetch = respondeCom({
      ...MEDIDA,
      status: "warning",
      issues: ["inbound webhook not subscribed"],
      platformConnection: { ...MEDIDA.platformConnection, inboundWebhookSubscribed: false },
    });
    expect(await saude()).toEqual({ reachable: true, status: "WORKING", detail: DETALHE_NAO_RECEBE });
  });

  it("`null` é 'a Meta não informou' — não é evidência, não vira defeito", async () => {
    globalThis.fetch = respondeCom({
      ...MEDIDA,
      platformConnection: { ...MEDIDA.platformConnection, inboundWebhookSubscribed: null },
    });
    const r = await saude();
    expect(r.detail).toBeNull();
    expect(r.defeitosSemMedida, "`null` não pode contar como recebimento medido").toEqual(["nao_recebe"]);
  });

  it("chave de restrição ausente não é restrição limpa; `null` é", async () => {
    const { messagingRestriction: _fora, ...semAChave } = MEDIDA;
    globalThis.fetch = respondeCom(semAChave);
    expect((await saude()).defeitosSemMedida).toEqual(["envio_restrito"]);
  });

  it("corpo ilegível não mede nada", async () => {
    globalThis.fetch = vi.fn(async () => new Response("<html>", { status: 200 })) as never;
    expect((await saude()).defeitosSemMedida).toEqual(["nao_recebe", "envio_restrito"]);
  });

  it.each([131042, 131031, 368])(
    "⭐ envio restrito pela plataforma (%s): continua WORKING, com o código no detalhe",
    async (code) => {
      globalThis.fetch = respondeCom({
        ...MEDIDA,
        messagingRestriction: { code, subcode: null, message: "texto livre da plataforma", firstSeenAt: "x", lastSeenAt: "y" },
      });
      const r = await saude();
      expect(r).toEqual({ reachable: true, status: "WORKING", detail: `${PREFIXO_ENVIO_RESTRITO}${code}` });
      expect(r.detail, "a mensagem crua da plataforma não entra no detalhe").not.toContain("texto livre");
    },
  );

  it("os dois de uma vez: não receber vem antes — é o que ninguém vê pelo envio", async () => {
    globalThis.fetch = respondeCom({
      ...MEDIDA,
      messagingRestriction: { code: 131042 },
      platformConnection: { ...MEDIDA.platformConnection, inboundWebhookSubscribed: false },
    });
    expect((await saude()).detail).toBe(DETALHE_NAO_RECEBE);
  });

  it("restrição sem `platformConnection` também é lida", async () => {
    globalThis.fetch = respondeCom({ status: "warning", messagingRestriction: { code: 368 } });
    expect(await saude()).toEqual({ reachable: true, status: "WORKING", detail: `${PREFIXO_ENVIO_RESTRITO}368` });
  });

  it("o elo caído continua FAILED — o defeito não mascara a queda", async () => {
    globalThis.fetch = respondeCom({
      status: "error",
      messagingRestriction: { code: 131042 },
      platformConnection: { status: "disconnected", metaError: { code: 100, subcode: 33 }, inboundWebhookSubscribed: false },
    });
    expect(await saude()).toMatchObject({ status: "FAILED", detail: "meta_100_33" });
  });
});

const NAO_RECEBE = { reachable: true, status: "WORKING", detail: DETALHE_NAO_RECEBE };
const RESTRITO = { reachable: true, status: "WORKING", detail: `${PREFIXO_ENVIO_RESTRITO}131042` };
const INTEIRO = { reachable: true, status: "WORKING", detail: null };
/** De pé, sem defeito à vista, e a sonda não informou o recebimento. */
const SEM_MEDIDA = { ...INTEIRO, defeitosSemMedida: ["nao_recebe" as const] };

describe("o vocabulário do defeito", () => {
  it("o vocabulário do defeito é fechado: código fora do formato vira `desconhecido`", () => {
    expect(defeitoDoNumero(`${PREFIXO_ENVIO_RESTRITO}131042`)).toEqual({ tipo: "envio_restrito", codigo: "131042" });
    expect(defeitoDoNumero(`${PREFIXO_ENVIO_RESTRITO}<script>`)).toEqual({ tipo: "envio_restrito", codigo: "desconhecido" });
    expect(defeitoDoNumero("connection_repair_required")).toBeNull();
    expect(defeitoDoNumero(null)).toBeNull();
  });
});

describe("o aviso na Central", () => {
  it("⭐ não recebe: crítico, de número, com QUAL conexão no título", () => {
    const a = avisoDaConexao(NAO_RECEBE, "Loja Centro");
    expect(a).toMatchObject({ kind: "channel_number_alert", severity: "critical", episodio: "NAO_RECEBE" });
    expect(a?.title).toBe('O número "Loja Centro" não recebe mensagens');
    expect(a?.body).toContain("Reconecte o número em Conexões");
  });

  it("⭐ no idioma da organização — espanhol", () => {
    const a = avisoDaConexao(NAO_RECEBE, "Loja Centro", "es");
    expect(a?.title).toBe('El número "Loja Centro" no recibe mensajes');
    expect(a?.body).toContain("Vuelve a conectar el número en Conexiones");
    const r = avisoDaConexao(RESTRITO, "Loja Centro", "es");
    expect(r?.title).toBe('Meta restringió el envío del número "Loja Centro"');
    expect(r?.body).toContain("Revisa el método de pago");
  });

  it("envio restrito: o porquê pelo código, e que o aviso fecha sozinho", () => {
    const a = avisoDaConexao(RESTRITO, "Vendas");
    expect(a).toMatchObject({ kind: "channel_number_alert", severity: "critical", episodio: "ENVIO_RESTRITO_131042" });
    expect(a?.title).toBe('A Meta restringiu o envio do número "Vendas"');
    expect(a?.body).toContain("pagamento");
    expect(a?.body).toContain("fecha sozinho");
    expect(avisoDaConexao({ ...RESTRITO, detail: `${PREFIXO_ENVIO_RESTRITO}368` }, "Vendas")?.body).toContain("política");
    expect(avisoDaConexao({ ...RESTRITO, detail: `${PREFIXO_ENVIO_RESTRITO}999` }, "Vendas")?.body).toContain("código 999");
  });

  it("controle: o número inteiro não avisa nada", () => {
    expect(avisoDaConexao(INTEIRO, "Vendas")).toBeNull();
  });
});

interface Op {
  tabela: string;
  op: string;
  payload?: unknown;
}
const ops: Op[] = [];
let escalado: string | null = null;

function chain(tabela: string, op: string, payload?: unknown): Record<string, unknown> {
  ops.push({ tabela, op, payload });
  const proxy: Record<string, unknown> = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "maybeSingle") return async () => ({ data: { escalated_status: escalado }, error: null });
        if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
        return () => proxy;
      },
    },
  ) as Record<string, unknown>;
  return proxy;
}

const admin = {
  from: (t: string) => ({
    select: () => chain(t, "select"),
    insert: (p: unknown) => chain(t, "insert", p),
    update: (p: unknown) => chain(t, "update", p),
    upsert: (p: unknown) => chain(t, "upsert", p),
  }),
} as never;

const sessao = { id: "sess-1", organization_id: ORG, status: "WORKING" };

describe("uma vez por episódio, e fecha quando a sonda volta limpa", () => {
  beforeEach(() => {
    ops.length = 0;
    escalado = null;
  });

  it("⭐ abre o aviso, marcado com a sessão, e grava o episódio", async () => {
    expect(await sincronizarSaudeDaConexao(admin, sessao, NAO_RECEBE, "Vendas", "varredura", "es")).toBe("avisado");
    const ins = ops.find((o) => o.tabela === "agent_inbox_items" && o.op === "insert");
    expect(ins?.payload).toMatchObject({
      kind: "channel_number_alert",
      severity: "critical",
      ref_kind: "channel_session",
      ref_id: "sess-1",
      title: 'El número "Vendas" no recibe mensajes',
    });
    expect(ops.find((o) => o.tabela === "channel_session_health" && o.op === "upsert")?.payload).toMatchObject({
      escalated_status: "NAO_RECEBE",
    });
  });

  it("a rodada seguinte, com o mesmo defeito, não repete", async () => {
    escalado = "NAO_RECEBE";
    expect(await sincronizarSaudeDaConexao(admin, sessao, NAO_RECEBE, "Vendas")).toBe("ja_avisado");
    expect(ops.some((o) => o.op === "insert")).toBe(false);
  });

  it("⭐ a sonda volta limpa: o aviso é resolvido", async () => {
    escalado = "ENVIO_RESTRITO_131042";
    expect(await sincronizarSaudeDaConexao(admin, sessao, INTEIRO, "Vendas")).toBe("resolvido");
    expect(ops.find((o) => o.tabela === "agent_inbox_items" && o.op === "update")?.payload).toMatchObject({ status: "resolved" });
  });

  it("⭐ a sonda não informou o recebimento: o crítico de quem não recebe continua aberto", async () => {
    escalado = "NAO_RECEBE";
    const aberta = { ...sessao, status_reason: DETALHE_NAO_RECEBE };
    expect(await sincronizarSaudeDaConexao(admin, aberta, SEM_MEDIDA, "Vendas")).toBe("sem_mudanca");
    expect(ops.some((o) => o.op === "update" || o.op === "upsert"), "fechou sem medir").toBe(false);
  });

  it("um soluço da sonda no meio não muda isso: o motivo gravado é quem diz o que segue aberto", async () => {
    escalado = "UNREACHABLE";
    const aberta = { ...sessao, status_reason: DETALHE_NAO_RECEBE };
    expect(await sincronizarSaudeDaConexao(admin, aberta, SEM_MEDIDA, "Vendas")).toBe("sem_mudanca");
  });

  it("não informar o recebimento não prende a restrição, que foi medida limpa", async () => {
    escalado = "ENVIO_RESTRITO_131042";
    const aberta = { ...sessao, status_reason: `${PREFIXO_ENVIO_RESTRITO}131042` };
    expect(await sincronizarSaudeDaConexao(admin, aberta, SEM_MEDIDA, "Vendas")).toBe("resolvido");
  });
});

describe("o motivo que a tela de Conexões mostra (`status_reason`)", () => {
  it("⭐ grava o defeito do número de pé", () => {
    expect(motivoParaGravar(NAO_RECEBE, null)).toBe(DETALHE_NAO_RECEBE);
    expect(motivoParaGravar(RESTRITO, DETALHE_NAO_RECEBE)).toBe(`${PREFIXO_ENVIO_RESTRITO}131042`);
  });

  it("não regrava o mesmo motivo a cada rodada", () => {
    expect(motivoParaGravar(NAO_RECEBE, DETALHE_NAO_RECEBE)).toBeUndefined();
  });

  it("⭐ limpa o defeito que ela mesma gravou quando a sonda volta limpa", () => {
    expect(motivoParaGravar(INTEIRO, DETALHE_NAO_RECEBE)).toBeNull();
  });

  it("⭐ sem medida, o motivo fica: o cartão não volta a «Conectado» por falta de informação", () => {
    expect(motivoParaGravar(SEM_MEDIDA, DETALHE_NAO_RECEBE)).toBeUndefined();
    // O que foi medido limpo fecha mesmo com o outro lado sem medida.
    expect(motivoParaGravar(SEM_MEDIDA, `${PREFIXO_ENVIO_RESTRITO}131042`)).toBeNull();
  });

  it("não toca no motivo de outro dono, nem quando não deu para perguntar ou o número caiu", () => {
    expect(motivoParaGravar(INTEIRO, "connection_repair_required")).toBeUndefined();
    expect(motivoParaGravar(INTEIRO, null)).toBeUndefined();
    expect(motivoParaGravar({ reachable: false, status: null, detail: "ECONNRESET" }, DETALHE_NAO_RECEBE)).toBeUndefined();
    expect(motivoParaGravar({ reachable: true, status: "FAILED", detail: null }, DETALHE_NAO_RECEBE)).toBeUndefined();
  });

  // A fiação no vigia (ler o motivo, gravá-lo, passar o idioma) é provada pela
  // ROTA em `vigia-grava-o-defeito-do-numero.test.ts`: um caso por expressão
  // regular aqui passou verde com a escrita desligada pelo sabotador.
});

/**
 * ─── O 463 e o 475 do WAHA (#5891) ──────────────────────────────────────────
 *
 * O mesmo molde, aplicado ao número pareado pelo WAHA: a restrição a contatos
 * NOVOS chega com a sessão `WORKING`, e a tela não pode tratá-la como queda.
 * O que estes casos prendem, um por frase que o operador lê:
 *
 *   - o aviso diz CONTATOS NOVOS (não "o número caiu");
 *   - diz que a sessão segue conectada e manda NÃO reconectar — reiniciar não
 *     desfaz a restrição, e foi o que a equipe fez por falta de aviso;
 *   - o título não culpa a Meta (aqui quem restringe é o WhatsApp pareado);
 *   - o aviso aberto pelo envio não é fechado por um `session.status` que não
 *     mediu a restrição — reconectar manda um `WORKING` sem os campos, e antes
 *     disso o aviso fechava e a varredura o reabria: piscando na Central.
 */
const TIMELOCK = { reachable: true, status: "WORKING", detail: `${PREFIXO_ENVIO_RESTRITO}463` };
const CAPPING = { reachable: true, status: "WORKING", detail: `${PREFIXO_ENVIO_RESTRITO}475` };
/** O `WORKING` que chega no webhook: não traz nenhum dos dois campos. */
const SEM_MEDIDA_DE_RESTRICAO = { ...INTEIRO, defeitosSemMedida: ["envio_restrito" as const] };

describe("a restrição a contatos novos do WhatsApp (#5891)", () => {
  beforeEach(() => {
    ops.length = 0;
    escalado = null;
  });

  it("⭐ 463: contatos novos bloqueados, sessão conectada, e NADA de reconectar", () => {
    const a = avisoDaConexao(TIMELOCK, "Vendas");
    expect(a).toMatchObject({
      kind: "channel_number_alert",
      severity: "critical",
      episodio: "ENVIO_RESTRITO_463",
    });
    expect(a?.title).toBe('O WhatsApp restringiu o envio do número "Vendas" para contatos novos');
    expect(a?.body).toContain("contatos novos");
    expect(a?.body).toContain("segue conectada");
    expect(a?.body).toContain("Reachout Timelock");
    expect(a?.body).toContain("Não reconecte");
    // Queda de sessão é outra história: a restrição não pode ser lida como ela.
    expect(a?.body).not.toMatch(/desconectad/i);
    // E a cura não pode depender de "uma mensagem voltar a ser entregue": o
    // bloqueio some por tempo, sem passar por esta conversa.
    expect(a?.body).toContain("quando o WhatsApp liberar o número");
    expect(a?.body).not.toContain("quando uma mensagem voltar a ser entregue");
  });

  it("⭐ 475: cota de contatos novos esgotada, sessão conectada", () => {
    const a = avisoDaConexao(CAPPING, "Vendas");
    expect(a).toMatchObject({ episodio: "ENVIO_RESTRITO_475" });
    expect(a?.body).toContain("cota de contatos novos");
    expect(a?.body).toContain("Message Capping");
    expect(a?.body).toContain("segue conectada");
    expect(a?.body).toContain("Não reconecte");
    expect(a?.body).not.toMatch(/desconectad/i);
  });

  it("⭐ o título não culpa a Meta: quem restringiu foi o WhatsApp do número", () => {
    expect(avisoDaConexao(TIMELOCK, "Vendas")?.title).not.toContain("Meta");
    expect(avisoDaConexao(CAPPING, "Vendas")?.title).not.toContain("Meta");
    // O canal oficial continua com a frase dele (o molde não foi trocado).
    expect(avisoDaConexao(RESTRITO, "Vendas")?.title).toBe('A Meta restringiu o envio do número "Vendas"');
  });

  it("no idioma da organização — espanhol", () => {
    const a = avisoDaConexao(TIMELOCK, "Vendas", "es");
    expect(a?.title).toBe('WhatsApp restringió el envío del número "Vendas" a contactos nuevos');
    expect(a?.body).toContain("La sesión sigue conectada");
    expect(a?.body).toContain("No vuelvas a conectar");
    expect(avisoDaConexao(CAPPING, "Vendas", "es")?.body).toContain("cuota de contactos nuevos");
  });

  it("o motivo gravado é o MESMO vocabulário do canal oficial", () => {
    expect(motivoParaGravar(TIMELOCK, null)).toBe(`${PREFIXO_ENVIO_RESTRITO}463`);
    expect(motivoParaGravar(CAPPING, null)).toBe(`${PREFIXO_ENVIO_RESTRITO}475`);
    // A Conexões lê o cartão por este caminho: o código é que escolhe a frase.
    expect(defeitoDoNumero(`${PREFIXO_ENVIO_RESTRITO}463`)).toEqual({ tipo: "envio_restrito", codigo: "463" });
    expect(defeitoDoNumero(`${PREFIXO_ENVIO_RESTRITO}475`)).toEqual({ tipo: "envio_restrito", codigo: "475" });
  });

  it("⭐ reconectar a sessão NÃO fecha o aviso enquanto o sinal valer", async () => {
    // `session.status` do webhook: `WORKING`, sem medir a restrição. Se este
    // caminho fechasse o aviso, a varredura o reabriria cinco minutos depois.
    escalado = "ENVIO_RESTRITO_463";
    const aberta = { ...sessao, status_reason: `${PREFIXO_ENVIO_RESTRITO}463` };
    expect(await sincronizarSaudeDaConexao(admin, aberta, SEM_MEDIDA_DE_RESTRICAO, "Vendas")).toBe(
      "sem_mudanca",
    );
    expect(ops.some((o) => o.op === "update" || o.op === "upsert"), "fechou sem medir").toBe(false);
  });

  it("⭐ e fecha sozinho quando a sonda mede o número liberado", async () => {
    escalado = "ENVIO_RESTRITO_463";
    const aberta = { ...sessao, status_reason: `${PREFIXO_ENVIO_RESTRITO}463` };
    expect(await sincronizarSaudeDaConexao(admin, aberta, INTEIRO, "Vendas")).toBe("resolvido");
    expect(motivoParaGravar(INTEIRO, `${PREFIXO_ENVIO_RESTRITO}463`)).toBeNull();
  });
});
