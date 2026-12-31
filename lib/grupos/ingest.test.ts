import { describe, expect, it, vi } from "vitest";

import { logger } from "@/lib/logger";

import {
  criarIngestDeGrupoDb,
  garantirConversaDoGrupo,
  gravarMensagemDeGrupo,
  type EntradaDeGrupo,
  type IngestDeGrupoDb,
} from "./ingest";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESS = "22222222-2222-4222-8222-222222222222";
const entrada = (o: Partial<EntradaDeGrupo> = {}): EntradaDeGrupo => ({
  organizationId: ORG, channelSessionId: SESS, groupChatId: "1@g.us", direction: "inbound",
  externalId: "ext-1", type: "text", body: "oi", mediaUrl: null, mediaMime: null,
  sentAt: "2026-09-23T12:00:00.000Z", remetente: { name: "Maria", phone: "+5521999990000", lid: null }, rawType: "chat", ...o,
});
function db(
  grupo: Awaited<ReturnType<IngestDeGrupoDb["grupoLigado"]>>,
  dup = false,
  messageId = "m1",
  /** #5849 — o que `ligarGrupoNovo` devolve (a chave do número). */
  novo: Awaited<ReturnType<NonNullable<IngestDeGrupoDb["ligarGrupoNovo"]>>> = null,
) {
  return {
    grupoLigado: vi.fn<IngestDeGrupoDb["grupoLigado"]>(async () => grupo),
    ligarGrupoNovo: vi.fn<NonNullable<IngestDeGrupoDb["ligarGrupoNovo"]>>(async () => novo),
    criarContatoDoGrupo: vi.fn<IngestDeGrupoDb["criarContatoDoGrupo"]>(async () => "contato-g"),
    criarConversaDoGrupo: vi.fn<IngestDeGrupoDb["criarConversaDoGrupo"]>(async () => "conversa-g"),
    vincular: vi.fn<IngestDeGrupoDb["vincular"]>(async () => {}),
    inserirMensagem: vi.fn<IngestDeGrupoDb["inserirMensagem"]>(async () =>
      dup ? { status: "duplicada", messageId: null } : { status: "ok", messageId },
    ),
    marcarConversa: vi.fn<IngestDeGrupoDb["marcarConversa"]>(async () => {}),
    reabrirSeFechada: vi.fn<IngestDeGrupoDb["reabrirSeFechada"]>(async () => {}),
    pedirDespachoDeIa: vi.fn<IngestDeGrupoDb["pedirDespachoDeIa"]>(async () => {}),
    // #3566 — o dublê resolve o rótulo como o de verdade faria: devolve a
    // menção com o nome que o "contato" tem, e sem nome quando não tem.
    rotulosDasMencoes: vi.fn<IngestDeGrupoDb["rotulosDasMencoes"]>(async (_org, mencoes) =>
      mencoes.map((m) =>
        m.lid === "75235009282237" ? { ...m, name: "Maria Exemplo" } : m,
      ),
    ),
  } satisfies IngestDeGrupoDb;
}
const ligado = (extra: Partial<NonNullable<Awaited<ReturnType<IngestDeGrupoDb["grupoLigado"]>>>> = {}) => ({
  id: "g1",
  subject: "A",
  contactId: "c",
  conversationId: "v",
  iaResponde: false,
  ...extra,
});
/** #5849 — o grupo que a chave do número abriu NESTA entrega. */
const aberto = (extra: Parameters<typeof ligado>[0] = {}) => ({ ...ligado(extra), criadaAgora: true });

