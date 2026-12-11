/**
 * A RESTRIÇÃO DO WHATSAPP A CONTATOS NOVOS — 463 (Reachout Timelock) e 475
 * (Message Capping) —, que o CRM não via (#5891).
 *
 * ─── O que este arquivo mede, e contra o que ───────────────────────────────
 *
 * Numa instalação real o número foi restringido no início de dezembro e nada
 * apareceu: nem na Conexões, nem na Central. A equipe seguiu abrindo conversas
 * novas e reconectando a sessão — o que piora o quadro, porque reiniciar não
 * desfaz a restrição.
 *
 * Cada caso aqui falha se a classificação voltar a ser genérica:
 *
 *   - a sonda (`checkHealth`) tem de LER `me.reachoutTimelock` /
 *     `me.messageCapping` e devolver `envio_restrito_463` / `_475` com o status
 *     ainda `WORKING` — restrição não é queda;
 *   - o envio recusado tem de carregar o código do CORPO (`server returned
 *     error 463`), e não morrer como `waha_500` genérico;
 *   - o desfecho da mensagem tem de ser `permanente` (sem reenvio) e nomeado;
 *   - erro comum de envio NÃO pode virar restrição — o falso positivo que faria
 *     a tela mentir na direção oposta;
 *   - "não mediu" (campo ausente/nulo) não pode ser lido como "medido limpo",
 *     senão o aviso da Central pisca a cada varredura.
 *
 * As formas de resposta são as da documentação do WAHA (payload de `me` e o
 * corpo do erro), com os dados de contato mascarados.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { getAdapter } from "@/lib/channels";
import { codigoDaRecusaNoCorpo } from "@/lib/waha/client";
import { restricaoDaRecusaDoEnvio } from "@/lib/channels/adapters/waha";
import { naturezaDaFalhaDeEnvio, FalhaDeEnvioDoCanal } from "@/lib/channels/falha-de-envio";
import { lerRestricaoDoNumero } from "@/lib/waha/restricao-do-numero";
import { PREFIXO_ENVIO_RESTRITO } from "@/lib/channels/defeito-do-numero";
import { anotarDefeitoDoEnvio } from "@/lib/channels/health";
import {
  limparMemoCheckExists,
} from "@/lib/waha/resolve-contact-whatsapp-id";

const ORG = "00000000-0000-4000-8000-000005891";
const WAHA_BASE = "http://localhost:3030";

/**
 * A sonda do adapter, sem tropeçar no contrato opcional.
 *
 * `checkHealth` é OPCIONAL em `ChannelAdapter` (`lib/channels/types.ts:714`):
 * nem todo canal sabe responder "você está de pé?". Chamar direto no valor de
 * `getAdapter` é TS2532/TS2722 no `pnpm typecheck`, que cobre `tests/**`
 * (o `verify-parte (10)` reprovou o PR por isso). Aqui o teste diz, em uma
 * linha, que o WAHA **tem** a sonda — e falha com mensagem legível se um dia
 * deixar de ter.
 */
async function sondaDaSessao() {
  const adapter = getAdapter("waha");
  const sonda = adapter.checkHealth;
  if (!sonda) throw new Error("o adapter do WAHA perdeu o checkHealth");
  return sonda.call(adapter, { organizationId: ORG, sessionRef: "vendas" });
}


/**
 * O CORPO da recusa, como o WAHA devolve (HTTP 500): o código do WhatsApp não
 * está no status, está aqui. O caminho de `sendText`, `sendContactVcard` e
 * `sendMedia` é o mesmo.
 */
function corpoDaRecusa(codigo: number) {
  return {
    statusCode: 500,
    error: "Internal Server Error",
    message: `2 UNKNOWN: server returned error ${codigo}`,
    exception: {
      message: `2 UNKNOWN: server returned error ${codigo}`,
      details: `server returned error ${codigo}`,
      name: "Error",
    },
  };
}

