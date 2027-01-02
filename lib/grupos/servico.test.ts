// lib/grupos/servico.test.ts
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";
import { logger } from "@/lib/logger";

import {
  alternarGrupo,
  criarDepsDeGrupos,
  definirControleDeEntradaPorApi,
  definirIaDoGrupo,
  definirLigarGruposNovos,
  GrupoError,
  liberarLeituraDeGrupos,
  listarGruposComCausa,
  listarGruposDoNumero,
  type DepsDeGrupos,
} from "./servico";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESS = "22222222-2222-4222-8222-222222222222";
const G1 = "1@g.us";
const G2 = "2@g.us";
const G3_ORFAO = "3@g.us"; // ligado no banco, mas fora da resposta fixa de listGroups (G1/G2)

function deps(
  opts: {
    ligados?: string[];
    capability?: "full" | "none";
    confirma?: boolean;
    /** Grupos com a chave da IA ligada (`ia_responde = true`). */
    iaLiberado?: string[];
    /** O que o transporte devolve em `listGroups` (default: G1 e G2). */
    lista?: Array<{ chatId: string; subject: string | null }>;
    /** O filtro lido da sessão; `undefined` = canal sem leitura de filtro. */
    filtro?: { ignoreGroups: boolean; storeEnabled: boolean } | null;
    /** `false` = a gravação da liberação no CRM falha. */
    registraLiberacao?: boolean;
    /** `true` = a conexão não existe na organização (outra org / id de outro). */
    sessaoDeOutraOrg?: boolean;
    /** #5849 — o `metadata` da conexão (as chaves de tela que moram nele). */
    metadata?: Record<string, unknown>;
    /** #5849 — `false` = a chave de grupos novos não fica gravada no CRM. */
    registraLigarNovos?: boolean;
    /** #6346 — `false` = o interruptor de controle de entrada por API não fica gravado. */
    registraControlePorApi?: boolean;
    /** #5849 — ausente = dependência não injetada (o caminho não chama o acervo). */
    acervo?: { gravadas: number; repetidas: number; truncado: boolean; erro: string | null };
  } = {},
) {
  const linhas = new Map<
    string,
    {
      group_chat_id: string;
      subject: string | null;
      enabled: boolean;
      enabled_at: string | null;
      ia_responde: boolean;
    }
  >();
  for (const g of opts.ligados ?? []) {
    linhas.set(g, {
      group_chat_id: g,
      subject: null,
      enabled: true,
      enabled_at: "2026-09-23T00:00:00.000Z",
      ia_responde: (opts.iaLiberado ?? []).includes(g),
    });
  }
  const d: DepsDeGrupos & {
    setGroupIntake: ReturnType<typeof vi.fn>;
    audit: ReturnType<typeof vi.fn>;
    db: DepsDeGrupos["db"] & {
      registrarLeituraLiberada: ReturnType<typeof vi.fn>;
      limparLeituraLiberada: ReturnType<typeof vi.fn>;
    };
  } = {
    db: {
      lerSessao: vi.fn(async () =>
        opts.sessaoDeOutraOrg
          ? null
          : {
              provider: DEFAULT_CHANNEL_PROVIDER,
              sessionRef: "s1",
              groupsCapability: opts.capability ?? "full",
              metadata: opts.metadata ?? {},
            },
      ),
      listarLinhas: vi.fn(async () => [...linhas.values()]),
      contarLigados: vi.fn(async () => [...linhas.values()].filter((l) => l.enabled).length),
      gravarLinha: vi.fn(async (_o, _s, row) => {
        // Como no banco: linha NOVA nasce com a chave da IA no default
        // (desligada); upsert de linha existente não toca nela.
        const anterior = linhas.get(row.group_chat_id);
        linhas.set(row.group_chat_id, { ...row, ia_responde: anterior?.ia_responde ?? false });
        return { id: "row-" + row.group_chat_id };
      }),
      definirIa: vi.fn(async (_o, _s, chatId, valor) => {
        const l = linhas.get(chatId);
        // Mesma régua do banco: a atualização só alcança linha LIGADA. Grupo
        // sem linha (nunca ligado) ou desligado → null.
        if (!l || !l.enabled) return null;
        linhas.set(chatId, { ...l, ia_responde: valor });
        return { id: "row-" + chatId };
      }),
      registrarLeituraLiberada: vi.fn(async () => opts.registraLiberacao ?? true),
      limparLeituraLiberada: vi.fn(async () => true),
      registrarLigarGruposNovos: vi.fn(async () => opts.registraLigarNovos ?? true),
      registrarControleDeEntradaPorApi: vi.fn(async () => opts.registraControlePorApi ?? true),
    },
    listGroups: vi.fn(async () =>
      opts.lista ?? [
        { chatId: G1, subject: "Cliente A" },
        { chatId: G2, subject: "Família" },
      ],
    ),
    ...(opts.filtro !== undefined
      ? { lerFiltroDeGrupos: vi.fn(async () => opts.filtro ?? null) }
      : {}),
    setGroupIntake: vi.fn(async () => opts.confirma ?? true),
    // #2103 — a conversa do grupo nasce no "ligar". O dublê só registra a
    // chamada: a criação de verdade (contato + conversa, idempotente) é da
    // `garantirConversaDoGrupo` do ingest, testada lá.
    garantirConversaDoGrupo: vi.fn(async () => ({ contactId: "c1", conversationId: "cv1" })),
    ...(opts.acervo ? { trazerAcervoDoGrupo: vi.fn(async () => opts.acervo!) } : {}),
    audit: vi.fn(async () => {}),
    agora: () => new Date("2026-09-23T12:00:00.000Z"),
  };
  return d;
}
const base = { organizationId: ORG, channelSessionId: SESS, subject: "Cliente A", actorUserId: "u1", requestId: "r1" };