describe("gravarMensagemDeGrupo", () => {
  it("grupo desligado: descarta sem gravar nada", async () => {
    const d = db(null);
    await expect(gravarMensagemDeGrupo(d, entrada())).resolves.toBe("grupo_desligado");
    expect(d.inserirMensagem).not.toHaveBeenCalled();
    expect(d.criarContatoDoGrupo).not.toHaveBeenCalled();
  });
  it("primeira mensagem de um grupo ligado cria contato e conversa do grupo e grava com o remetente", async () => {
    const d = db(ligado({ subject: "Cliente A", contactId: null, conversationId: null }));
    await expect(gravarMensagemDeGrupo(d, entrada())).resolves.toBe("gravada");
    expect(d.criarContatoDoGrupo).toHaveBeenCalledWith(ORG, "1@g.us", "Cliente A");
    // #2729 — a conversa nasce com o episódio datado na mensagem que a criou.
    expect(d.criarConversaDoGrupo).toHaveBeenCalledWith(
      ORG,
      SESS,
      "contato-g",
      "1@g.us",
      "2026-09-23T12:00:00.000Z",
    );
    expect(d.vincular).toHaveBeenCalledWith(ORG, "g1", "contato-g", "conversa-g");
    const row = d.inserirMensagem.mock.calls[0]![0];
    expect(row).toMatchObject({
      organization_id: ORG, conversation_id: "conversa-g", contact_id: "contato-g", direction: "inbound", external_id: "ext-1",
      metadata: { raw_type: "chat", group_sender: { name: "Maria", phone: "+5521999990000", lid: null } },
    });
  });
  it("grupo já vinculado reaproveita contato e conversa", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(d, entrada());
    expect(d.criarContatoDoGrupo).not.toHaveBeenCalled();
    expect(d.inserirMensagem.mock.calls[0]![0]).toMatchObject({ conversation_id: "v", contact_id: "c" });
  });
  it("mensagem repetida (mesmo external_id) não duplica", async () => {
    const d = db(ligado(), true);
    await expect(gravarMensagemDeGrupo(d, entrada())).resolves.toBe("duplicada");
    expect(d.marcarConversa).not.toHaveBeenCalled();
  });
  it("mensagem enviada do celular entra como outbound, sem remetente", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(d, entrada({ direction: "outbound", remetente: null }));
    expect(d.inserirMensagem.mock.calls[0]![0]).toMatchObject({ direction: "outbound", sent_via: "external_device" });
    expect((d.inserirMensagem.mock.calls[0]![0]!.metadata as Record<string, unknown>).group_sender).toBeUndefined();
  });
  // ── #3566 — as menções ─────────────────────────────────────────────────────
  it("menção: o metadata guarda a lista resolvida e o CORPO continua cru", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(
      d,
      entrada({ body: "oi @75235009282237", mencoes: [{ lid: "75235009282237", phone: null, name: null }] }),
    );
    const row = d.inserirMensagem.mock.calls[0]![0]!;
    expect(row.body).toBe("oi @75235009282237");
    expect((row.metadata as Record<string, unknown>).mentions).toEqual([
      { lid: "75235009282237", phone: null, name: "Maria Exemplo" },
    ]);
  });

  it("menção a desconhecido é guardada sem nome, e o texto dela não muda", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(
      d,
      entrada({ body: "oi @99887766554433", mencoes: [{ lid: "99887766554433", phone: null, name: null }] }),
    );
    expect((d.inserirMensagem.mock.calls[0]![0]!.metadata as Record<string, unknown>).mentions).toEqual([
      { lid: "99887766554433", phone: null, name: null },
    ]);
  });

  it("CONTROLE: mensagem SEM menção grava o metadata igual ao de antes, e nem consulta contato", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(d, entrada({ body: "bom dia, grupo" }));
    expect(d.rotulosDasMencoes).not.toHaveBeenCalled();
    // Igualdade EXATA: nenhuma chave nova entra na mensagem sem menção.
    expect(d.inserirMensagem.mock.calls[0]![0]!.metadata).toEqual({
      raw_type: "chat",
      group_sender: { name: "Maria", phone: "+5521999990000", lid: null },
    });
  });

  it("documento: o nome original do arquivo vai para metadata.media_filename", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(
      d,
      entrada({ body: null, type: "document", mediaUrl: "https://x/y.pdf", mediaMime: "application/pdf", nomeDoArquivo: "Contrato.pdf" }),
    );
    expect((d.inserirMensagem.mock.calls[0]![0]!.metadata as Record<string, unknown>).media_filename).toBe("Contrato.pdf");
  });

  it("nome vazio ou ausente não grava a chave", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(d, entrada({ body: null, type: "image", mediaUrl: "https://x/y.jpg", nomeDoArquivo: null }));
    expect(d.inserirMensagem.mock.calls[0]![0]!.metadata).not.toHaveProperty("media_filename");
  });

  it("mensagem sem texto e sem mídia é ignorada", async () => {
    const d = db(ligado());
    await expect(gravarMensagemDeGrupo(d, entrada({ body: null }))).resolves.toBe("vazia");
  });

  it("carimba a conversa com o sentido da mensagem e prévia de mídia quando não há texto", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(d, entrada({ body: null, type: "image", mediaUrl: "https://x/y.jpg" }));
    expect(d.marcarConversa).toHaveBeenCalledWith(ORG, "v", "Imagem", "2026-09-23T12:00:00.000Z", "inbound");
  });

  it("vCard no grupo: a prévia é o nome do cartão, igual à conversa individual (#2742)", async () => {
    const d = db(ligado());
    const cartao = "BEGIN:VCARD\nVERSION:3.0\nFN:Maria Silva\nEND:VCARD";
    await gravarMensagemDeGrupo(d, entrada({ type: "contact", body: cartao, rawType: "vcard" }));
    expect(d.marcarConversa).toHaveBeenCalledWith(
      ORG,
      "v",
      "Contato: Maria Silva",
      "2026-09-23T12:00:00.000Z",
      "inbound",
    );
  });

  // ── #3566 — a PRÉVIA da lista da Inbox também resolve a menção ────────────
  //
  // A bolha resolve `@<lid>` → `@<nome>` desde o #3591 (`textoComMencoesResolvidas`),
  // mas a coluna que a LISTA mostra (`conversations.last_message_preview`) era
  // montada do corpo cru: a Inbox continuava exibindo `@75235009282237` — e a
  // busca por conteúdo da conversa (`ilike` nessa coluna) não achava o nome.
  // O rótulo já está resolvido aqui (`rotulosDasMencoes`), antes do carimbo:
  // não é leitura nova, é a mesma régua aplicada à prévia.
  it("#3566: prévia da lista mostra o NOME do mencionado, e o corpo continua cru", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(
      d,
      entrada({
        body: "oi @75235009282237, pode vir?",
        mencoes: [{ name: null, phone: null, lid: "75235009282237" }],
      }),
    );
    // #6944 — a conversa do grupo vai junto: é nela que se procura o nome já visto.
    expect(d.rotulosDasMencoes).toHaveBeenCalledWith(ORG, [{ name: null, phone: null, lid: "75235009282237" }], "v");
    expect(d.marcarConversa).toHaveBeenCalledWith(
      ORG,
      "v",
      "oi @Maria Exemplo, pode vir?",
      "2026-09-23T12:00:00.000Z",
      "inbound",
    );
    // A prévia resolve; o dado do provedor NÃO (#3591): a bolha troca na leitura.
    expect(d.inserirMensagem.mock.calls[0]![0]!.body).toBe("oi @75235009282237, pode vir?");
  });

  it("#3566: menção a quem NÃO está no CRM sai como \"Participante\" — nunca o LID, nunca o nome do AUTOR", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(
      d,
      entrada({
        body: "oi @99887766554433",
        mencoes: [{ name: null, phone: null, lid: "99887766554433" }],
      }),
    );
    // `entrada()` traz `group_sender: { name: "Maria", ... }`, que é quem
    // ESCREVEU: o nome do autor não pode virar o rótulo de quem foi mencionado.
    // O corpo gravado continua cru (conferido no caso do metadata, acima).
    expect(d.marcarConversa).toHaveBeenCalledWith(
      ORG,
      "v",
      "oi @Participante",
      "2026-09-23T12:00:00.000Z",
      "inbound",
    );
  });

  it("#3566: sem contato e sem participante a prévia mostra a palavra do dicionário, nunca dígitos", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(
      d,
      entrada({
        body: "oi @99887766554433",
        remetente: null,
        mencoes: [{ name: null, phone: null, lid: "99887766554433" }],
      }),
    );
    const [,, preview] = d.marcarConversa.mock.calls[0]!;
    expect(preview).toBe("oi @Participante");
    expect(String(preview)).not.toMatch(/\d/);
  });

  it("#3566: sem menção a prévia continua byte a byte igual e nenhum contato é lido", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(d, entrada({ body: "bom dia a todos" }));
    expect(d.marcarConversa).toHaveBeenCalledWith(
      ORG,
      "v",
      "bom dia a todos",
      "2026-09-23T12:00:00.000Z",
      "inbound",
    );
    expect(d.rotulosDasMencoes).not.toHaveBeenCalled();
  });

  it("mídia anunciada sem URL entra, como na conversa individual", async () => {
    const d = db(ligado());
    await expect(
      gravarMensagemDeGrupo(d, entrada({ body: null, type: "image", mediaUrl: null, temMidia: true })),
    ).resolves.toBe("gravada");
  });

  it("I2: mensagem RECEBIDA reabre a conversa do grupo se ela estiver fechada, antes de carimbar", async () => {
    const d = db(ligado());
    await gravarMensagemDeGrupo(d, entrada());
    // #2729 — a mensagem que reabriu vai junto: ela recebe a revisão NOVA do
    // episódio e o episódio começa no instante dela (como na 1:1).
    expect(d.reabrirSeFechada).toHaveBeenCalledWith(ORG, "v", "m1", "2026-09-23T12:00:00.000Z");
    expect(d.reabrirSeFechada.mock.invocationCallOrder[0]).toBeLessThan(d.marcarConversa.mock.invocationCallOrder[0]!);
  });

  it("I2: mensagem enviada do celular e mensagem repetida NÃO reabrem", async () => {
    const eco = db(ligado());
    await gravarMensagemDeGrupo(eco, entrada({ direction: "outbound", remetente: null }));
    expect(eco.reabrirSeFechada).not.toHaveBeenCalled();
    const dup = db(ligado(), true);
    await gravarMensagemDeGrupo(dup, entrada());
    expect(dup.reabrirSeFechada).not.toHaveBeenCalled();
  });

  it("remetente fora do formato não derruba a mensagem: grava sem group_sender", async () => {
    const d = db(ligado());
    await expect(
      gravarMensagemDeGrupo(d, entrada({ remetente: { name: "M", phone: "lixo", lid: null } })),
    ).resolves.toBe("gravada");
    expect((d.inserirMensagem.mock.calls[0]![0]!.metadata as Record<string, unknown>).group_sender).toBeUndefined();
  });

  // ── #2729 — a chave POR GRUPO "Permitir que a IA responda neste grupo" ─────
  //
  // A régua é o `ia_responde` da linha do grupo. DESLIGADO (o default, e o
  // estado de quem nunca mexeu em nada) mantém o comportamento de sempre: o
  // grupo entra na inbox e a IA fica calada, sem evento nenhum pedido. Ligado,
  // a mensagem gravada pede o turno do agente — o MESMO evento
  // `ai_agent.dispatch_requested` da conversa individual, pelo mesmo consumidor
  // (`lib/agent-engine/edge/crm/drain.ts`), que é quem decide se o turno roda.
  it("#2729: grupo que libera a IA ganha o pedido de turno, depois do carimbo da conversa", async () => {
    const d = db(ligado({ iaResponde: true }));
    await expect(gravarMensagemDeGrupo(d, entrada())).resolves.toBe("gravada");
    expect(d.pedirDespachoDeIa).toHaveBeenCalledWith({
      organizationId: ORG,
      conversationId: "v",
      contactId: "c",
      channelSessionId: SESS,
      messageId: "m1",
    });
    // Depois do carimbo: o turno lê a conversa já com `last_inbound_at` novo.
    expect(d.pedirDespachoDeIa.mock.invocationCallOrder[0]).toBeGreaterThan(
      d.marcarConversa.mock.invocationCallOrder[0]!,
    );
  });

  it("#2729: padrão DESLIGADO — grupo ligado sem a chave não pede turno nenhum", async () => {
    const semChave = db(ligado());
    await gravarMensagemDeGrupo(semChave, entrada());
    expect(semChave.pedirDespachoDeIa).not.toHaveBeenCalled();

    const chaveDesligada = db(ligado({ iaResponde: false }));
    await gravarMensagemDeGrupo(chaveDesligada, entrada());
    expect(chaveDesligada.pedirDespachoDeIa).not.toHaveBeenCalled();

    // Linha gravada por uma versão anterior (coluna ainda nula): falha fechada.
    const nula = db({ id: "g1", subject: "A", contactId: "c", conversationId: "v", iaResponde: null } as never);
    await gravarMensagemDeGrupo(nula, entrada());
    expect(nula.pedirDespachoDeIa).not.toHaveBeenCalled();
  });

  it("#2729: eco do celular e mensagem repetida não pedem turno, mesmo com a chave ligada", async () => {
    const eco = db(ligado({ iaResponde: true }));
    await gravarMensagemDeGrupo(eco, entrada({ direction: "outbound", remetente: null }));
    expect(eco.pedirDespachoDeIa).not.toHaveBeenCalled();

    const dup = db(ligado({ iaResponde: true }), true);
    await gravarMensagemDeGrupo(dup, entrada());
    expect(dup.pedirDespachoDeIa).not.toHaveBeenCalled();
  });
});