/** Sobe o WAHA com uma sessão cujo `me` é o informado. */
function stubSessao(me: unknown, status = "WORKING") {
  vi.stubEnv("WAHA_API_BASE_URL", WAHA_BASE);
  vi.stubEnv("WAHA_API_KEY", "hash123");
  const fetchMock = vi.fn().mockImplementation((url: string) => {
    const href = String(url);
    if (href.includes("/api/contacts/check-exists")) {
      return Promise.resolve(Response.json({ numberExists: true, chatId: "5531999998888@c.us" }));
    }
    return Promise.resolve(Response.json({ name: "vendas", status, me }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Sobe o WAHA cujo envio é recusado com o corpo informado. */
function stubEnvioRecusado(codigoOuCorpo: number | Record<string, unknown>) {
  vi.stubEnv("WAHA_API_BASE_URL", WAHA_BASE);
  vi.stubEnv("WAHA_API_KEY", "hash123");
  const corpo =
    typeof codigoOuCorpo === "number" ? corpoDaRecusa(codigoOuCorpo) : codigoOuCorpo;
  const fetchMock = vi.fn().mockImplementation((url: string) => {
    const href = String(url);
    if (href.includes("/api/contacts/check-exists")) {
      return Promise.resolve(Response.json({ numberExists: true, chatId: "5531999998888@c.us" }));
    }
    return Promise.resolve(Response.json(corpo, { status: 500 }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const envelope = {
  organizationId: ORG,
  sessionRef: "vendas",
  to: "5531999998888@c.us",
  kind: "text" as const,
  body: "oi",
};

afterEach(() => {
  limparMemoCheckExists();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a leitura dos dois sinais (uma regra, dois leitores)", () => {
  it("timelock ativo é 463", () => {
    expect(
      lerRestricaoDoNumero({
        id: "5531****8888@c.us",
        pushName: "Loja",
        reachoutTimelock: {
          enforcementType: "RESTRICT_ALL_COMPANIONS",
          isActive: true,
          timeEnforcementEnds: 1784477333,
        },
        messageCapping: null,
      }),
    ).toEqual({ detalhe: `${PREFIXO_ENVIO_RESTRITO}463`, semMedida: false });
  });

  it("cota esgotada é 475", () => {
    expect(
      lerRestricaoDoNumero({
        id: "5531****8888@c.us",
        reachoutTimelock: { isActive: false },
        messageCapping: { cappingStatus: "CAPPED", cycleEnd: 1785553199 },
      }),
    ).toEqual({ detalhe: `${PREFIXO_ENVIO_RESTRITO}475`, semMedida: false });
  });

  it("cappingStatus em minúsculas também é lido (o campo é texto do transporte)", () => {
    expect(
      lerRestricaoDoNumero({ messageCapping: { cappingStatus: "capped" } }).detalhe,
    ).toBe(`${PREFIXO_ENVIO_RESTRITO}475`);
  });

  it("ambos nulos é NÃO MEDIDO, não é 'está tudo bem'", () => {
    // `me.reachoutTimelock` fica `null` até o WhatsApp aplicar uma restrição à
    // conta: tratar isso como "limpo" faria a varredura fechar o aviso que o
    // envio abriu — o aviso piscando na Central.
    expect(lerRestricaoDoNumero({ reachoutTimelock: null, messageCapping: null })).toEqual({
      detalhe: null,
      semMedida: true,
    });
  });

  it("campo ausente e `me` ausente também são NÃO MEDIDO", () => {
    expect(lerRestricaoDoNumero({}).semMedida).toBe(true);
    expect(lerRestricaoDoNumero(undefined).semMedida).toBe(true);
    expect(lerRestricaoDoNumero(null).semMedida).toBe(true);
    expect(lerRestricaoDoNumero("qualquer coisa").semMedida).toBe(true);
  });

  it("medido e sem restrição é o único caso que libera", () => {
    expect(lerRestricaoDoNumero({ reachoutTimelock: { isActive: false } })).toEqual({
      detalhe: null,
      semMedida: false,
    });
    expect(
      lerRestricaoDoNumero({ messageCapping: { cappingStatus: "NONE" } }).semMedida,
    ).toBe(false);
  });
});

describe("a sonda da sessão (checkHealth)", () => {
  it("463: o número está de pé e RESTRITO a contatos novos", async () => {
    stubSessao({
      id: "5531****8888@c.us",
      reachoutTimelock: { enforcementType: "RESTRICT_ALL_COMPANIONS", isActive: true },
      messageCapping: null,
    });

    const saude = await sondaDaSessao();

    // `WORKING` de propósito: responder quem já está na conversa funciona.
    expect(saude).toMatchObject({
      reachable: true,
      status: "WORKING",
      detail: `${PREFIXO_ENVIO_RESTRITO}463`,
    });
  });

  it("475: a cota de contatos novos acabou", async () => {
    stubSessao({
      reachoutTimelock: { isActive: false },
      messageCapping: { cappingStatus: "CAPPED", cycleEnd: 1785553199 },
    });

    const saude = await sondaDaSessao();

    expect(saude).toMatchObject({
      reachable: true,
      status: "WORKING",
      detail: `${PREFIXO_ENVIO_RESTRITO}475`,
    });
  });

  it("build que não publica os campos declara que NÃO mediu (não fecha aviso alheio)", async () => {
    stubSessao({ id: "5531****8888@c.us" });

    const saude = await sondaDaSessao();

    expect(saude.detail).toBeNull();
    expect(saude.defeitosSemMedida).toEqual(["envio_restrito"]);
  });

  it("sessão sem restrição não declara não-medida: esta sonda mediu e está limpa", async () => {
    stubSessao({ reachoutTimelock: { isActive: false }, messageCapping: { cappingStatus: "NONE" } });

    const saude = await sondaDaSessao();

    expect(saude.detail).toBeNull();
    expect(saude.defeitosSemMedida).toBeUndefined();
  });

  it("sessão fora do ar continua fora do ar — restrição não engole queda", async () => {
    vi.stubEnv("WAHA_API_BASE_URL", WAHA_BASE);
    vi.stubEnv("WAHA_API_KEY", "hash123");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ message: "Network error" }, { status: 502 })),
    );

    const saude = await sondaDaSessao();

    expect(saude.reachable).toBe(false);
    // Fora do ar é do ramo de queda: o detalhe traz o erro do transporte, e
    // NUNCA o vocabulário de restrição (que diria "sessão conectada").
    expect(saude.detail).not.toContain(PREFIXO_ENVIO_RESTRITO);
  });
});

describe("o envio recusado (send)", () => {
  it("lê o código do WhatsApp no CORPO — é ele que nomeia a restrição", () => {
    expect(codigoDaRecusaNoCorpo(JSON.stringify(corpoDaRecusa(463)))).toBe(463);
    expect(codigoDaRecusaNoCorpo(JSON.stringify(corpoDaRecusa(475)))).toBe(475);
    expect(codigoDaRecusaNoCorpo("")).toBeNull();
    expect(codigoDaRecusaNoCorpo('{"message":"Internal Server Error"}')).toBeNull();
  });

  it("463 vira falha PERMANENTE nomeada — sem reenvio, e não erro genérico do serviço", async () => {
    stubEnvioRecusado(463);

    const erro = await getAdapter("waha")
      .send(envelope)
      .then(() => null)
      .catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(FalhaDeEnvioDoCanal);
    const falha = erro as FalhaDeEnvioDoCanal;
    expect(falha.codigo).toBe(`${PREFIXO_ENVIO_RESTRITO}463`);
    // `permanente` é o que o motor lê para NÃO re-tentar o turno.
    expect(falha.natureza).toBe("permanente");
    expect(naturezaDaFalhaDeEnvio(falha).natureza).toBe("permanente");
    // O texto tem de dizer que a sessão segue conectada e mandar NÃO reconectar.
    expect(falha.message).toContain("contatos novos");
    expect(falha.message).toContain("segue conectada");
    expect(falha.message).toContain("Não reconecte");
    expect(falha.message).not.toMatch(/desconect/i);
  });

  it("475 vira falha PERMANENTE nomeada, com o motivo da cota", async () => {
    stubEnvioRecusado(475);

    const erro = await getAdapter("waha")
      .send(envelope)
      .then(() => null)
      .catch((e: unknown) => e);

    const falha = erro as FalhaDeEnvioDoCanal;
    expect(falha.codigo).toBe(`${PREFIXO_ENVIO_RESTRITO}475`);
    expect(falha.message).toContain("cota de contatos novos");
  });

  it("erro COMUM de envio não vira restrição (o falso positivo)", async () => {
    stubEnvioRecusado({ message: "Internal Server Error" });

    const erro = await getAdapter("waha")
      .send(envelope)
      .then(() => null)
      .catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(Error);
    expect(erro).not.toBeInstanceOf(FalhaDeEnvioDoCanal);
    expect((erro as Error).message).toBe("waha_500");
    // E o classificador, chamado direto, também não inventa restrição.
    expect(restricaoDaRecusaDoEnvio(erro)).toBeNull();
  });

  it("código do WhatsApp que não é restrição a contato novo passa intacto", async () => {
    // 428 = "não é possível enviar a este contato" (número inválido/privacidade):
    // é outro problema, e dizer "restrito" seria mentira.
    stubEnvioRecusado(428);

    const erro = await getAdapter("waha")
      .send(envelope)
      .then(() => null)
      .catch((e: unknown) => e);

    expect(erro).not.toBeInstanceOf(FalhaDeEnvioDoCanal);
    expect(restricaoDaRecusaDoEnvio(erro)).toBeNull();
  });
});

/**
 * ─── O envio escreve o motivo na conexão (#5891) ────────────────────────────
 *
 * A varredura pergunta ao transporte a cada ~5 min, mas há caso medido em que o
 * envio sabe e o campo da sessão não (devlikeapro/waha#2219: 463 no envio com
 * `reachoutTimelock: null`). Sem esta porta, o número restringido seguiria
 * "conectado, tudo certo" — o defeito desta issue.
 */
function adminFake(
  linha: Record<string, unknown> | null,
  estado: { escalado: string | null } = { escalado: null },
) {
  const escritas: { tabela: string; op: string; payload?: unknown }[] = [];
  const cadeia = (tabela: string) => {
    const p: Record<string, unknown> = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "maybeSingle") {
            return async () =>
              tabela === "channel_sessions"
                ? { data: linha, error: null }
                : { data: { escalated_status: estado.escalado }, error: null };
          }
          if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: [], error: null });
          if (prop === "insert" || prop === "update" || prop === "upsert") {
            return (payload: unknown) => {
              escritas.push({ tabela, op: String(prop), payload });
              return p;
            };
          }
          return () => p;
        },
      },
    ) as Record<string, unknown>;
    return p;
  };
  return { admin: { from: (t: string) => cadeia(t) } as never, escritas };
}