describe("listarGruposDoNumero", () => {
  it("junta a lista do WhatsApp com o estado gravado; o padrão é desligado", async () => {
    const r = await listarGruposDoNumero(deps({ ligados: [G1] }), { organizationId: ORG, channelSessionId: SESS });
    expect(r).toEqual([
      { chatId: G1, subject: "Cliente A", enabled: true, enabledAt: "2026-09-23T00:00:00.000Z", presente: true, iaResponde: false },
      { chatId: G2, subject: "Família", enabled: false, enabledAt: null, presente: true, iaResponde: false },
    ]);
  });
  it("#2729: a chave da IA vem junto de cada grupo, e o padrão é DESLIGADO", async () => {
    const r = await listarGruposDoNumero(deps({ ligados: [G1], iaLiberado: [G1] }), {
      organizationId: ORG,
      channelSessionId: SESS,
    });
    expect(r.map((g) => [g.chatId, g.iaResponde])).toEqual([
      [G1, true],
      [G2, false],
    ]);
  });
  it("canal sem capacidade de grupos é recusado", async () => {
    await expect(listarGruposDoNumero(deps({ capability: "none" }), { organizationId: ORG, channelSessionId: SESS }))
      .rejects.toMatchObject({ code: "canal_sem_grupos" });
  });
  it("grupo ligado que o número já deixou continua na lista, marcado presente=false, para poder ser desligado", async () => {
    const r = await listarGruposDoNumero(deps({ ligados: [G1, G3_ORFAO] }), {
      organizationId: ORG,
      channelSessionId: SESS,
    });
    expect(r).toContainEqual({
      chatId: G3_ORFAO,
      subject: null,
      enabled: true,
      enabledAt: "2026-09-23T00:00:00.000Z",
      presente: false,
      iaResponde: false,
    });
  });
  it("grupo DESLIGADO que o número já deixou não aparece — não há nada para desligar", async () => {
    // deps() só devolve G1/G2 no listGroups; um G3 desligado e nunca ligado não
    // aparece no `listarLinhas` também (nenhuma linha foi criada), então este
    // caso é o default: nada extra na lista além de G1/G2.
    const r = await listarGruposDoNumero(deps(), { organizationId: ORG, channelSessionId: SESS });
    expect(r).toHaveLength(2);
  });
});