/**
 * Banco de mentira para `criarIngestDeGrupoDb`: registra cada comando com os
 * filtros que ele citou, e deixa o teste decidir o que o INSERT devolve.
 */
function adminDeMentira(cfg: {
  insercao?: Record<string, { data: unknown; error: unknown }>;
  leitura?: Record<string, { data: unknown; error: unknown }>;
  /** Substitui o `rpc` fake — para provar que um `emit_event` recusado não derruba nada. */
  rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
}) {
  const comandos: Array<{
    tabela: string;
    op: string;
    linha?: unknown;
    filtros: Array<[string, unknown]>;
    limite?: number;
  }> = [];
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const from = (tabela: string) => {
    const cmd = {
      tabela,
      op: "select",
      linha: undefined as unknown,
      filtros: [] as Array<[string, unknown]>,
      limite: undefined as number | undefined,
    };
    comandos.push(cmd);
    const fim = async () => {
      if (cmd.op === "insert") return cfg.insercao?.[tabela] ?? { data: { id: `${tabela}-novo` }, error: null };
      const r = cfg.leitura?.[tabela] ?? { data: null, error: null };
      if (tabela !== "messages" || !Array.isArray(r.data)) return r;
      // Em `messages` o dublê casa o LID e respeita o `limit`, como o PostgREST:
      // um dublê que ignora o limite deixava passar a cota única de linhas, que
      // tirava o nome de quem foi marcado junto com alguém que escreve muito.
      const lid = cmd.filtros.find(([c]) => c === "metadata->group_sender->>lid")?.[1];
      const linhas = (r.data as Array<{ group_sender?: { lid?: unknown } }>).filter((l) =>
        lid === undefined ? true : Array.isArray(lid) ? lid.includes(l.group_sender?.lid) : l.group_sender?.lid === lid,
      );
      return { ...r, data: cmd.limite === undefined ? linhas : linhas.slice(0, cmd.limite) };
    };
    const q = {
      select: () => q,
      insert: (linha: unknown) => { cmd.op = "insert"; cmd.linha = linha; return q; },
      update: (linha: unknown) => { cmd.op = "update"; cmd.linha = linha; return q; },
      eq: (c: string, v: unknown) => { cmd.filtros.push([c, v]); return q; },
      in: (c: string, v: unknown) => { cmd.filtros.push([c, v]); return q; },
      is: (c: string, v: unknown) => { cmd.filtros.push([c, v]); return q; },
      gte: (c: string, v: unknown) => { cmd.filtros.push([`gte:${c}`, v]); return q; },
      order: (c: string, o: unknown) => { cmd.filtros.push([`order:${c}`, o]); return q; },
      limit: (n: number) => { cmd.limite = n; return q; },
      single: fim,
      maybeSingle: fim,
      then: (ok: (v: unknown) => unknown) => fim().then(ok),
    };
    return q;
  };
  const admin = {
    from,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      return cfg.rpc ? await cfg.rpc(fn, args) : { data: null, error: null };
    },
  };
  return { admin, comandos, rpcs };
}

