/**
 * #4880, ponto 2 — o `send_message` do agente ganha citação OPCIONAL.
 *
 * O adaptador do canal oficial já sabe citar (ponto 1, `contextPayload`), e a
 * rota de mensagens já traduz o nosso id para o `wamid`. O que faltava era a
 * ferramenta: sem parâmetro, o agente só sabia escrever "o link está aí em cima".
 *
 * O que estes casos prendem, em ordem:
 *   1. o modelo ENXERGA o campo `citando` no esquema da ferramenta;
 *   2. sem citação, o corpo que chega ao handler é o de hoje, byte a byte;
 *   3. com citação, o corpo leva `reply_to_message_id` — e o handler é quem
 *      resolve a linha e o `external_id` (o adaptador recebe, como sempre);
 *   4. canal conhecido que NÃO cita: recusa clara, nada enviado;
 *   5. rótulo que não resolve (inexistente, ambíguo, apagado, sem id externo,
 *      banco fora): a mensagem sai SOLTA — citação é enfeite, nunca condição;
 *   6. a fiação dentro do turno: resolve antes da cadeia e a citação vai só na
 *      PRIMEIRA mensagem física do envio.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { AGENT_TOOL_DEFS } from "@/lib/agent-engine/agent/inbound-turn";
import { blocoDoContexto } from "@/lib/agent-engine/agent/abertura/ritual";
import {
  decidirCitacaoDoEnvio,
  refDaMensagem,
  resolverCitacaoDoEnvio,
} from "@/lib/agent-engine/agent/citacao-do-envio";
import { corpoDoEnvio } from "@/lib/agent-engine/edge/crm/send-message";
import { __test_fitToBudget } from "@/lib/agent-engine/edge/crm/get-lead-context";
import { projetarContexto } from "@/lib/agent-engine/agent/projecao";
import { canalCitaMensagem, canalConhecido } from "@/lib/channels/citacao";

const REF = "3f9a1c2d";
const ID_CITADO = "3f9a1c2d-1111-4111-8111-111111111111";

const baseDoEnvio = {
  tenantId: "aaaaaaaa-0000-4000-8000-000000000001",
  leadId: "lead",
  jobId: "job",
  seq: 1,
  conversationId: "cccccccc-0000-4000-8000-000000000001",
  body: "o link está aqui",
};

describe("send_message — o modelo enxerga o campo `citando`", () => {
  const schema = AGENT_TOOL_DEFS.send_message.inputSchema;

  it("sem o campo, o argumento é o de sempre", () => {
    expect(schema.safeParse({ body: "oi" }).success).toBe(true);
    expect(schema.safeParse({ body: "oi" }).data).toEqual({ body: "oi" });
  });

  it("com o rótulo da mensagem, o esquema aceita", () => {
    const parsed = schema.safeParse({ body: "o link está aqui", citando: REF });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data).toEqual({ body: "o link está aqui", citando: REF });
  });

  it("a descrição diz QUE rótulo é (o `ref` do histórico) e o que acontece sem ele", () => {
    const descricao = schema.shape.citando.description ?? "";
    expect(descricao).toContain("`ref`");
    expect(descricao.toLowerCase()).toContain("solta");
  });
});

describe("corpoDoEnvio — o payload do handler", () => {
  it("(a) SEM citação: idêntico ao de hoje, byte a byte", () => {
    expect(corpoDoEnvio(baseDoEnvio, "k")).toEqual({
      conversation_id: baseDoEnvio.conversationId,
      type: "text",
      body: "o link está aqui",
      metadata: { idempotency_key: "k" },
    });
  });

  it("(b) COM citação: o id da NOSSA linha vai como `reply_to_message_id`", () => {
    expect(corpoDoEnvio({ ...baseDoEnvio, replyToMessageId: ID_CITADO }, "k")).toEqual({
      conversation_id: baseDoEnvio.conversationId,
      type: "text",
      body: "o link está aqui",
      reply_to_message_id: ID_CITADO,
      metadata: { idempotency_key: "k" },
    });
  });

  it("citação convive com mídia (a legenda continua sendo o body)", () => {
    const corpo = corpoDoEnvio(
      {
        ...baseDoEnvio,
        body: "a tabela",
        media: { url: "https://cdn.exemplo/tabela.pdf", mime: "application/pdf", type: "document" },
        replyToMessageId: ID_CITADO,
      },
      "k",
    );
    expect(corpo).toMatchObject({
      type: "document",
      reply_to_message_id: ID_CITADO,
      body: "a tabela",
    });
  });
});

describe("decidirCitacaoDoEnvio — os quatro desfechos", () => {
  it("sem `ref`: sem citação (o caminho de hoje)", () => {
    expect(
      decidirCitacaoDoEnvio({ ref: "  ", canalConhecido: true, canalCita: true, alvo: null }),
    ).toEqual({ acao: "sem_citacao" });
  });

  it("(b) canal que cita + rótulo resolvido: cita a linha", () => {
    expect(
      decidirCitacaoDoEnvio({
        ref: REF,
        canalConhecido: true,
        canalCita: true,
        alvo: { ok: true, id: ID_CITADO },
      }),
    ).toEqual({ acao: "citar", id: ID_CITADO });
  });

  it("(c) canal CONHECIDO que não cita: recusa clara, com o que fazer", () => {
    const decisao = decidirCitacaoDoEnvio({
      ref: REF,
      canalConhecido: true,
      canalCita: false,
      alvo: null,
    });
    expect(decisao.acao).toBe("recusar");
    expect(decisao).toMatchObject({ code: "citacao_nao_suportada" });
    expect(decisao.acao === "recusar" && decisao.message).toMatch(/SEM o campo `citando`/);
  });

  it("(d) rótulo que não resolve: solta, com o motivo — nunca recusa", () => {
    for (const motivo of [
      "nao_encontrada",
      "ambigua",
      "apagada",
      "sem_id_externo",
      "erro",
    ] as const) {
      expect(
        decidirCitacaoDoEnvio({
          ref: REF,
          canalConhecido: true,
          canalCita: true,
          alvo: { ok: false, motivo },
        }),
      ).toEqual({ acao: "solta", motivo });
    }
  });

  it("canal DESCONHECIDO não recusa: não se troca a mensagem por um palpite", () => {
    expect(
      decidirCitacaoDoEnvio({
        ref: REF,
        canalConhecido: false,
        canalCita: false,
        alvo: { ok: false, motivo: "nao_encontrada" },
      }),
    ).toEqual({ acao: "solta", motivo: "nao_encontrada" });
  });
});

describe("resolverCitacaoDoEnvio — a linha, escopada na conversa", () => {
  const db = (rows: unknown[], falha = false) => {
    const consultas: Array<{ sql: string; params: unknown[] }> = [];
    return {
      consultas,
      query: vi.fn(async (sql: string, params: unknown[]) => {
        consultas.push({ sql, params });
        if (falha) throw new Error("banco fora");
        return { rows };
      }),
    };
  };

  it("filtra organização E conversa, e casa pelo prefixo do id", async () => {
    const fake = db([{ id: ID_CITADO, external_id: "wamid.ABC", revoked_at: null }]);
    const resolucao = await resolverCitacaoDoEnvio(fake as never, {
      tenantId: baseDoEnvio.tenantId,
      conversationId: baseDoEnvio.conversationId,
      ref: REF,
    });
    expect(resolucao).toEqual({ ok: true, id: ID_CITADO });
    const { sql, params } = fake.consultas[0]!;
    expect(sql).toContain("organization_id = $1");
    expect(sql).toContain("conversation_id = $2");
    expect(params[0]).toBe(baseDoEnvio.tenantId);
    expect(params[1]).toBe(baseDoEnvio.conversationId);
    expect(params[3]).toBe(REF);
  });

  it("nenhuma linha: nao_encontrada", async () => {
    expect(
      await resolverCitacaoDoEnvio(db([]) as never, {
        tenantId: "t",
        conversationId: "c",
        ref: REF,
      }),
    ).toEqual({ ok: false, motivo: "nao_encontrada" });
  });

  it("duas linhas com o mesmo prefixo: ambigua — citar a errada é pior", async () => {
    expect(
      await resolverCitacaoDoEnvio(
        db([
          { id: ID_CITADO, external_id: "w1", revoked_at: null },
          { id: "3f9a1c2d-2222-4222-8222-222222222222", external_id: "w2", revoked_at: null },
        ]) as never,
        { tenantId: "t", conversationId: "c", ref: REF },
      ),
    ).toEqual({ ok: false, motivo: "ambigua" });
  });

  it("apagada (#4787) e sem id externo: solta, sem citar", async () => {
    expect(
      await resolverCitacaoDoEnvio(
        db([{ id: ID_CITADO, external_id: "w1", revoked_at: "2026-12-01T00:00:00Z" }]) as never,
        { tenantId: "t", conversationId: "c", ref: REF },
      ),
    ).toEqual({ ok: false, motivo: "apagada" });
    expect(
      await resolverCitacaoDoEnvio(
        db([{ id: ID_CITADO, external_id: null, revoked_at: null }]) as never,
        { tenantId: "t", conversationId: "c", ref: REF },
      ),
    ).toEqual({ ok: false, motivo: "sem_id_externo" });
  });

  it("banco fora: `erro`, e o envio não cai por causa da citação", async () => {
    expect(
      await resolverCitacaoDoEnvio(db([], true) as never, {
        tenantId: "t",
        conversationId: "c",
        ref: REF,
      }),
    ).toEqual({ ok: false, motivo: "erro" });
  });

  it("rótulo fora do alfabeto do id nem consulta o banco", async () => {
    const fake = db([]);
    expect(
      await resolverCitacaoDoEnvio(fake as never, {
        tenantId: "t",
        conversationId: "c",
        ref: "a 3ª de baixo",
      }),
    ).toEqual({ ok: false, motivo: "nao_encontrada" });
    expect(fake.consultas).toHaveLength(0);
  });
});

describe("o rótulo do histórico é o mesmo que a resolução entende", () => {
  it("refDaMensagem: 8 primeiros caracteres, minúsculos, e nada para id que não é id", () => {
    expect(refDaMensagem(ID_CITADO)).toBe(REF);
    expect(refDaMensagem(ID_CITADO.toUpperCase())).toBe(REF);
    expect(refDaMensagem("m2")).toBeNull();
    expect(refDaMensagem(null)).toBeNull();
  });

  it("(a) o histórico carrega o `ref` da linha sem citar nada de novo", () => {
    const base = {
      lead_id: "l1",
      contact: { name: "x", phone: null, email: null, tags: [], is_blocked: false },
      conversation_id: "c1",
      last_human_decision: null,
    };
    const ctx = __test_fitToBudget(
      base,
      [
        {
          id: ID_CITADO,
          direction: "outbound" as const,
          type: "text",
          body: "link: exemplo.com/pgto",
          media_url: null,
          media_storage_path: null,
          media_mime: null,
          media_derived_text: null,
          sent_at: new Date(Date.UTC(2026, 11, 1, 12, 0)),
          metadata: null,
        },
      ],
      1000,
      "America/Sao_Paulo",
    );
    expect(ctx.messages[0]?.ref).toBe(REF);
    // O id NUNCA vai ao prompt: o rótulo é curto e não é endereço interno.
    expect(JSON.stringify(ctx.messages)).not.toContain(ID_CITADO);
  });

  it("turno projetado mantém o rótulo (citar não depende de id de sistema)", () => {
    const projetado = projetarContexto({
      lead_id: "l1",
      contact: { name: "x", phone: null, email: null, tags: [], is_blocked: false },
      conversation_id: "c1",
      last_human_decision: null,
      last_proposal: null,
      messages: [
        { direction: "outbound", body: "link", sent_at: "2026-12-01T12:00:00-03:00", ref: REF },
      ],
    } as never);
    expect(projetado.mensagens[0]).toMatchObject({ ref: REF });
  });
});

describe("o formato `linhas` também mostra o rótulo", () => {
  const ctx = (ref?: string) => ({
    lead_id: "l1",
    contact: { name: "x", phone: null, email: null, tags: [], is_blocked: false },
    conversation_id: "c1",
    last_human_decision: null,
    messages: [
      {
        direction: "outbound" as const,
        body: "link: exemplo.com/pgto",
        sent_at: "2026-12-01T12:00:00-03:00",
        ...(ref !== undefined ? { ref } : {}),
      },
    ],
  });

  it("com rótulo, a linha o carrega; sem rótulo, a linha é a de sempre", () => {
    const comRotulo = blocoDoContexto(ctx(REF) as never, false, "linhas");
    const semRotulo = blocoDoContexto(ctx() as never, false, "linhas");
    // o bloco é [cabeçalho, título, ...uma linha por mensagem]
    expect(comRotulo.at(-1)).toContain(`(#${REF})`);
    expect(semRotulo.at(-1)).not.toContain("(#");
  });
});

describe("canal que sabe citar — a lista é MEDIDA nos adaptadores", () => {
  const fonte = (caminho: string) => readFileSync(join(process.cwd(), caminho), "utf8");

  it("cada provider da lista casa com o adapter que lê `replyToExternalId`", () => {
    const porAdapter: Array<[string, string]> = [
      ["waha", "lib/channels/adapters/waha.ts"],
      ["meta_cloud", "lib/channels/adapters/meta-cloud.ts"],
      ["zernio", "lib/channels/adapters/zernio.ts"],
      ["telegram", "lib/channels/adapters/telegram.ts"],
      ["datafy", "lib/channels/adapters/datafy.ts"],
      ["webchat", "lib/channels/adapters/webchat.ts"],
      ["zernio_social", "lib/channels/social/adapter.ts"],
    ];
    for (const [provider, arquivo] of porAdapter) {
      expect(canalCitaMensagem(provider), `${provider} × ${arquivo}`).toBe(
        /replyToExternalId/.test(fonte(arquivo)),
      );
      expect(canalConhecido(provider), provider).toBe(true);
    }
  });

  it("provider desconhecido e nulo: fecham em 'não cita' e 'não conheço'", () => {
    expect(canalCitaMensagem("desconhecido")).toBe(false);
    expect(canalConhecido("desconhecido")).toBe(false);
    expect(canalCitaMensagem(null)).toBe(false);
    expect(canalConhecido(undefined)).toBe(false);
  });
});

describe("a fiação dentro do turno", () => {
  const FONTE = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
  const corpoDoSend = (() => {
    const i = FONTE.indexOf("send_message: tool({");
    const j = FONTE.indexOf("update_lead_state: tool({", i);
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
    return FONTE.slice(i, j);
  })();

  it("a citação é resolvida ANTES da cadeia `before_send` (e fora do lock)", () => {
    const resolve = corpoDoSend.indexOf("resolverCitacaoDoEnvio(");
    const cadeia = corpoDoSend.indexOf("runBeforeSend(beforeSendArgs)");
    expect(resolve).toBeGreaterThan(-1);
    expect(cadeia).toBeGreaterThan(-1);
    expect(resolve).toBeLessThan(cadeia);
  });

  it("o id resolvido viaja no `send` do canal, não por um envio paralelo", () => {
    const envio = corpoDoSend.slice(corpoDoSend.indexOf("const enviarAoCanal"));
    expect(envio).toMatch(/replyToMessageId: citacaoDoEnvio/);
    // Só a PRIMEIRA mensagem física do envio carrega o fio.
    expect(envio).toMatch(/seq === seqDoEnvio/);
  });

  it("a recusa do canal sem citação devolve erro de ENSINO, sem enviar", () => {
    expect(corpoDoSend).toContain("decisao.acao === 'recusar'");
    expect(corpoDoSend).toContain("code: decisao.code");
  });
});
