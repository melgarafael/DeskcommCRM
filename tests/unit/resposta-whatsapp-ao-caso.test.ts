import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  consumirComResultado,
  consumirRespostaDoSuporteNoWhatsApp,
} from "@/lib/escalacao/resposta-whatsapp-ao-caso";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { identidadeDoRemetente, parseChatId, type WahaPayload } from "@/lib/waha/ingest";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const SESSAO_DE_VENDAS = "33333333-3333-4333-8333-333333333333";
const PHONE = "+5531998966398";
const CASE = "02920000-5555-4000-8000-000000000001";

const mocks = vi.hoisted(() => ({
  send: vi.fn(async () => ({ externalId: "sent-ack" })),
  decide: vi.fn(async () => ({ liberado: true as const })),
  register: vi.fn(async () => undefined),
  config: vi.fn(async () => true),
  resolve: vi.fn(async () => ({ to: PHONE })),
  audit: vi.fn(async () => undefined),
}));

vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

vi.mock("@/lib/escalacao/aviso-ao-suporte.handler", () => ({
  criarTransporteDoAviso: async () => ({
    configurado: mocks.config,
    resolveDestino: mocks.resolve,
    envia: mocks.send,
  }),
}));
vi.mock("@/lib/agent-engine/pacing/ledger-supabase", () => ({
  criarPacingDoCanal: async () => ({ decide: mocks.decide, registraEnvio: mocks.register }),
}));

function db(options: { enabled?: boolean; result?: string; error?: boolean; jid?: string } = {}) {
  const cfg = {
    telefone_destino: PHONE,
    destino_jid: options.jid ?? null,
    resposta_whatsapp_habilitada: options.enabled ?? true,
    channel_session_id: SESSION,
  };
  const rpc = vi.fn(async (..._args: unknown[]) => ({
    data: options.result ?? "accepted",
    error: options.error ? { message: "db failed" } : null,
  }));
  const from = vi.fn((table: string) => {
    const resolvedCfg = table === "config_aviso_de_caso"
      ? { ...cfg, resposta_whatsapp_habilitada: options.enabled ?? true }
      : null;
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.eq = () => builder;
    // A resolução do comando SEM id (#5377) consulta a entrega do aviso com
    // filtro de destino e ordem por data: o duplo precisa da cadeia inteira,
    // e devolve `null` fora da tabela de configuração — sem entrega não há
    // caso a resolver, que é o comportamento real.
    builder.in = () => builder;
    builder.order = () => builder;
    builder.limit = () => builder;
    builder.maybeSingle = async () => ({
      data: resolvedCfg,
      error: null,
    });
    builder.update = () => builder;
    builder.then = (resolve: (x: unknown) => unknown) => resolve({ error: null });
    return builder;
  });
  return { rpc, from, db: { rpc, from } as never };
}

function entry(text: string | null, externalId = "msg-1") {
  return {
    organizationId: ORG,
    channelSessionId: SESSION,
    identidade: { kind: "phone", phone: PHONE, lid: null },
    direction: "inbound" as const,
    texto: text,
    externalId,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  limparCacheDoNumeroInterno();
  mocks.decide.mockResolvedValue({ liberado: true });
});