const DUP = { data: null, error: { code: "23505", message: "duplicate key" } };

/**
 * #3566 — o rótulo da menção, pela régua do `group_sender`: `wa_lid` primeiro,
 * `phone_number` nas duas grafias do nono dígito depois, contato fundido fora.
 */
describe("criarIngestDeGrupoDb — rótulo das menções (#3566)", () => {
  it("resolve por wa_lid e por telefone (duas grafias), e deixa sem nome quem não achou", async () => {
    const { admin, comandos } = adminDeMentira({
      leitura: {
        contacts: {
          data: [
            // `name` vazio: o rótulo vem do `display_name` pela `nomeDoContato`.
            { name: null, display_name: "Maria Exemplo", phone_number: "+5511999990000", wa_lid: "75235009282237" },
            // Celular gravado SEM o nono dígito — a menção chegou COM ele.
            { name: "João", display_name: null, phone_number: "+553198966398", wa_lid: null },
          ],
          error: null,
        },
      },
    });
    const r = await criarIngestDeGrupoDb(admin as never).rotulosDasMencoes(ORG, [
      { lid: "75235009282237", phone: null, name: null },
      { lid: null, phone: "+5531998966398", name: null },
      { lid: "11111111111111", phone: null, name: null },
    ]);
    expect(r).toEqual([
      { lid: "75235009282237", phone: null, name: "Maria Exemplo" },
      { lid: null, phone: "+5531998966398", name: "João" },
      { lid: "11111111111111", phone: null, name: null },
    ]);
    const leituras = comandos.filter((c) => c.tabela === "contacts" && c.op === "select");
    expect(leituras.map((c) => c.filtros.find(([k]) => k === "wa_lid" || k === "phone_number"))).toEqual([
      ["wa_lid", ["75235009282237", "11111111111111"]],
      ["phone_number", ["+5531998966398", "+553198966398"]],
    ]);
    for (const c of leituras) {
      expect(c.filtros).toContainEqual(["organization_id", ORG]);
      // Contato fundido em outro não dá rótulo: quem aparece é o sobrevivente.
      expect(c.filtros).toContainEqual(["is_merged_into", null]);
    }
  });

  it("leitura que falha não derruba nada: a menção volta sem rótulo", async () => {
    const { admin } = adminDeMentira({ leitura: { contacts: { data: null, error: { message: "sem rede" } } } });
    await expect(
      criarIngestDeGrupoDb(admin as never).rotulosDasMencoes(ORG, [{ lid: "75235009282237", phone: null, name: null }]),
    ).resolves.toEqual([{ lid: "75235009282237", phone: null, name: null }]);
  });

  it("menção sem lid e sem telefone não paga leitura nenhuma", async () => {
    const { admin, comandos } = adminDeMentira({});
    await expect(
      criarIngestDeGrupoDb(admin as never).rotulosDasMencoes(ORG, [{ lid: null, phone: null, name: null }]),
    ).resolves.toEqual([{ lid: null, phone: null, name: null }]);
    expect(comandos).toEqual([]);
  });
});

/**
 * #6944 — quem não é contato do CRM, mas já escreveu NESTE grupo, é rotulado pelo
 * nome de perfil gravado no `group_sender` das mensagens dele.
 */