describe("listarGruposComCausa (#5365)", () => {
  it("lista vazia + ignore.groups ligado declara a causa e o caminho do conserto", async () => {
    const d = deps({ lista: [], filtro: { ignoreGroups: true, storeEnabled: true } });
    const r = await listarGruposComCausa(d, { organizationId: ORG, channelSessionId: SESS });
    expect(r.grupos).toEqual([]);
    expect(r.causa).toMatchObject({
      codigo: "ignore_groups_ligado",
      doc: expect.stringContaining("docs/grupos-vazio-ignore-groups.md"),
    });
    // A conclusão NÃO pode ser "o número não está em grupo nenhum".
    expect(r.causa?.mensagem).toMatch(/ignore\.groups/);
    expect(r.causa?.mensagem).not.toMatch(/não está em nenhum grupo/i);
    expect(r.causa?.passos.length).toBeGreaterThan(0);
    expect(vi.mocked(d.lerFiltroDeGrupos!)).toHaveBeenCalledWith(expect.anything(), "s1");
  });

  it("lista vazia com o filtro DESLIGADO não declara causa — o vazio é do número", async () => {
    const r = await listarGruposComCausa(deps({ lista: [], filtro: { ignoreGroups: false, storeEnabled: true } }), {
      organizationId: ORG,
      channelSessionId: SESS,
    });
    expect(r).toEqual({ grupos: [], causa: null, ligarGruposNovos: false, controleDeEntradaPorApi: false });
  });

  /**
   * Ponto 1 do mantenedor no #5442: `ignore.groups = true` é o estado PADRÃO de
   * toda sessão (é como ela nasce, e é para onde ela volta enquanto nenhum grupo
   * está ligado — `sincronizar-filtro.ts`). Declarar causa só com ele ligado
   * fazia um número que realmente não está em grupo nenhum ver "não é que o
   * número não esteja em grupo nenhum": a mesma afirmação sem medição, no
   * sentido oposto. O fator que a issue isola é o ACERVO (`store.enabled`), e
   * por isso a causa só aparece com os DOIS ligados.
   */
  it("filtro ligado com o ACERVO desligado não declara causa — o gatilho é ignoreGroups + storeEnabled", async () => {
    const r = await listarGruposComCausa(
      deps({ lista: [], filtro: { ignoreGroups: true, storeEnabled: false } }),
      { organizationId: ORG, channelSessionId: SESS },
    );
    expect(r).toEqual({ grupos: [], causa: null, ligarGruposNovos: false, controleDeEntradaPorApi: false });
  });

  it("a causa não afirma o que não foi medido: diz que 'pode estar escondendo os grupos'", async () => {
    const r = await listarGruposComCausa(
      deps({ lista: [], filtro: { ignoreGroups: true, storeEnabled: true } }),
      { organizationId: ORG, channelSessionId: SESS },
    );
    expect(r.causa?.mensagem).toMatch(/pode estar escondendo os grupos/i);
    // Nada de "não é que o número não esteja em grupo nenhum": isso seria
    // afirmar ausência de participação sem medir, só que ao contrário.
    expect(r.causa?.mensagem).not.toMatch(/não é que/i);
    expect(r.causa?.mensagem).not.toMatch(/não está em nenhum grupo/i);
    // O conserto agora começa pela própria aba, não pelo painel do canal.
    expect(r.causa?.passos[0]).toMatch(/Liberar a leitura de grupos/);
  });

  it("lista vazia sem conseguir LER o filtro não declara causa — 'não sei' não é 'desligado'", async () => {
    const r = await listarGruposComCausa(deps({ lista: [], filtro: null }), {
      organizationId: ORG,
      channelSessionId: SESS,
    });
    expect(r).toEqual({ grupos: [], causa: null, ligarGruposNovos: false, controleDeEntradaPorApi: false });
  });

  it("canal sem leitura de filtro também não declara causa", async () => {
    const r = await listarGruposComCausa(deps({ lista: [] }), { organizationId: ORG, channelSessionId: SESS });
    expect(r).toEqual({ grupos: [], causa: null, ligarGruposNovos: false, controleDeEntradaPorApi: false });
  });

  it("lista com grupos não consulta o filtro nem declara causa", async () => {
    const d = deps({ filtro: { ignoreGroups: true, storeEnabled: true } });
    const r = await listarGruposComCausa(d, { organizationId: ORG, channelSessionId: SESS });
    expect(r.grupos).toHaveLength(2);
    expect(r.causa).toBeNull();
    expect(vi.mocked(d.lerFiltroDeGrupos!)).not.toHaveBeenCalled();
  });
});

describe("group intake after an unavailable count", () => {
  const baseChave = { organizationId: ORG, channelSessionId: SESS, actorUserId: "u1", requestId: "r1" };
  const falhas = [
    { titulo: "a database error", ler: async () => ({ count: null, error: { message: "database unavailable" } }) },
    { titulo: "a missing count", ler: async () => ({ count: null, error: null }) },
    { titulo: "a rejected query", ler: async () => { throw new Error("database unavailable"); } },
  ];

  function comContagemReal(ler: () => Promise<unknown>) {
    const d = deps({ ligados: [G1, G2] });
    const builder = {
      select: () => builder,
      eq: (coluna: string) => coluna === "enabled" ? ler() : builder,
    };
    const admin = { from: () => builder } as unknown as Parameters<typeof criarDepsDeGrupos>[0];
    d.db.contarLigados = criarDepsDeGrupos(admin).db.contarLigados;
    return d;
  }

  it.each(falhas)("keeps the other enabled group receiving after $titulo", async ({ ler }) => {
    const d = comContagemReal(ler);
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: false })).resolves.toEqual({ enabled: false });
    expect(d.db.gravarLinha).toHaveBeenCalledWith(ORG, SESS, expect.objectContaining({ group_chat_id: G1, enabled: false }));
    expect(d.setGroupIntake).not.toHaveBeenCalled();
    expect(d.db.limparLeituraLiberada).not.toHaveBeenCalled();
    expect(d.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "channel.group_disabled",
      metadata: expect.objectContaining({ filtro_trocado: false, filtro_desligado: null }),
    }));
  });

  it.each(falhas)("keeps intake open when disabling automatic intake after $titulo", async ({ ler }) => {
    const d = comContagemReal(ler);
    await expect(definirLigarGruposNovos(d, { ...baseChave, ligado: false })).resolves.toEqual({
      ligar_grupos_novos: false,
      registrado: true,
    });
    expect(d.db.registrarLigarGruposNovos).toHaveBeenCalledWith(ORG, SESS, false);
    expect(d.setGroupIntake).not.toHaveBeenCalled();
  });
});