describe("o envio anota o motivo na conexão", () => {
  it("⭐ 463 num número de pé: grava o motivo e abre o aviso da Central", async () => {
    const { admin, escritas } = adminFake({ status: "WORKING", status_reason: null, display_name: "Vendas", phone_number: null });

    await anotarDefeitoDoEnvio(admin, {
      organizationId: ORG,
      channelSessionId: "sess-1",
      detalhe: `${PREFIXO_ENVIO_RESTRITO}463`,
    });

    expect(escritas.find((e) => e.tabela === "channel_sessions" && e.op === "update")?.payload).toEqual({
      status_reason: `${PREFIXO_ENVIO_RESTRITO}463`,
    });
    // O aviso é o MESMO da varredura — o molde, não um canal novo de aviso. O
    // episódio mora em `channel_session_health.escalated_status`, como no canal
    // oficial; o item da Central é o crítico desta conexão.
    expect(
      escritas.find((e) => e.tabela === "agent_inbox_items" && e.op === "insert")?.payload,
    ).toMatchObject({
      kind: "channel_number_alert",
      severity: "critical",
      ref_kind: "channel_session",
      ref_id: "sess-1",
      title: 'O WhatsApp restringiu o envio do número "Vendas" para contatos novos',
    });
    expect(
      escritas.find((e) => e.tabela === "channel_session_health" && e.op === "upsert")?.payload,
    ).toMatchObject({ escalated_status: "ENVIO_RESTRITO_463" });
  });

  it("não mexe no status: a sessão segue de pé", async () => {
    const { admin, escritas } = adminFake({ status: "WORKING", status_reason: null, display_name: "Vendas" });
    await anotarDefeitoDoEnvio(admin, { organizationId: ORG, channelSessionId: "sess-1", detalhe: `${PREFIXO_ENVIO_RESTRITO}475` });
    const updates = escritas.filter((e) => e.tabela === "channel_sessions");
    expect(updates).toHaveLength(1);
    expect(updates[0]?.payload).not.toHaveProperty("status");
  });

  it("motivo de outro dono não é sobrescrito — e nem avisa pelo caminho do envio", async () => {
    const { admin, escritas } = adminFake({ status: "WORKING", status_reason: "connection_repair_required" });
    await anotarDefeitoDoEnvio(admin, { organizationId: ORG, channelSessionId: "sess-1", detalhe: `${PREFIXO_ENVIO_RESTRITO}463` });
    expect(escritas).toEqual([]);
  });

  it("sessão caída não ganha motivo de restrição (a queda tem caminho próprio)", async () => {
    const { admin, escritas } = adminFake({ status: "FAILED", status_reason: null });
    await anotarDefeitoDoEnvio(admin, { organizationId: ORG, channelSessionId: "sess-1", detalhe: `${PREFIXO_ENVIO_RESTRITO}463` });
    expect(escritas).toEqual([]);
  });

  it("não regrava o mesmo motivo a cada envio recusado", async () => {
    const { admin, escritas } = adminFake(
      { status: "WORKING", status_reason: `${PREFIXO_ENVIO_RESTRITO}463`, display_name: "Vendas" },
      { escalado: "ENVIO_RESTRITO_463" },
    );
    await anotarDefeitoDoEnvio(admin, { organizationId: ORG, channelSessionId: "sess-1", detalhe: `${PREFIXO_ENVIO_RESTRITO}463` });
    expect(escritas.some((e) => e.tabela === "channel_sessions")).toBe(false);
    // O aviso continua sendo um por episódio.
    expect(escritas.some((e) => e.op === "insert")).toBe(false);
  });

  it("código que não é defeito de número não escreve nada", async () => {
    const { admin, escritas } = adminFake({ status: "WORKING", status_reason: null });
    await anotarDefeitoDoEnvio(admin, { organizationId: ORG, channelSessionId: "sess-1", detalhe: "waha_error" });
    await anotarDefeitoDoEnvio(admin, { organizationId: ORG, channelSessionId: "sess-1", detalhe: "throttled" });
    expect(escritas).toEqual([]);
  });
});