describe("criarIngestDeGrupoDb — nome já visto no grupo (#6944)", () => {
  it("contato vence; quem sobrou recebe o nome mais recente do grupo; '.' não serve de nome", async () => {
    const { admin, comandos } = adminDeMentira({
      leitura: {
        contacts: {
          data: [{ name: null, display_name: "Maria Exemplo", phone_number: null, wa_lid: "75235009282237" }],
          error: null,
        },
        messages: {
          data: [
            // Mais recente primeiro (`order sent_at desc`): o nome atual vence o antigo.
            { group_sender: { lid: "10000000000001", name: "Alan Novo", phone: "+5548999990001" } },
            { group_sender: { lid: "10000000000001", name: "Alan Antigo", phone: "+5548999990001" } },
            // Perfil só com pontuação: a menção fica com a palavra do dicionário.
            { group_sender: { lid: "20000000000002", name: ".", phone: "+5548999990002" } },
            // Fora do contrato: ignorado sem derrubar os outros.
            { group_sender: { lid: "x", name: "Torto", phone: null } },
          ],
          error: null,
        },
      },
    });
    const r = await criarIngestDeGrupoDb(admin as never).rotulosDasMencoes(
      ORG,
      [
        { lid: "75235009282237", phone: null, name: null },
        { lid: "10000000000001", phone: null, name: null },
        { lid: "20000000000002", phone: null, name: null },
        { lid: "30000000000003", phone: null, name: null },
      ],
      "conversa-g",
    );
    expect(r).toEqual([
      { lid: "75235009282237", phone: null, name: "Maria Exemplo" },
      // O telefone visto serve só para procurar o contato: não fica na menção.
      { lid: "10000000000001", phone: null, name: "Alan Novo" },
      { lid: "20000000000002", phone: null, name: null },
      { lid: "30000000000003", phone: null, name: null },
    ]);
    const leituras = comandos.filter((c) => c.tabela === "messages");
    // Uma leitura por quem SAIU sem nome dos contatos, e de uma linha só.
    expect(leituras.map((c) => c.filtros.find(([k]) => k === "metadata->group_sender->>lid")?.[1])).toEqual([
      "10000000000001",
      "20000000000002",
      "30000000000003",
    ]);
    const noventaDias = 90 * 24 * 60 * 60 * 1000;
    for (const c of leituras) {
      expect(c.limite).toBe(1);
      expect(c.filtros).toEqual(
        expect.arrayContaining([
          ["organization_id", ORG],
          ["conversation_id", "conversa-g"],
          ["direction", "inbound"],
          // `sent_at` é o que o índice da conversa cobre: `(conversation_id, sent_at DESC)`.
          ["order:sent_at", { ascending: false }],
        ]),
      );
      const desde = c.filtros.find(([k]) => k === "gte:sent_at")?.[1];
      expect(Math.abs(Date.now() - noventaDias - Date.parse(String(desde)))).toBeLessThan(60_000);
    }
  });

  it("contato do CRM salvo só com o telefone vence o nome de perfil, pelo telefone de quem escreveu", async () => {
    const { admin } = adminDeMentira({
      leitura: {
        contacts: {
          data: [{ name: "João do CRM", display_name: null, phone_number: "+5548999990001", wa_lid: null }],
          error: null,
        },
        messages: {
          data: [{ group_sender: { lid: "10000000000001", name: "Jão perfil", phone: "+5548999990001" } }],
          error: null,
        },
      },
    });
    const r = await criarIngestDeGrupoDb(admin as never).rotulosDasMencoes(
      ORG,
      [{ lid: "10000000000001", phone: null, name: null }],
      "conversa-g",
    );
    expect(r).toEqual([{ lid: "10000000000001", phone: null, name: "João do CRM" }]);
  });

  it("perfil \".\" na mensagem mais recente: o telefone dela ainda acha o contato do CRM", async () => {
    const { admin } = adminDeMentira({
      leitura: {
        contacts: {
          data: [{ name: "João do CRM", display_name: null, phone_number: "+5548999990001", wa_lid: null }],
          error: null,
        },
        messages: {
          data: [{ group_sender: { lid: "10000000000001", name: ".", phone: "+5548999990001" } }],
          error: null,
        },
      },
    });
    const r = await criarIngestDeGrupoDb(admin as never).rotulosDasMencoes(
      ORG,
      [{ lid: "10000000000001", phone: null, name: null }],
      "conversa-g",
    );
    expect(r).toEqual([{ lid: "10000000000001", phone: null, name: "João do CRM" }]);
  });

  it("a mais recente de CADA mencionado: quem escreve muito não tira o nome do outro", async () => {
    const falante = Array.from({ length: 250 }, () => ({
      group_sender: { lid: "10000000000001", name: "Ana Falante", phone: null },
    }));
    const { admin } = adminDeMentira({
      leitura: {
        messages: {
          // As 250 da Ana são mais recentes que a única do Bruno.
          data: [...falante, { group_sender: { lid: "20000000000002", name: "Bruno Quieto", phone: null } }],
          error: null,
        },
      },
    });
    const r = await criarIngestDeGrupoDb(admin as never).rotulosDasMencoes(
      ORG,
      [
        { lid: "10000000000001", phone: null, name: null },
        { lid: "20000000000002", phone: null, name: null },
      ],
      "conversa-g",
    );
    expect(r).toEqual([
      { lid: "10000000000001", phone: null, name: "Ana Falante" },
      { lid: "20000000000002", phone: null, name: "Bruno Quieto" },
    ]);
  });

  it("sem conversa, ou com todos já rotulados, não lê mensagem nenhuma", async () => {
    const semConversa = adminDeMentira({});
    await criarIngestDeGrupoDb(semConversa.admin as never).rotulosDasMencoes(ORG, [
      { lid: "10000000000001", phone: null, name: null },
    ]);
    expect(semConversa.comandos.some((c) => c.tabela === "messages")).toBe(false);

    const todos = adminDeMentira({
      leitura: {
        contacts: {
          data: [{ name: "Ana", display_name: null, phone_number: null, wa_lid: "10000000000001" }],
          error: null,
        },
      },
    });
    await criarIngestDeGrupoDb(todos.admin as never).rotulosDasMencoes(
      ORG,
      [{ lid: "10000000000001", phone: null, name: null }],
      "conversa-g",
    );
    expect(todos.comandos.some((c) => c.tabela === "messages")).toBe(false);
  });

  it("leitura das mensagens que falha não derruba nada: a menção volta como estava", async () => {
    const { admin } = adminDeMentira({
      leitura: { messages: { data: null, error: { message: "sem rede" } } },
    });
    await expect(
      criarIngestDeGrupoDb(admin as never).rotulosDasMencoes(
        ORG,
        [{ lid: "10000000000001", phone: null, name: null }],
        "conversa-g",
      ),
    ).resolves.toEqual([{ lid: "10000000000001", phone: null, name: null }]);
  });
});