describe("alternarGrupo", () => {
  it("ligar o PRIMEIRO grupo liga o recebimento no WhatsApp, grava e audita", async () => {
    const d = deps();
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: true })).resolves.toEqual({ enabled: true });
    expect(d.setGroupIntake).toHaveBeenCalledWith(expect.anything(), "s1", true);
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "channel.group_enabled", organizationId: ORG, actorUserId: "u1" }),
    );
  });
  it("I1: ligar um SEGUNDO grupo TAMBÉM confere o filtro — cura o filtro que derivou (sessão recriada)", async () => {
    const d = deps({ ligados: [G2] });
    await alternarGrupo(d, { ...base, groupChatId: G1, ligar: true });
    expect(d.setGroupIntake).toHaveBeenCalledWith(expect.anything(), "s1", true);
  });
  it("I1: com grupos já ligados e o filtro sem confirmar, o novo grupo NÃO fica ligado", async () => {
    const d = deps({ ligados: [G2], confirma: false });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: true })).rejects.toMatchObject({
      code: "filtro_nao_confirmado",
    });
    expect(d.db.gravarLinha).not.toHaveBeenCalled();
  });
  it("desligar o ÚLTIMO grupo volta a ignorar grupos", async () => {
    const d = deps({ ligados: [G1] });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: false })).resolves.toEqual({ enabled: false });
    expect(d.setGroupIntake).toHaveBeenCalledWith(expect.anything(), "s1", false);
    expect(d.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "channel.group_disabled" }));
  });

  it("#5365: desligar o ÚLTIMO grupo também DESFAZ a liberação da leitura registrada no CRM", async () => {
    // Sem isso a liberação viraria chave de mão única: desligar todos os grupos
    // fecha o filtro agora, mas a próxima (re)conexão o abriria de novo, sem
    // nenhum caminho na tela para fechar.
    const d = deps({ ligados: [G1] });
    await alternarGrupo(d, { ...base, groupChatId: G1, ligar: false });
    expect(d.db.limparLeituraLiberada).toHaveBeenCalledWith(ORG, SESS);
  });

  it("#5365: com outro grupo ainda ligado, desligar um NÃO mexe na liberação", async () => {
    const d = deps({ ligados: [G1, G2] });
    await alternarGrupo(d, { ...base, groupChatId: G1, ligar: false });
    expect(d.db.limparLeituraLiberada).not.toHaveBeenCalled();
  });
  it("sem confirmação do WhatsApp, o grupo NÃO fica ligado e nada é gravado", async () => {
    const d = deps({ confirma: false });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: true })).rejects.toBeInstanceOf(GrupoError);
    expect(d.db.gravarLinha).not.toHaveBeenCalled();
    expect(d.audit).not.toHaveBeenCalled();
  });
  it("id que não é de grupo é recusado antes de qualquer efeito", async () => {
    const d = deps();
    await expect(alternarGrupo(d, { ...base, groupChatId: "5521999990000@c.us", ligar: true })).rejects.toThrow();
    expect(d.setGroupIntake).not.toHaveBeenCalled();
  });
  it("aceita chat id de grupo no formato legado com hífen (medido no servidor real)", async () => {
    const d = deps();
    const comHifen = "123-456@g.us";
    await expect(alternarGrupo(d, { ...base, groupChatId: comHifen, ligar: true })).resolves.toEqual({
      enabled: true,
    });
  });
  it("se setGroupIntake LANÇA (timeout/rede), trata como recusa: nada fica ligado nem gravado", async () => {
    const d = deps();
    d.setGroupIntake = vi.fn(async () => {
      throw new Error("timeout de rede");
    });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: true })).rejects.toBeInstanceOf(GrupoError);
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: true })).rejects.toMatchObject({
      code: "filtro_nao_confirmado",
    });
    expect(d.db.gravarLinha).not.toHaveBeenCalled();
    expect(d.audit).not.toHaveBeenCalled();
  });

  it("I1: religar grupo já ligado reconfere o filtro (o no-op, se houver, é do transporte, sem escrita)", async () => {
    const d = deps({ ligados: [G1] });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: true })).resolves.toEqual({ enabled: true });
    expect(d.setGroupIntake).toHaveBeenCalledWith(expect.anything(), "s1", true);
  });

  it("#5849: com a chave de grupos novos ligada, desligar o último grupo NÃO fecha o filtro", async () => {
    // Fechar o filtro aqui deixaria a chave ligada na tela e nenhum grupo novo
    // chegando até a próxima reconexão — a promessa vazia que a chave evita.
    const d = deps({ ligados: [G1], metadata: { ligar_grupos_novos: true } });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: false })).resolves.toEqual({ enabled: false });
    expect(d.setGroupIntake).not.toHaveBeenCalledWith(expect.anything(), "s1", false);
    expect(d.db.limparLeituraLiberada).not.toHaveBeenCalled();
  });

  it("C1: desligar grupo já desligado, com outro grupo ligado, não mexe no filtro", async () => {
    // G1 nunca teve linha (nunca foi ligado); G2 está ligado. Desligar G1 tem
    // que ser um no-op para o filtro — antes do fix, a contagem TOTAL de
    // ligados (1, de G2) casava com `ligados === 1` e derrubava o filtro,
    // deixando G2 preso ligado no banco sem receber nada do WhatsApp.
    const d = deps({ ligados: [G2] });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: false })).resolves.toEqual({ enabled: false });
    expect(d.setGroupIntake).not.toHaveBeenCalled();
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ filtro_trocado: false }) }),
    );
  });

  it("I1: desligar grava a linha ANTES de mexer no filtro — escrita falhando não desliga o WhatsApp", async () => {
    const d = deps({ ligados: [G1] });
    d.db.gravarLinha = vi.fn(async () => {
      throw new Error("banco fora do ar");
    });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: false })).rejects.toThrow("banco fora do ar");
    expect(d.setGroupIntake).not.toHaveBeenCalled();
    expect(d.audit).not.toHaveBeenCalled();
  });

  it("I1: falha ao desligar o filtro DEPOIS da escrita não lança ao chamador; vira log e entra na auditoria", async () => {
    const d = deps({ ligados: [G1] });
    const aviso = vi.spyOn(logger, "warn").mockImplementation(() => {});
    d.setGroupIntake = vi.fn(async () => false);
    const r = await alternarGrupo(d, { ...base, groupChatId: G1, ligar: false });
    expect(r).toEqual({ enabled: false });
    // A linha JÁ FOI gravada como desligada — é o estado correto, mesmo com o
    // filtro do WhatsApp ainda ligado.
    expect(d.db.gravarLinha).toHaveBeenCalledWith(
      ORG,
      SESS,
      expect.objectContaining({ group_chat_id: G1, enabled: false }),
    );
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.group_disabled",
        metadata: expect.objectContaining({ filtro_trocado: true, filtro_desligado: false }),
      }),
    );
    expect(aviso).toHaveBeenCalled();
    aviso.mockRestore();
  });

  it("I1: exceção ao desligar o filtro DEPOIS da escrita também não lança, e a causa vai para o log/auditoria", async () => {
    const d = deps({ ligados: [G1] });
    const aviso = vi.spyOn(logger, "warn").mockImplementation(() => {});
    d.setGroupIntake = vi.fn(async () => {
      throw new Error("transporte reiniciando");
    });
    const r = await alternarGrupo(d, { ...base, groupChatId: G1, ligar: false });
    expect(r).toEqual({ enabled: false });
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ filtro_desligado: false, motivo_falha_do_filtro: "transporte reiniciando" }),
      }),
    );
    expect(aviso).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ causa: "transporte reiniciando" }));
    aviso.mockRestore();
  });
});