describe("confirmações de comando pelo WhatsApp", () => {
  it("responde ao comando aceito e registra o envio no mesmo pacing", async () => {
    const { db: client } = db();
    const result = await consumirComResultado(client, entry(`RESPONDER ${CASE} Resolvido`));
    expect(result).toEqual({ consumed: true, result: "accepted" });
    expect(mocks.send).toHaveBeenCalledWith(ORG, expect.objectContaining({ id: SESSION }), { to: PHONE }, "Recebido. A IA vai seguir com o cliente.");
    expect(mocks.register).toHaveBeenCalledTimes(1);
  });

  it("informa que o caso não existe ou já foi respondido", async () => {
    const { db: client } = db({ result: "case_unavailable" });
    await consumirComResultado(client, entry(`RESPONDER ${CASE} Resolvido`));
    expect(mocks.send).toHaveBeenCalledWith(ORG, expect.objectContaining({ id: SESSION }), { to: PHONE }, "Não consegui: esse caso já foi respondido ou não existe.");
  });

  it("avisa sobre formato inválido de comando, sem responder mensagens comuns", async () => {
    const { db: client } = db();
    await consumirComResultado(client, entry("RESPONDER"));
    expect(mocks.send).toHaveBeenCalledWith(ORG, expect.objectContaining({ id: SESSION }), { to: PHONE }, expect.stringContaining("Formato:"));
    vi.clearAllMocks();
    await consumirComResultado(client, entry("bom dia"));
    expect(mocks.send).not.toHaveBeenCalled();
    expect((client as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc.mock.calls.map((call: unknown[]) => call[0]))
      .not.toContain("fn_responder_caso_por_whatsapp");
  });

  it("não envia recibo duplicado nem quando o opt-in está desligado", async () => {
    const duplicate = db({ result: "duplicate" });
    await consumirComResultado(duplicate.db, entry(`RESPONDER ${CASE} Resolvido`));
    expect(mocks.send).not.toHaveBeenCalled();
    const disabled = db({ enabled: false });
    limparCacheDoNumeroInterno();
    disabled.from.mockImplementation(((table: string) => {
      const builder: Record<string, unknown> = {};
      builder.select = () => builder;
      builder.eq = () => builder;
      builder.maybeSingle = async () => ({
        data: table === "config_aviso_de_caso"
          ? { telefone_destino: PHONE, destino_jid: null, resposta_whatsapp_habilitada: false, channel_session_id: SESSION }
          : null,
        error: null,
      });
      builder.update = () => builder;
      builder.then = (resolve: (x: unknown) => unknown) => resolve({ error: null });
      return builder;
    }) as never);
    await consumirComResultado(disabled.db, entry(`RESPONDER ${CASE} Resolvido`));
    expect((disabled.rpc as ReturnType<typeof vi.fn>).mock.calls.map((call: unknown[]) => call[0]))
      .not.toContain("fn_responder_caso_por_whatsapp");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("falha de envio da confirmação não derruba a ingestão", async () => {
    mocks.send.mockRejectedValueOnce(new Error("transport unavailable"));
    const { db: client } = db();
    await expect(consumirComResultado(client, entry(`RESPONDER ${CASE} Resolvido`)))
      .resolves.toEqual({ consumed: true, result: "accepted" });
  });

  it("a função pública consome mensagens do número interno sem abrir conversa", async () => {
    const { db: client } = db({ result: "unauthorized" });
    await expect(consumirRespostaDoSuporteNoWhatsApp(client, entry("mensagem comum")))
      .resolves.toBe(true);
    expect((client as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc.mock.calls.map((call: unknown[]) => call[0]))
      .not.toContain("fn_responder_caso_por_whatsapp");
  });

  it("falha da RPC é registrada, não derruba o webhook nem cria conversa do suporte", async () => {
    const { db: client } = db({ error: true });
    await expect(consumirRespostaDoSuporteNoWhatsApp(
      client,
      entry(`RESPONDER ${CASE} Resolvido`),
    )).resolves.toBe(true);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("o aceito vai para a auditoria sem usuário e com a origem; o duplicado não", async () => {
    const { db: client } = db();
    await consumirComResultado(client, entry(`PERGUNTAR ${CASE} Qual o pedido?`));
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "ai.case_replied",
      actorUserId: null,
      organizationId: ORG,
      resourceType: "agent_case",
      resourceId: CASE,
      metadata: expect.objectContaining({ case_action: "need_lead_info", source: "whatsapp" }),
    }));
    vi.clearAllMocks();
    limparCacheDoNumeroInterno();
    await consumirComResultado(db({ result: "duplicate" }).db, entry(`RESPONDER ${CASE} Resolvido`, "msg-2"));
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  // Payload na forma que o WAHA entrega (ver `telefone-alternativo-do-payload`):
  // `from` opaco em `@lid` e o telefone em `_data.key.remoteJidAlt`. O
  // `destino_jid` é o que o transporte grava — sempre `<tel>@c.us`, nunca `@lid`.
  function payloadLid(body: string, remoteJidAlt = "5531998966398@s.whatsapp.net"): WahaPayload {
    return {
      id: "false_100000000000777@lid_3A60443E83484256AF03",
      from: "100000000000777@lid",
      fromMe: false,
      body,
      timestamp: 1_760_000_000,
      _data: {
        key: {
          id: "3A60443E83484256AF03",
          fromMe: false,
          remoteJid: "100000000000777@lid",
          remoteJidAlt,
          addressingMode: "lid",
        },
      },
    };
  }
  const identidadeDe = (p: WahaPayload) => identidadeDoRemetente(p, parseChatId(p.from ?? ""));

  it("número em modo privacidade (@lid) responde pelo telefone do remoteJidAlt", async () => {
    const lid = db({ jid: "5531998966398@c.us" });
    const p = payloadLid(`RESPONDER ${CASE} Resolvido`);
    const result = await consumirComResultado(lid.db, {
      ...entry(p.body ?? null, p.id ?? ""),
      identidade: identidadeDe(p),
    });
    expect(result).toEqual({ consumed: true, result: "accepted" });
    expect(lid.rpc).toHaveBeenCalledWith(
      "fn_responder_caso_por_whatsapp",
      expect.objectContaining({ p_phone_variants: expect.arrayContaining([PHONE]) }),
    );
  });

  it("@lid de OUTRO telefone não é o número de avisos: segue o caminho de cliente", async () => {
    const lid = db({ jid: "5531998966398@c.us" });
    const p = payloadLid(`RESPONDER ${CASE} Resolvido`, "5511900000001@s.whatsapp.net");
    await expect(consumirRespostaDoSuporteNoWhatsApp(lid.db, {
      ...entry(p.body ?? null, p.id ?? ""),
      identidade: identidadeDe(p),
    })).resolves.toBe(false);
    expect(lid.rpc).not.toHaveBeenCalled();
  });

  it("mensagem comum do @lid continua contada como ignorada", async () => {
    const lid = db({ jid: "5531998966398@c.us" });
    const p = payloadLid("bom dia");
    const result = await consumirComResultado(lid.db, {
      ...entry(p.body ?? null, p.id ?? ""),
      identidade: identidadeDe(p),
    });
    expect(result).toEqual({ consumed: true, result: null });
    const chamadas = lid.rpc.mock.calls.map((c: unknown[]) => c[0]);
    expect(chamadas).toContain("fn_contar_mensagem_ignorada");
    expect(chamadas).not.toContain("fn_responder_caso_por_whatsapp");
  });

  it("comando que chega pela conexão de VENDAS não é interpretado nem respondido", async () => {
    for (const texto of ["RESPONDER esse aqui", `RESPONDER ${CASE} Resolvido`]) {
      vi.clearAllMocks();
      limparCacheDoNumeroInterno();
      const vendas = db();
      const result = await consumirComResultado(vendas.db, {
        ...entry(texto),
        channelSessionId: SESSAO_DE_VENDAS,
      });
      // O corte de antes: ignorada e contada, como qualquer mensagem do número de avisos.
      expect(result).toEqual({ consumed: true, result: null });
      const chamadas = vendas.rpc.mock.calls.map((c: unknown[]) => c[0]);
      expect(chamadas).toEqual(["fn_contar_mensagem_ignorada"]);
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.register).not.toHaveBeenCalled();
    }
  });
});

describe("resposta citando o aviso de caso (#5257)", () => {
  const AVISO_ID = "3EB0AVISOCITADO0001";

  // Banco com UMA entrega: o aviso `AVISO_ID` foi enviado pela conexão SESSION
  // para o caso CASE. O `in` do filtro é guardado para provar que a busca usa o
  // id citado e as variantes de id do WAHA, e que vem junto com a org e a sessão.
  function dbComAviso(options: { result?: string; updateEventId?: string } = {}) {
    const base = db(options);
    const filtros: Array<{ coluna: string; valores: unknown }> = [];
    const entregas: Array<Record<string, unknown>> = [];
    const from = vi.fn((table: string) => {
      const builder: Record<string, unknown> = {};
      let citadoNoFiltro = false;
      builder.select = () => builder;
      builder.eq = (coluna: string, valor: unknown) => {
        if (table === "entregas_de_aviso_de_caso") filtros.push({ coluna, valores: valor });
        return builder;
      };
      builder.in = (coluna: string, valores: unknown[]) => {
        if (table === "entregas_de_aviso_de_caso") {
          filtros.push({ coluna, valores });
          citadoNoFiltro = valores.includes(AVISO_ID);
        }
        return builder;
      };
      builder.limit = () => builder;
      builder.maybeSingle = async () => {
        if (table === "config_aviso_de_caso") {
          return {
            data: {
              telefone_destino: PHONE,
              destino_jid: null,
              resposta_whatsapp_habilitada: true,
              channel_session_id: SESSION,
            },
            error: null,
          };
        }
        if (table === "entregas_de_aviso_de_caso") {
          const linha = citadoNoFiltro
            ? { case_id: CASE, update_event_id: options.updateEventId ?? null }
            : null;
          if (linha) entregas.push(linha);
          return { data: linha, error: null };
        }
        return { data: null, error: null };
      };
      builder.update = () => builder;
      builder.then = (resolve: (x: unknown) => unknown) => resolve({ error: null });
      return builder;
    });
    (base.db as unknown as { from: typeof from }).from = from;
    return { ...base, from, filtros };
  }

  const citado = (texto: string | null, externalId = "msg-resposta") => ({
    ...entry(texto, externalId),
    citacao: { idsDoAviso: [AVISO_ID] },
  });

  function parametrosDaRpc(rpc: ReturnType<typeof vi.fn>) {
    return rpc.mock.calls.map((call: unknown[]) => call[1] as Record<string, unknown>)[0];
  }

  // O `rpc` também recebe o contador de ignoradas: só a função de resposta conta aqui.
  function chamouRespostaDoCaso(rpc: ReturnType<typeof vi.fn>) {
    return rpc.mock.calls.some((call: unknown[]) => call[0] === "fn_responder_caso_por_whatsapp");
  }

  beforeEach(() => {
    mocks.decide.mockResolvedValue({ liberado: true });
  });

  it("uma resposta citando o aviso vira RESPONDER no caso do aviso", async () => {
    const { db: client, rpc, filtros } = dbComAviso();
    const result = await consumirComResultado(client, citado("Pode vir amanhã às 15h"));
    expect(result).toEqual({ consumed: true, result: "accepted" });
    const params = parametrosDaRpc(rpc);
    expect(params).toMatchObject({
      p_case: CASE,
      p_action: "resolved",
      p_body: "Pode vir amanhã às 15h",
      p_session: SESSION,
    });
    expect(filtros).toEqual(expect.arrayContaining([
      { coluna: "organization_id", valores: ORG },
      { coluna: "channel_session_id", valores: SESSION },
      expect.objectContaining({ coluna: "external_id" }),
    ]));
    expect(mocks.send).toHaveBeenCalledWith(ORG, expect.objectContaining({ id: SESSION }), { to: PHONE }, "Recebido. A IA vai seguir com o cliente.");
  });

  it("citar o aviso de ATUALIZAÇÃO leva o id da atualização até a RPC (#5288)", async () => {
    // A entrega do aviso de atualização grava `update_event_id`, e a RPC só
    // aceita a resposta com ele — é o `ATUALIZACAO <id>` do comando à mão. Sem
    // o id, quem cita esse aviso, como ele mesmo manda, ouvia "caso indisponível".
    const EVENTO = "02920000-5555-4000-8000-0000000000e1";
    const { db: client, rpc } = dbComAviso({ updateEventId: EVENTO });
    await consumirComResultado(client, citado("Pode remarcar para sexta"));
    expect(parametrosDaRpc(rpc)).toMatchObject({ p_case: CASE, p_update_event: EVENTO });
  });

  it("citar o aviso do caso NOVO segue sem id de atualização", async () => {
    const { db: client, rpc } = dbComAviso();
    await consumirComResultado(client, citado("Pode vir amanhã"));
    expect(parametrosDaRpc(rpc)).toMatchObject({ p_case: CASE, p_update_event: null });
  });

  it("começar com ? vira pergunta ao cliente, sem o ? no texto", async () => {
    const { db: client, rpc } = dbComAviso();
    await consumirComResultado(client, citado("? O paciente prefere manhã ou tarde?"));
    expect(parametrosDaRpc(rpc)).toMatchObject({
      p_case: CASE,
      p_action: "need_lead_info",
      p_body: "O paciente prefere manhã ou tarde?",
    });
  });

  it("PERGUNTAR sem UUID também pergunta ao cliente", async () => {
    const { db: client, rpc } = dbComAviso();
    await consumirComResultado(client, citado("PERGUNTAR qual escola ele frequenta"));
    expect(parametrosDaRpc(rpc)).toMatchObject({ p_action: "need_lead_info", p_body: "qual escola ele frequenta" });
  });

  it("o comando com UUID continua valendo, mesmo citando outro aviso", async () => {
    const { db: client, rpc } = dbComAviso();
    await consumirComResultado(client, citado(`RESPONDER ${CASE} Autorizado`));
    expect(parametrosDaRpc(rpc)).toMatchObject({ p_case: CASE, p_action: "resolved", p_body: "Autorizado" });
  });

  it("citação que não casa com nenhum aviso segue ignorada, sem RPC", async () => {
    const { db: client, rpc } = dbComAviso();
    const citadoOutro = { ...entry("Pode vir amanhã", "msg-x"), citacao: { idsDoAviso: ["3EB0OUTRA"] } };
    const result = await consumirComResultado(client, citadoOutro);
    expect(result).toEqual({ consumed: true, result: null });
    expect(chamouRespostaDoCaso(rpc)).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("citação com texto vazio não vira resposta", async () => {
    const { db: client, rpc } = dbComAviso();
    await consumirComResultado(client, citado("?   "));
    expect(chamouRespostaDoCaso(rpc)).toBe(false);
  });

  it("citação de aviso numa conexão que não envia avisos não resolve caso", async () => {
    const { db: client, rpc } = dbComAviso();
    const deVendas = { ...citado("Pode vir amanhã"), channelSessionId: SESSAO_DE_VENDAS };
    await consumirComResultado(client, deVendas);
    expect(chamouRespostaDoCaso(rpc)).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe("comando escrito à mão com o código do aviso (#5377)", () => {
  const CASO_A = "0b1f7a2e-0000-4000-8000-00000000000a";
  const CASO_B = "7777c0de-0000-4000-8000-00000000000b";
  const CASO_COLIDENTE = "0b1f9999-0000-4000-8000-00000000000c";
  const EVENTO = "88888888-8888-4888-8888-888888888888";

  type Entrega = { case_id: string; update_event_id?: string | null };

  /**
   * O banco com as entregas do número, da mais recente para a mais antiga —
   * como a consulta pede (`created_at desc`). `maybeSingle` devolve a primeira
   * linha e o builder aguardável devolve a lista inteira, então o dublê serve
   * tanto à leitura de uma linha quanto à janela que o código novo percorre.
   */
  function dbComEntregas(entregas: Entrega[], result = "accepted") {
    const base = db({ result });
    const filtros: Array<{ coluna: string; valores: unknown }> = [];
    const from = vi.fn((table: string) => {
      if (table !== "entregas_de_aviso_de_caso") return base.from(table);
      const builder: Record<string, unknown> = {};
      builder.select = () => builder;
      builder.eq = (coluna: string, valor: unknown) => {
        filtros.push({ coluna, valores: valor });
        return builder;
      };
      builder.in = (coluna: string, valores: unknown) => {
        filtros.push({ coluna, valores });
        return builder;
      };
      builder.order = () => builder;
      builder.limit = () => builder;
      builder.maybeSingle = async () => ({ data: entregas[0] ?? null, error: null });
      builder.then = (resolver: (x: unknown) => unknown) =>
        Promise.resolve({ data: entregas, error: null }).then(resolver);
      return builder;
    });
    return { client: { rpc: base.rpc, from } as never, rpc: base.rpc, filtros };
  }

  function chamouRespostaDoCaso(rpc: ReturnType<typeof vi.fn>) {
    return rpc.mock.calls.some((call: unknown[]) => call[0] === "fn_responder_caso_por_whatsapp");
  }

  function parametrosDaRpc(rpc: ReturnType<typeof vi.fn>) {
    const chamada = rpc.mock.calls.find((call: unknown[]) => call[0] === "fn_responder_caso_por_whatsapp");
    return chamada?.[1] as Record<string, unknown>;
  }

  it("GUARDA: com dois casos abertos no número, a orientação do A NÃO vai para o B", async () => {
    // O aviso do caso B é o mais recente (é o que a tela do celular mostra
    // embaixo). Sem o código no comando, a orientação escrita para o caso A
    // entrava no B — o defeito (a) do parecer.
    const { client, rpc } = dbComEntregas([
      { case_id: CASO_B, update_event_id: null },
      { case_id: CASO_A, update_event_id: null },
    ]);
    const result = await consumirComResultado(
      client,
      entry("RESPONDER #0B1F A escola confirmou o tamanho G."),
    );
    expect(result).toEqual({ consumed: true, result: "accepted" });
    expect(parametrosDaRpc(rpc)).toMatchObject({
      p_case: CASO_A,
      p_action: "resolved",
      p_body: "A escola confirmou o tamanho G.",
      p_update_event: null,
    });
  });

  it("GUARDA: abertura + atualização do MESMO caso é aceita, com o evento da entrega mais recente", async () => {
    // Um caso com aviso de atualização tem MAIS DE UMA entrega, e isso é
    // normal: a do evento de abertura (`update_event_id` nulo) e a do ciclo
    // atual. Vale a mais recente, e é dela que vem o `update_event_id` que a
    // RPC exige — pegar a de abertura devolveria "caso indisponível".
    const { client, rpc } = dbComEntregas([
      { case_id: CASO_A, update_event_id: EVENTO },
      { case_id: CASO_A, update_event_id: null },
    ]);
    const result = await consumirComResultado(
      client,
      entry("PERGUNTAR #0B1F Qual escola ele frequenta?"),
    );
    expect(result).toEqual({ consumed: true, result: "accepted" });
    expect(parametrosDaRpc(rpc)).toMatchObject({
      p_case: CASO_A,
      p_action: "need_lead_info",
      p_body: "Qual escola ele frequenta?",
      p_update_event: EVENTO,
    });
  });

  it("código que não casa com nenhum caso: frase de formato, e nada acontece", async () => {
    const { client, rpc } = dbComEntregas([{ case_id: CASO_B, update_event_id: null }]);
    const result = await consumirComResultado(client, entry("RESPONDER #0B1F Resolvido"));
    expect(result).toEqual({ consumed: true, result: "malformed" });
    expect(chamouRespostaDoCaso(rpc)).toBe(false);
    expect(mocks.send).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ id: SESSION }),
      { to: PHONE },
      expect.stringContaining("Formato:"),
    );
  });

  it("código que casa com DOIS casos (colisão dos quatro caracteres) recusa igual", async () => {
    // Quatro caracteres colidem: sem saber QUAL dos dois a pessoa leu, resolver
    // um deles é escolher no escuro. A resposta é o formato, e o comando não é
    // aplicado a caso nenhum.
    const { client, rpc } = dbComEntregas([
      { case_id: CASO_A, update_event_id: null },
      { case_id: CASO_COLIDENTE, update_event_id: null },
    ]);
    const result = await consumirComResultado(client, entry("RESPONDER #0B1F Resolvido"));
    expect(result).toEqual({ consumed: true, result: "malformed" });
    expect(chamouRespostaDoCaso(rpc)).toBe(false);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it("a busca do código é da organização, da conexão e do número que recebeu o aviso", async () => {
    const { client, filtros } = dbComEntregas([{ case_id: CASO_A, update_event_id: null }]);
    await consumirComResultado(client, entry("RESPONDER #0B1F Resolvido"));
    expect(filtros).toEqual(expect.arrayContaining([
      { coluna: "organization_id", valores: ORG },
      { coluna: "channel_session_id", valores: SESSION },
      expect.objectContaining({ coluna: "destino" }),
    ]));
  });

  it("conversa que começa com o verbo não vira comando nem recebe frase de formato", async () => {
    const { client, rpc } = dbComEntregas([{ case_id: CASO_A, update_event_id: null }]);
    for (const texto of ["responder depois, estou no trânsito", "Perguntar uma coisa: dá para remarcar?"]) {
      vi.clearAllMocks();
      const result = await consumirComResultado(client, entry(texto));
      expect(result, texto).toEqual({ consumed: true, result: null });
      expect(chamouRespostaDoCaso(rpc), texto).toBe(false);
      expect(mocks.send, texto).not.toHaveBeenCalled();
    }
  });
});