describe("criarIngestDeGrupoDb — dois webhooks do mesmo grupo novo terminam num contato só", () => {
  it("contato: 23505 no INSERT relê o contato do grupo que o outro webhook criou", async () => {
    const { admin, comandos } = adminDeMentira({
      insercao: { contacts: DUP },
      leitura: { contacts: { data: { id: "contato-do-outro" }, error: null } },
    });
    const id = await criarIngestDeGrupoDb(admin as never).criarContatoDoGrupo(ORG, "1@g.us", "Grupo A");
    expect(id).toBe("contato-do-outro");
    const releitura = comandos.find((c) => c.tabela === "contacts" && c.op === "select")!;
    expect(releitura.filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["kind", "whatsapp_group"],
        ["source_metadata->>group_chat_id", "1@g.us"],
      ]),
    );
  });

  it("contato: erro que não é 23505 sobe, e 23505 sem linha para reler também", async () => {
    const outro = adminDeMentira({ insercao: { contacts: { data: null, error: { code: "42501", message: "x" } } } });
    await expect(criarIngestDeGrupoDb(outro.admin as never).criarContatoDoGrupo(ORG, "1@g.us", null)).rejects.toBeTruthy();
    const vazio = adminDeMentira({ insercao: { contacts: DUP } });
    await expect(criarIngestDeGrupoDb(vazio.admin as never).criarContatoDoGrupo(ORG, "1@g.us", null)).rejects.toBeTruthy();
  });

  it("contato novo nasce como grupo, sem telefone, com o nome do grupo", async () => {
    const { admin, comandos } = adminDeMentira({});
    await criarIngestDeGrupoDb(admin as never).criarContatoDoGrupo(ORG, "1@g.us", null);
    expect(comandos[0]!.linha).toMatchObject({
      organization_id: ORG, kind: "whatsapp_group", source_metadata: { group_chat_id: "1@g.us" },
    });
    expect((comandos[0]!.linha as Record<string, unknown>).phone_number).toBeUndefined();
  });

  it("conversa: 23505 no INSERT relê a conversa do grupo pelo mesmo quarteto do unique", async () => {
    const { admin, comandos } = adminDeMentira({
      insercao: { conversations: DUP },
      leitura: { conversations: { data: { id: "conversa-do-outro" }, error: null } },
    });
    const id = await criarIngestDeGrupoDb(admin as never).criarConversaDoGrupo(ORG, SESS, "c1", "1@g.us", "2026-09-23T12:00:00.000Z");
    expect(id).toBe("conversa-do-outro");
    const releitura = comandos.find((c) => c.tabela === "conversations" && c.op === "select")!;
    expect(releitura.filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["contact_id", "c1"],
        ["channel_session_id", SESS],
        ["group_chat_id", "1@g.us"],
      ]),
    );
  });

  it("grupoLigado só enxerga grupo LIGADO da organização e do número", async () => {
    const { admin, comandos } = adminDeMentira({});
    await expect(criarIngestDeGrupoDb(admin as never).grupoLigado(ORG, SESS, "1@g.us")).resolves.toBeNull();
    expect(comandos[0]!.filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["channel_session_id", SESS],
        ["group_chat_id", "1@g.us"],
        ["enabled", true],
      ]),
    );
  });

  it("mensagem com mídia pede a persistência, pelo mesmo evento da conversa individual", async () => {
    const { admin, rpcs } = adminDeMentira({ insercao: { messages: { data: { id: "m1" }, error: null } } });
    const r = await criarIngestDeGrupoDb(admin as never).inserirMensagem({
      organization_id: ORG, conversation_id: "v", media_url: "https://x/y.jpg",
    });
    expect(r).toMatchObject({ status: "ok", messageId: "m1" });
    expect(rpcs.find((c) => c.fn === "emit_event")?.args).toMatchObject({
      p_event_type: "media.persist_requested", p_entity_id: "m1", p_organization_id: ORG,
    });
  });

  it("mensagem duplicada não pede persistência de mídia de novo", async () => {
    const { admin, rpcs } = adminDeMentira({ insercao: { messages: DUP } });
    const r = await criarIngestDeGrupoDb(admin as never).inserirMensagem({
      organization_id: ORG, conversation_id: "v", media_url: "https://x/y.jpg",
    });
    expect(r).toEqual({ status: "duplicada", messageId: null });
    expect(rpcs).toHaveLength(0);
  });

  it("I2: reabrir só alcança conversa DE GRUPO, fechada, da própria organização", async () => {
    const { admin, comandos } = adminDeMentira({});
    await criarIngestDeGrupoDb(admin as never).reabrirSeFechada(ORG, "v");
    expect(comandos).toHaveLength(1);
    expect(comandos[0]).toMatchObject({ tabela: "conversations", op: "update", linha: expect.objectContaining({ status: "open" }) });
    expect(comandos[0]!.filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["id", "v"],
        ["is_group", true],
        ["status", ["closed", "resolved", "archived"]],
      ]),
    );
  });

  // ── #2729 — o episódio de serviço da conversa de grupo ────────────────────
  it("#2729: a conversa de grupo nasce com service_started_at (sem ele toda enviada sai do histórico)", async () => {
    const { admin, comandos } = adminDeMentira({});
    await criarIngestDeGrupoDb(admin as never).criarConversaDoGrupo(
      ORG,
      SESS,
      "c1",
      "1@g.us",
      "2026-09-23T12:00:00.000Z",
    );
    expect(comandos[0]!.linha).toMatchObject({
      is_group: true,
      service_started_at: "2026-09-23T12:00:00.000Z",
    });
  });

  it("#2729: reabrir carimba a recebida com a revisão NOVA e datar o episódio nela", async () => {
    const { admin, comandos } = adminDeMentira({
      leitura: { conversations: { data: { service_revision: 7 }, error: null } },
    });
    await criarIngestDeGrupoDb(admin as never).reabrirSeFechada(
      ORG,
      "v",
      "m1",
      "2026-09-23T12:00:00.000Z",
    );
    expect(comandos[0]!.linha).toMatchObject({
      status: "open",
      service_started_at: "2026-09-23T12:00:00.000Z",
    });
    const carimbo = comandos.find((c) => c.tabela === "messages")!;
    expect(carimbo.linha).toEqual({ service_revision: 7 });
    expect(carimbo.filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["conversation_id", "v"],
        ["id", "m1"],
        ["direction", "inbound"],
        ["service_revision", null],
      ]),
    );
  });

  it("#2729: conversa que NÃO estava fechada não carimba mensagem nenhuma", async () => {
    const { admin, comandos } = adminDeMentira({
      leitura: { conversations: { data: null, error: null } },
    });
    await criarIngestDeGrupoDb(admin as never).reabrirSeFechada(ORG, "v", "m1", "2026-09-23T12:00:00.000Z");
    expect(comandos.filter((c) => c.tabela === "messages")).toHaveLength(0);
  });

  it("carimbo da conversa passa pela função compartilhada (fn_mark_conversation_message)", async () => {
    const { admin, rpcs } = adminDeMentira({});
    await criarIngestDeGrupoDb(admin as never).marcarConversa(ORG, "v", "oi", "2026-09-23T12:00:00.000Z", "outbound");
    expect(rpcs[0]).toMatchObject({
      fn: "fn_mark_conversation_message",
      args: { p_conv: "v", p_direction: "outbound", p_preview: "oi", p_at: "2026-09-23T12:00:00.000Z" },
    });
  });

  // ── #2729 — a chave da IA vem LIDA da linha do grupo, junto com o resto ───
  it("#2729: grupoLigado devolve a chave da IA (e a coluna entra no SELECT)", async () => {
    const { admin, comandos } = adminDeMentira({
      leitura: { channel_session_groups: { data: { id: "g1", subject: "A", contact_id: "c", conversation_id: "v", ia_responde: true }, error: null } },
    });
    await expect(criarIngestDeGrupoDb(admin as never).grupoLigado(ORG, SESS, "1@g.us")).resolves.toEqual({
      id: "g1",
      subject: "A",
      contactId: "c",
      conversationId: "v",
      iaResponde: true,
    });
    expect(comandos[0]!.filtros).toEqual(expect.arrayContaining([["enabled", true]]));
  });

  it("#2729: o pedido de turno é o MESMO evento da conversa individual, e falha para dentro", async () => {
    const ok = adminDeMentira({});
    await criarIngestDeGrupoDb(ok.admin as never).pedirDespachoDeIa({
      organizationId: ORG,
      conversationId: "v",
      contactId: "c",
      channelSessionId: SESS,
      messageId: "m1",
    });
    expect(ok.rpcs[0]).toMatchObject({
      fn: "emit_event",
      args: {
        p_event_type: "ai_agent.dispatch_requested",
        p_entity_kind: "message",
        p_entity_id: "m1",
        p_organization_id: ORG,
        p_payload: {
          organization_id: ORG,
          conversation_id: "v",
          contact_id: "c",
          channel_session_id: SESS,
          inbound_message_id: "m1",
        },
      },
    });

    // Recusado pelo banco: a mensagem JÁ está gravada, então é log e nada mais.
    // Um throw aqui viraria 500 para o provedor, que reenviaria tudo.
    const aviso = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const recusado = adminDeMentira({
      rpc: async () => ({ data: null, error: { message: "permission denied" } }),
    });
    await expect(
      criarIngestDeGrupoDb(recusado.admin as never).pedirDespachoDeIa({
        organizationId: ORG,
        conversationId: "v",
        contactId: "c",
        channelSessionId: SESS,
        messageId: "m1",
      }),
    ).resolves.toBeUndefined();
    expect(aviso).toHaveBeenCalled();
    aviso.mockRestore();
  });
});