/**
 * #2729 — a chave POR GRUPO "Permitir que a IA responda neste grupo".
 *
 * Ela é uma preferência LOCAL do CRM: não mexe no filtro do WhatsApp, não
 * confirma nada com o transporte e não pode existir para um grupo que nem
 * está na inbox (sem linha ligada não há mensagem para a IA responder).
 */
describe("definirIaDoGrupo", () => {
  const ia = { organizationId: ORG, channelSessionId: SESS, groupChatId: G1, actorUserId: "u1", requestId: "r1" };

  it("liga a chave num grupo LIGADO, sem tocar no filtro do WhatsApp, e audita", async () => {
    const d = deps({ ligados: [G1] });
    await expect(definirIaDoGrupo(d, { ...ia, iaResponde: true })).resolves.toEqual({ ia_responde: true });
    expect(d.db.definirIa).toHaveBeenCalledWith(ORG, SESS, G1, true);
    // A chave é local: o transporte não é perguntado nem reiniciado.
    expect(d.setGroupIntake).not.toHaveBeenCalled();
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.group_ai_enabled",
        organizationId: ORG,
        actorUserId: "u1",
        metadata: expect.objectContaining({ group_chat_id: G1, ia_responde: true }),
      }),
    );
  });

  it("desliga a chave e audita o desligar", async () => {
    const d = deps({ ligados: [G1], iaLiberado: [G1] });
    await expect(definirIaDoGrupo(d, { ...ia, iaResponde: false })).resolves.toEqual({ ia_responde: false });
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "channel.group_ai_disabled", metadata: expect.objectContaining({ ia_responde: false }) }),
    );
    // A chave não muda quem está na inbox: o grupo continua ligado.
    const lista = await listarGruposDoNumero(d, { organizationId: ORG, channelSessionId: SESS });
    expect(lista.find((g) => g.chatId === G1)).toMatchObject({ enabled: true, iaResponde: false });
  });

  it("grupo DESLIGADO (ou nunca ligado) é recusado: nada a liberar, nada gravado", async () => {
    const d = deps({ ligados: [] });
    await expect(definirIaDoGrupo(d, { ...ia, iaResponde: true })).rejects.toMatchObject({ code: "grupo_desligado" });
    expect(d.audit).not.toHaveBeenCalled();
  });

  it("id que não é de grupo é recusado antes de qualquer efeito", async () => {
    const d = deps({ ligados: [G1] });
    await expect(definirIaDoGrupo(d, { ...ia, groupChatId: "5521999990000@c.us", iaResponde: true })).rejects.toThrow();
    expect(d.db.definirIa).not.toHaveBeenCalled();
  });

  it("canal sem capacidade de grupos é recusado", async () => {
    const d = deps({ ligados: [G1], capability: "none" });
    await expect(definirIaDoGrupo(d, { ...ia, iaResponde: true })).rejects.toMatchObject({ code: "canal_sem_grupos" });
  });
});

/**
 * #5365 — "Liberar a leitura de grupos" é a AÇÃO na própria aba: em vez de
 * mandar o operador editar o filtro no painel do canal (e reiniciar a sessão
 * por fora), o CRM abre o filtro e REGISTRA a decisão, para que a próxima
 * (re)conexão — que ressincroniza o filtro a partir dos grupos ligados — não a
 * desfaça.
 *
 * Duas obrigações, na ordem: o transporte confirma o filtro (nada é registrado
 * se o canal recusar) e só então o CRM grava. Se a gravação falhar, a liberação
 * vale AGORA e o resultado diz que não ficou registrada — a tela avisa que a
 * próxima conexão pode voltar a bloquear.
 */
describe("liberarLeituraDeGrupos (#5365)", () => {
  const e = { organizationId: ORG, channelSessionId: SESS, actorUserId: "u1", requestId: "r1" };

  it("abre o filtro no transporte, registra no CRM e audita", async () => {
    const d = deps();
    await expect(liberarLeituraDeGrupos(d, e)).resolves.toEqual({
      leitura_liberada: true,
      registrada_no_crm: true,
    });
    expect(d.setGroupIntake).toHaveBeenCalledWith(expect.anything(), "s1", true);
    expect(d.db.registrarLeituraLiberada).toHaveBeenCalledWith(ORG, SESS);
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.groups_intake_released",
        organizationId: ORG,
        actorUserId: "u1",
        resourceId: SESS,
      }),
    );
  });

  it("transporte sem confirmar: não registra nada e recusa", async () => {
    const d = deps({ confirma: false });
    await expect(liberarLeituraDeGrupos(d, e)).rejects.toMatchObject({ code: "filtro_nao_confirmado" });
    expect(d.db.registrarLeituraLiberada).not.toHaveBeenCalled();
    expect(d.audit).not.toHaveBeenCalled();
  });

  it("transporte lançando (timeout/rede) também é recusa", async () => {
    const d = deps();
    d.setGroupIntake = vi.fn(async () => {
      throw new Error("timeout de rede");
    });
    await expect(liberarLeituraDeGrupos(d, e)).rejects.toMatchObject({ code: "filtro_nao_confirmado" });
    expect(d.db.registrarLeituraLiberada).not.toHaveBeenCalled();
  });

  it("registro falhando no CRM: libera agora, mas DIZ que não ficou registrado", async () => {
    const aviso = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const d = deps({ registraLiberacao: false });
    await expect(liberarLeituraDeGrupos(d, e)).resolves.toEqual({
      leitura_liberada: true,
      registrada_no_crm: false,
    });
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: expect.objectContaining({ registrada_no_crm: false }) }),
    );
    expect(aviso).toHaveBeenCalled();
    aviso.mockRestore();
  });

  it("conexão de OUTRA organização é recusada antes de qualquer efeito", async () => {
    const d = deps({ sessaoDeOutraOrg: true });
    await expect(liberarLeituraDeGrupos(d, e)).rejects.toMatchObject({ code: "sessao_nao_encontrada" });
    expect(d.setGroupIntake).not.toHaveBeenCalled();
    expect(d.db.registrarLeituraLiberada).not.toHaveBeenCalled();
  });
});

/**
 * A gravação da liberação vive no `metadata` (jsonb, sem migration), mas a
 * régua de tenancy é a mesma de todo o serviço: `organization_id` no WHERE.
 * Sem ele, um id de conexão de outra empresa escrito no corpo da requisição
 * viraria escrita entre empresas.
 */
describe("criarDepsDeGrupos — tenancy da liberação (#5365)", () => {
  it("grava filtrando organization_id e id da conexão", async () => {
    // Os filtros são separados por consulta: o da leitura não pode satisfazer
    // a conferência da escrita (um arrayContaining único deixava o UPDATE sem
    // organization_id passar verde).
    let consulta: "leitura" | "escrita" = "leitura";
    const eqs: Record<"leitura" | "escrita", Array<[string, unknown]>> = { leitura: [], escrita: [] };
    const updates: unknown[] = [];
    const builder = {
      select: () => builder,
      update(v: unknown) {
        consulta = "escrita";
        updates.push(v);
        return builder;
      },
      eq(c: string, v: unknown) {
        eqs[consulta].push([c, v]);
        return builder;
      },
      maybeSingle: async () => ({ data: { id: SESS, metadata: {} }, error: null }),
    };
    const admin = {
      from: () => {
        consulta = "leitura";
        return builder;
      },
    } as unknown as Parameters<typeof criarDepsDeGrupos>[0];

    await expect(criarDepsDeGrupos(admin).db.registrarLeituraLiberada(ORG, SESS)).resolves.toBe(true);
    for (const filtros of [eqs.leitura, eqs.escrita]) {
      expect(filtros).toEqual(
        expect.arrayContaining([
          ["organization_id", ORG],
          ["id", SESS],
        ]),
      );
    }
    // A chave mora no metadata e as outras chaves são preservadas.
    expect(updates.at(-1)).toEqual({ metadata: { leitura_de_grupos_liberada: true } });
  });
});