// ── #5849 — "Ligar grupos novos automaticamente" (chave por NÚMERO) ─────────

describe("gravarMensagemDeGrupo — a chave do número (#5849)", () => {
  it("PADRÃO DESLIGADO: sem linha ligada e sem a chave, a mensagem é descartada como sempre foi", async () => {
    const d = db(null, false, "m1", null);
    await expect(gravarMensagemDeGrupo(d, entrada())).resolves.toBe("grupo_desligado");
    expect(d.ligarGrupoNovo).toHaveBeenCalledWith(ORG, SESS, "1@g.us");
    expect(d.inserirMensagem).not.toHaveBeenCalled();
    expect(d.criarContatoDoGrupo).not.toHaveBeenCalled();
  });

  it("LIGADA: o grupo novo entra já ligado, a mensagem entra e a IA continua calada", async () => {
    const d = db(null, false, "m1", aberto({ id: "g-novo", subject: null, contactId: null, conversationId: null }));
    await expect(gravarMensagemDeGrupo(d, entrada())).resolves.toBe("gravada");
    expect(d.criarContatoDoGrupo).toHaveBeenCalledWith(ORG, "1@g.us", null);
    expect(d.criarConversaDoGrupo).toHaveBeenCalled();
    expect(d.vincular).toHaveBeenCalledWith(ORG, "g-novo", "contato-g", "conversa-g");
    expect(d.inserirMensagem).toHaveBeenCalledTimes(1);
    // A chave do número NÃO liga a IA do grupo: são duas decisões (#2729).
    expect(d.pedirDespachoDeIa).not.toHaveBeenCalled();
  });

  it("LIGADA: o gancho do acervo é chamado UMA vez, com o grupo que a chave abriu", async () => {
    const d = db(null, false, "m1", aberto({ id: "g-novo", contactId: "c", conversationId: "v" }));
    const aoAbrirGrupoNovo = vi.fn(async () => {});
    await gravarMensagemDeGrupo(d, entrada(), { aoAbrirGrupoNovo });
    expect(aoAbrirGrupoNovo).toHaveBeenCalledTimes(1);
    expect(aoAbrirGrupoNovo).toHaveBeenCalledWith("g-novo");
  });

  it("LIGADA: na rajada, a entrega que caiu no 23505 grava a mensagem mas NÃO repete o acervo", async () => {
    const d = db(null, false, "m1", { ...aberto({ id: "g-novo", contactId: "c", conversationId: "v" }), criadaAgora: false });
    const aoAbrirGrupoNovo = vi.fn(async () => {});
    await expect(gravarMensagemDeGrupo(d, entrada(), { aoAbrirGrupoNovo })).resolves.toBe("gravada");
    expect(aoAbrirGrupoNovo).not.toHaveBeenCalled();
  });

  it("LIGADA: grupo que o operador já tinha DESLIGADO não é religado pela chave", async () => {
    // `ligarGrupoNovo` devolve null quando a linha desligada já existe: a
    // decisão do operador vence, e a mensagem é descartada.
    const d = db(null, false, "m1", null);
    await expect(gravarMensagemDeGrupo(d, entrada())).resolves.toBe("grupo_desligado");
    expect(d.inserirMensagem).not.toHaveBeenCalled();
  });

  it("grupo JÁ ligado não passa pela chave nem pelo acervo, e mensagem repetida não duplica", async () => {
    const d = db(ligado(), true);
    const aoAbrirGrupoNovo = vi.fn(async () => {});
    await expect(gravarMensagemDeGrupo(d, entrada(), { aoAbrirGrupoNovo })).resolves.toBe("duplicada");
    expect(d.ligarGrupoNovo).not.toHaveBeenCalled();
    expect(aoAbrirGrupoNovo).not.toHaveBeenCalled();
    expect(d.inserirMensagem).toHaveBeenCalledTimes(1);
  });

  it("gancho do acervo que falha NÃO derruba a mensagem que já entrou", async () => {
    const d = db(null, false, "m1", aberto({ id: "g-novo", contactId: "c", conversationId: "v" }));
    await expect(
      gravarMensagemDeGrupo(d, entrada(), {
        aoAbrirGrupoNovo: async () => {
          throw new Error("canal_messages_500");
        },
      }),
    ).resolves.toBe("gravada");
  });

  it("mensagem do ACERVO: leva a chave do histórico, não reabre, não carimba e não pede turno", async () => {
    const d = db(ligado({ iaResponde: true }));
    await gravarMensagemDeGrupo(d, entrada({ historicoImportado: true }));
    const row = d.inserirMensagem.mock.calls[0]![0] as { metadata: Record<string, unknown> };
    // A chave que a 0760 lê no banco (texto 'true', não booleano).
    expect(row.metadata.historico_importado).toBe("true");
    expect(d.reabrirSeFechada).not.toHaveBeenCalled();
    expect(d.marcarConversa).not.toHaveBeenCalled();
    expect(d.pedirDespachoDeIa).not.toHaveBeenCalled();
  });

  it("CONTROLE: a mensagem ao vivo continua carimbando, reabrindo e pedindo turno quando a IA está liberada", async () => {
    const d = db(ligado({ iaResponde: true }));
    await gravarMensagemDeGrupo(d, entrada());
    const row = d.inserirMensagem.mock.calls[0]![0] as { metadata: Record<string, unknown> };
    expect(row.metadata.historico_importado).toBeUndefined();
    expect(d.reabrirSeFechada).toHaveBeenCalled();
    expect(d.marcarConversa).toHaveBeenCalled();
    expect(d.pedirDespachoDeIa).toHaveBeenCalled();
  });
});