// ── #5849 — "Ligar grupos novos automaticamente" (chave por NÚMERO) ─────────

describe("definirLigarGruposNovos", () => {
  const baseChave = { organizationId: ORG, channelSessionId: SESS, actorUserId: "u1", requestId: "r1" };

  it("LIGAR grava a chave, abre o filtro do número e audita com ator humano", async () => {
    const d = deps();
    await expect(definirLigarGruposNovos(d, { ...baseChave, ligado: true })).resolves.toEqual({
      ligar_grupos_novos: true,
      registrado: true,
    });
    // Sem grupo ligado nenhum, o filtro é o que faz o grupo NOVO chegar.
    expect(d.setGroupIntake).toHaveBeenCalledWith(expect.anything(), "s1", true);
    expect(d.db.registrarLigarGruposNovos).toHaveBeenCalledWith(ORG, SESS, true);
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "channel.groups_auto_enabled", actorUserId: "u1" }),
    );
  });

  it("LIGAR com o canal sem confirmar o filtro NÃO grava a chave (promessa vazia)", async () => {
    const d = deps({ confirma: false });
    await expect(definirLigarGruposNovos(d, { ...baseChave, ligado: true })).rejects.toMatchObject({
      code: "filtro_nao_confirmado",
    });
    expect(d.db.registrarLigarGruposNovos).not.toHaveBeenCalled();
    expect(d.audit).not.toHaveBeenCalled();
  });

  it("LIGAR com o transporte LANÇANDO (timeout) é recusa, não chave ligada", async () => {
    const d = deps();
    d.setGroupIntake = vi.fn(async () => {
      throw new Error("canal_timeout");
    });
    await expect(definirLigarGruposNovos(d, { ...baseChave, ligado: true })).rejects.toMatchObject({
      code: "filtro_nao_confirmado",
    });
    expect(d.db.registrarLigarGruposNovos).not.toHaveBeenCalled();
  });

  it("DESLIGAR grava sem tocar no filtro quando ainda há grupo ligado", async () => {
    const d = deps({ ligados: [G1], metadata: { ligar_grupos_novos: true } });
    await expect(definirLigarGruposNovos(d, { ...baseChave, ligado: false })).resolves.toEqual({
      ligar_grupos_novos: false,
      registrado: true,
    });
    expect(d.db.registrarLigarGruposNovos).toHaveBeenCalledWith(ORG, SESS, false);
    expect(d.setGroupIntake).not.toHaveBeenCalled();
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "channel.groups_auto_disabled", actorUserId: "u1" }),
    );
  });

  it("DESLIGAR com zero grupos ligados devolve o número a 'ignorar grupos'", async () => {
    const d = deps({ metadata: { ligar_grupos_novos: true } });
    await definirLigarGruposNovos(d, { ...baseChave, ligado: false });
    expect(d.setGroupIntake).toHaveBeenCalledWith(expect.anything(), "s1", false);
  });

  it("DESLIGAR com o filtro falhando ainda desliga a chave: o CRM já está no estado certo", async () => {
    const d = deps({ metadata: { ligar_grupos_novos: true }, confirma: false });
    await expect(definirLigarGruposNovos(d, { ...baseChave, ligado: false })).resolves.toEqual({
      ligar_grupos_novos: false,
      registrado: true,
    });
  });

  it("gravação do CRM recusada vira `registrado: false` — a tela NÃO mostra a chave ligada", async () => {
    const d = deps({ registraLigarNovos: false });
    await expect(definirLigarGruposNovos(d, { ...baseChave, ligado: true })).resolves.toEqual({
      ligar_grupos_novos: true,
      registrado: false,
    });
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "channel.groups_auto_enabled", metadata: expect.objectContaining({ registrado_no_crm: false }) }),
    );
  });

  it("sessão de outra organização não liga nada", async () => {
    const d = deps({ sessaoDeOutraOrg: true });
    await expect(definirLigarGruposNovos(d, { ...baseChave, ligado: true })).rejects.toMatchObject({
      code: "sessao_nao_encontrada",
    });
    expect(d.db.registrarLigarGruposNovos).not.toHaveBeenCalled();
  });
});