describe("criarIngestDeGrupoDb — ligarGrupoNovo (#5849)", () => {
  it("chave DESLIGADA (metadata sem a chave): não escreve nada", async () => {
    const { admin, comandos } = adminDeMentira({ leitura: { channel_sessions: { data: { metadata: {} }, error: null } } });
    const audit = vi.fn(async () => {});
    await expect(criarIngestDeGrupoDb(admin as never, { audit }).ligarGrupoNovo!(ORG, SESS, "1@g.us")).resolves.toBeNull();
    expect(comandos.filter((c) => c.op === "insert")).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("metadata ausente é o mesmo que desligada", async () => {
    const { admin } = adminDeMentira({ leitura: { channel_sessions: { data: { metadata: null }, error: null } } });
    await expect(criarIngestDeGrupoDb(admin as never).ligarGrupoNovo!(ORG, SESS, "1@g.us")).resolves.toBeNull();
  });

  it("chave LIGADA: cria a linha com enabled=true e enabled_by_user_id nulo (ação do sistema)", async () => {
    const { admin, comandos } = adminDeMentira({
      leitura: {
        channel_sessions: { data: { metadata: { ligar_grupos_novos: true } }, error: null },
        channel_session_groups: {
          data: { id: "g-novo", subject: null, contact_id: null, conversation_id: null, ia_responde: false },
          error: null,
        },
      },
    });
    const audit = vi.fn(async () => {});
    const r = await criarIngestDeGrupoDb(admin as never, { audit }).ligarGrupoNovo!(ORG, SESS, "1@g.us");
    expect(r).toEqual({ id: "g-novo", subject: null, contactId: null, conversationId: null, iaResponde: false, criadaAgora: true });
    const insercao = comandos.find((c) => c.tabela === "channel_session_groups" && c.op === "insert")!;
    expect(insercao.linha).toMatchObject({
      organization_id: ORG,
      channel_session_id: SESS,
      group_chat_id: "1@g.us",
      enabled: true,
      enabled_by_user_id: null,
    });
    // Não liga a IA junto (#2729): a coluna nem é tocada na criação.
    expect((insercao.linha as Record<string, unknown>).ia_responde).toBeUndefined();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.group_enabled",
        actorUserId: null,
        organizationId: ORG,
        resourceId: "g-novo",
        metadata: expect.objectContaining({ origem: "ligar_grupos_novos", group_chat_id: "1@g.us" }),
      }),
    );
  });

  it("linha DESLIGADA que já existia (23505) não é religada: relê só o que está LIGADO e devolve null", async () => {
    const { admin, comandos } = adminDeMentira({
      leitura: {
        channel_sessions: { data: { metadata: { ligar_grupos_novos: true } }, error: null },
        // A releitura filtra `enabled = true` e não acha a linha desligada.
        channel_session_groups: { data: null, error: null },
      },
      insercao: { channel_session_groups: DUP },
    });
    const audit = vi.fn(async () => {});
    await expect(criarIngestDeGrupoDb(admin as never, { audit }).ligarGrupoNovo!(ORG, SESS, "1@g.us")).resolves.toBeNull();
    const releitura = comandos.find((c) => c.tabela === "channel_session_groups" && c.op === "select")!;
    expect(releitura.filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["channel_session_id", SESS],
        ["group_chat_id", "1@g.us"],
        ["enabled", true],
      ]),
    );
    expect(audit).not.toHaveBeenCalled();
  });

  it("erro de banco ao ler a chave não sobe: devolve null e a mensagem é descartada", async () => {
    const { admin } = adminDeMentira({
      leitura: { channel_sessions: { data: null, error: { code: "42501", message: "sem permissão" } } },
    });
    await expect(criarIngestDeGrupoDb(admin as never).ligarGrupoNovo!(ORG, SESS, "1@g.us")).resolves.toBeNull();
  });
});

/**
 * #2103 — a conversa do grupo LIGADO nasce no "ligar", não na primeira
 * mensagem. A régua é a mesma dos testes acima (contato + conversa do grupo +
 * vínculo na linha); o que muda é QUANDO ela roda.
 */
describe("garantirConversaDoGrupo (#2103)", () => {
  it("grupo ligado sem contato/conversa: cria os dois e vincula na linha", async () => {
    const d = db(ligado({ subject: "Cliente A", contactId: null, conversationId: null }));
    await expect(
      garantirConversaDoGrupo(d, {
        organizationId: ORG,
        channelSessionId: SESS,
        groupChatId: "1@g.us",
        quando: "2026-12-13T12:00:00.000Z",
      }),
    ).resolves.toEqual({ contactId: "contato-g", conversationId: "conversa-g" });
    expect(d.criarContatoDoGrupo).toHaveBeenCalledWith(ORG, "1@g.us", "Cliente A");
    // O episódio começa no gesto de ligar — não no `now()` de quem chama.
    expect(d.criarConversaDoGrupo).toHaveBeenCalledWith(ORG, SESS, "contato-g", "1@g.us", "2026-12-13T12:00:00.000Z");
    expect(d.vincular).toHaveBeenCalledWith(ORG, "g1", "contato-g", "conversa-g");
  });

  it("ligar o MESMO grupo de novo (linha já vinculada) não cria segunda linha", async () => {
    const d = db(ligado());
    const e = { organizationId: ORG, channelSessionId: SESS, groupChatId: "1@g.us", quando: "2026-12-13T12:00:00.000Z" };
    await expect(garantirConversaDoGrupo(d, e)).resolves.toEqual({ contactId: "c", conversationId: "v" });
    await expect(garantirConversaDoGrupo(d, e)).resolves.toEqual({ contactId: "c", conversationId: "v" });
    expect(d.criarContatoDoGrupo).not.toHaveBeenCalled();
    expect(d.criarConversaDoGrupo).not.toHaveBeenCalled();
    expect(d.vincular).not.toHaveBeenCalled();
  });

  it("grupo DESLIGADO: não cria nada (só os escolhidos entram na inbox)", async () => {
    const d = db(null);
    await expect(
      garantirConversaDoGrupo(d, {
        organizationId: ORG,
        channelSessionId: SESS,
        groupChatId: "1@g.us",
        quando: "2026-12-13T12:00:00.000Z",
      }),
    ).resolves.toBeNull();
    expect(d.criarContatoDoGrupo).not.toHaveBeenCalled();
    expect(d.criarConversaDoGrupo).not.toHaveBeenCalled();
  });

  it("a leitura é da organização e do número de quem chamou (isolamento)", async () => {
    const d = db(ligado({ contactId: null, conversationId: null }));
    await garantirConversaDoGrupo(d, {
      organizationId: ORG,
      channelSessionId: SESS,
      groupChatId: "1@g.us",
      quando: "2026-12-13T12:00:00.000Z",
    });
    expect(d.grupoLigado).toHaveBeenCalledWith(ORG, SESS, "1@g.us");
    expect(d.criarConversaDoGrupo.mock.calls[0]![0]).toBe(ORG);
    expect(d.criarConversaDoGrupo.mock.calls[0]![1]).toBe(SESS);
  });
});