describe("listarGruposComCausa — a chave por número (#5849)", () => {
  it("vem DESLIGADA quando o metadata não tem a chave (comportamento de hoje)", async () => {
    const r = await listarGruposComCausa(deps(), { organizationId: ORG, channelSessionId: SESS });
    expect(r.ligarGruposNovos).toBe(false);
  });

  it("vem LIGADA quando o metadata da conexão diz `true`", async () => {
    const r = await listarGruposComCausa(deps({ metadata: { ligar_grupos_novos: true } }), {
      organizationId: ORG,
      channelSessionId: SESS,
    });
    expect(r.ligarGruposNovos).toBe(true);
  });

  it("valor que não é `true` (texto, 1, objeto) é desligado — falha fechada", async () => {
    for (const chave of ["true", 1, { x: 1 }, null]) {
      const r = await listarGruposComCausa(deps({ metadata: { ligar_grupos_novos: chave } }), {
        organizationId: ORG,
        channelSessionId: SESS,
      });
      expect(r.ligarGruposNovos).toBe(false);
    }
  });
});

// ── #6346 (decisão B) — "Permitir controle de entrada por API" (por NÚMERO) ──
describe("controle de entrada por API — o interruptor por número (#6346)", () => {
  const baseChave = { organizationId: ORG, channelSessionId: SESS, actorUserId: "u1", requestId: "r1" };

  it("vem DESLIGADO quando o metadata não tem a chave (o padrão seguro)", async () => {
    const r = await listarGruposComCausa(deps(), { organizationId: ORG, channelSessionId: SESS });
    expect(r.controleDeEntradaPorApi).toBe(false);
  });

  it("vem LIGADO só quando o metadata da conexão diz `true`", async () => {
    const r = await listarGruposComCausa(
      deps({ metadata: { controle_de_entrada_por_api: true } }),
      { organizationId: ORG, channelSessionId: SESS },
    );
    expect(r.controleDeEntradaPorApi).toBe(true);
    for (const chave of ["true", 1, { x: 1 }, null]) {
      const outro = await listarGruposComCausa(
        deps({ metadata: { controle_de_entrada_por_api: chave } }),
        { organizationId: ORG, channelSessionId: SESS },
      );
      expect(outro.controleDeEntradaPorApi).toBe(false);
    }
  });

  it("ligar grava no metadata da conexão e audita com ator humano, sem falar com o WhatsApp", async () => {
    const d = deps();
    await expect(definirControleDeEntradaPorApi(d, { ...baseChave, ligado: true })).resolves.toEqual({
      controle_de_entrada_por_api: true,
      registrado: true,
    });
    expect(d.db.registrarControleDeEntradaPorApi).toHaveBeenCalledWith(ORG, SESS, true);
    expect(d.setGroupIntake).not.toHaveBeenCalled();
    expect(d.listGroups).not.toHaveBeenCalled();
    expect(d.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channel.group_api_control_changed",
        actorUserId: "u1",
        metadata: expect.objectContaining({ controle_de_entrada_por_api: true }),
      }),
    );
  });

  it("gravação que falhou no CRM não vira chave ligada na tela (registrado: false)", async () => {
    const d = deps({ registraControlePorApi: false });
    await expect(definirControleDeEntradaPorApi(d, { ...baseChave, ligado: true })).resolves.toEqual({
      controle_de_entrada_por_api: true,
      registrado: false,
    });
  });
});

describe("alternarGrupo — o acervo ao ligar (#5849)", () => {
  it("ligar traz o acervo do grupo DEPOIS de gravar e auditado como humano", async () => {
    const d = deps({ acervo: { gravadas: 36, repetidas: 1, truncado: false, erro: null } });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: true })).resolves.toEqual({ enabled: true });
    expect(d.trazerAcervoDoGrupo).toHaveBeenCalledWith({
      organizationId: ORG,
      channelSessionId: SESS,
      sessionRef: "s1",
      groupChatId: G1,
    });
    // A ordem importa: o acervo grava por `grupoLigado`, que só enxerga linha LIGADA.
    const ordemDaGravacao = vi.mocked(d.db.gravarLinha).mock.invocationCallOrder[0]!;
    const ordemDoAcervo = vi.mocked(d.trazerAcervoDoGrupo!).mock.invocationCallOrder[0]!;
    expect(ordemDoAcervo).toBeGreaterThan(ordemDaGravacao);
  });

  it("acervo que falha NÃO desfaz o grupo ligado — a tela não pode dizer que não ligou", async () => {
    const d = deps({ acervo: { gravadas: 0, repetidas: 0, truncado: false, erro: "canal_messages_500" } });
    await expect(alternarGrupo(d, { ...base, groupChatId: G1, ligar: true })).resolves.toEqual({ enabled: true });
    expect(d.db.gravarLinha).toHaveBeenCalled();
  });

  it("DESLIGAR não traz acervo nenhum", async () => {
    const d = deps({ ligados: [G1], acervo: { gravadas: 3, repetidas: 0, truncado: false, erro: null } });
    await alternarGrupo(d, { ...base, groupChatId: G1, ligar: false });
    expect(d.trazerAcervoDoGrupo).not.toHaveBeenCalled();
  });
});
