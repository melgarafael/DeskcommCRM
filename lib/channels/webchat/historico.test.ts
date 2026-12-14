/**
 * `lerHistoricoDoVisitante`: o que a janela recebe de volta depois de uma recarga.
 *
 * O que este teste trava é ISOLAMENTO e filtro: o histórico é só da conversa do visitante do
 * token (nunca de outro visitante, de outra conexão ou de outra organização), e nunca traz nota,
 * mensagem de sistema, mensagem revogada, saída que não saiu, nem nada de contato anonimizado.
 *
 * O banco é um dublê em memória que APLICA os filtros que a função pede (`eq`, `in`, `is`,
 * ordem e limite), como o cliente real: se a função esquecer um filtro, a linha de outro
 * visitante aparece e o teste reprova. Ele também guarda os filtros de cada consulta, para o
 * teste conferir que `organization_id` foi junto em todas.
 *
 * O que um dublê não prova (e fica para o teste com banco, em `tests/invariants/`): que as
 * colunas e os nomes existem no schema de verdade, e que a conta de service role do Supabase
 * devolve o mesmo que este dublê para as mesmas consultas.
 */
import { describe, expect, it, vi } from "vitest";

import { LIMITE_DO_HISTORICO, LIMITE_DO_TEXTO_NO_HISTORICO, lerHistoricoDoVisitante } from "./historico";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

type Linha = Record<string, unknown>;

interface Consulta {
  tabela: string;
  filtros: Array<[string, string, unknown]>;
}

const ORG_A = "aaaaaaaa-0000-4000-8000-000000000001";
const ORG_B = "bbbbbbbb-0000-4000-8000-000000000001";
const CS_A = "aaaaaaaa-0000-4000-8000-0000000000c1";
const CS_A2 = "aaaaaaaa-0000-4000-8000-0000000000c2";
const CS_B = "bbbbbbbb-0000-4000-8000-0000000000c1";
const ANA = "11111111-1111-4111-8111-111111111111";
const BIA = "22222222-2222-4222-8222-222222222222";
const AGORA = new Date("2026-12-10T12:00:00.000Z");

const haMinutos = (n: number) => new Date(AGORA.getTime() - n * 60_000).toISOString();

/** Banco em memória que aplica os filtros pedidos e registra cada consulta. */
function banco(tabelas: Record<string, Linha[]>, opcoes: { assinar?: (caminho: string) => string | null } = {}) {
  const consultas: Consulta[] = [];
  const assinados: string[] = [];
  const admin = {
    from(tabela: string) {
      const consulta: Consulta = { tabela, filtros: [] };
      consultas.push(consulta);
      const testes: Array<(l: Linha) => boolean> = [];
      const ordens: Array<[string, boolean]> = [];
      let limite = Number.POSITIVE_INFINITY;
      const executar = () => {
        const achadas = (tabelas[tabela] ?? []).filter((l) => testes.every((t) => t(l)));
        achadas.sort((a, b) => {
          for (const [coluna, crescente] of ordens) {
            const [x, y] = [String(a[coluna]), String(b[coluna])];
            if (x !== y) return (x < y ? -1 : 1) * (crescente ? 1 : -1);
          }
          return 0;
        });
        return achadas.slice(0, limite).map((l) => ({ ...l }));
      };
      const b = {
        select: () => b,
        eq(coluna: string, valor: unknown) {
          consulta.filtros.push(["eq", coluna, valor]);
          testes.push((l) => l[coluna] === valor);
          return b;
        },
        in(coluna: string, valores: unknown[]) {
          consulta.filtros.push(["in", coluna, valores]);
          testes.push((l) => valores.includes(l[coluna]));
          return b;
        },
        gte(coluna: string, valor: unknown) {
          consulta.filtros.push(["gte", coluna, valor]);
          testes.push((l) => String(l[coluna]) >= String(valor));
          return b;
        },
        is(coluna: string, valor: null) {
          consulta.filtros.push(["is", coluna, valor]);
          testes.push((l) => (l[coluna] ?? null) === valor);
          return b;
        },
        order(coluna: string, o: { ascending: boolean }) {
          ordens.push([coluna, o.ascending]);
          return b;
        },
        limit(n: number) {
          limite = n;
          return b;
        },
        maybeSingle: async () => ({ data: executar()[0] ?? null, error: null }),
        then(resolver: (r: { data: Linha[]; error: null }) => unknown) {
          return Promise.resolve({ data: executar(), error: null }).then(resolver);
        },
      };
      return b;
    },
    storage: {
      from: () => ({
        createSignedUrl: async (caminho: string) => {
          assinados.push(caminho);
          const url = opcoes.assinar ? opcoes.assinar(caminho) : `https://storage.example.com/assinado/${caminho}`;
          return url === null ? { data: null, error: { message: "falha" } } : { data: { signedUrl: url }, error: null };
        },
      }),
    },
  };
  return { admin: admin as never, consultas, assinados };
}

let seq = 0;
function conversa(id: string, org: string, cs: string, visitante: string, contato: string, criadaHaMin = 600): Linha {
  return {
    id,
    organization_id: org,
    channel: "webchat",
    channel_session_id: cs,
    provider_conversation_id: visitante,
    contact_id: contato,
    created_at: haMinutos(criadaHaMin),
  };
}
function contato(id: string, org: string, anonimizado = false): Linha {
  return { id, organization_id: org, is_anonymized: anonimizado };
}
function msg(conv: string, org: string, extra: Linha): Linha {
  seq += 1;
  return {
    id: `m-${String(seq).padStart(4, "0")}`,
    organization_id: org,
    conversation_id: conv,
    direction: "outbound",
    status: "delivered",
    type: "text",
    body: "texto",
    created_at: haMinutos(10),
    revoked_at: null,
    media_storage_path: null,
    media_url: null,
    media_mime: null,
    metadata: null,
    ...extra,
  };
}

const pedido = (org = ORG_A, cs = CS_A, visitante = ANA) => ({
  organizationId: org,
  channelSessionId: cs,
  visitanteId: visitante,
  agora: AGORA,
});

/** Duas organizações, duas conexões na organização A e dois visitantes na mesma conexão. */
function cenarioDeIsolamento() {
  return {
    conversations: [
      conversa("conv-ana", ORG_A, CS_A, ANA, "ct-ana"),
      conversa("conv-bia", ORG_A, CS_A, BIA, "ct-bia"),
      // A mesma Ana (mesmo id de visitante) em OUTRA conexão da mesma organização.
      conversa("conv-ana-cs2", ORG_A, CS_A2, ANA, "ct-ana-cs2"),
      // E o mesmo id de visitante em OUTRA organização.
      conversa("conv-ana-org-b", ORG_B, CS_B, ANA, "ct-ana-b"),
    ],
    contacts: [contato("ct-ana", ORG_A), contato("ct-bia", ORG_A), contato("ct-ana-cs2", ORG_A), contato("ct-ana-b", ORG_B)],
    messages: [
      msg("conv-ana", ORG_A, { direction: "inbound", status: null, body: "pergunta da Ana", created_at: haMinutos(30) }),
      msg("conv-ana", ORG_A, { body: "resposta para a Ana", created_at: haMinutos(29) }),
      msg("conv-bia", ORG_A, { direction: "inbound", status: null, body: "SEGREDO DA BIA", created_at: haMinutos(5) }),
      msg("conv-bia", ORG_A, { body: "RESPOSTA PARA A BIA", created_at: haMinutos(4) }),
      msg("conv-ana-cs2", ORG_A, { body: "DA OUTRA CONEXAO", created_at: haMinutos(3) }),
      msg("conv-ana-org-b", ORG_B, { body: "DA OUTRA ORGANIZACAO", created_at: haMinutos(2) }),
    ],
  };
}

describe("lerHistoricoDoVisitante: isolamento", () => {
  it("devolve só as mensagens da conversa do visitante do token, na ordem em que aconteceram", async () => {
    const { admin } = banco(cenarioDeIsolamento());
    const historico = await lerHistoricoDoVisitante(admin, pedido());
    expect(historico.map((m) => [m.de, m.texto])).toEqual([
      ["visitante", "pergunta da Ana"],
      ["atendimento", "resposta para a Ana"],
    ]);
  });

  it("nada de outro visitante, de outra conexão ou de outra organização aparece", async () => {
    const { admin } = banco(cenarioDeIsolamento());
    const serializado = JSON.stringify(await lerHistoricoDoVisitante(admin, pedido()));
    for (const proibido of ["SEGREDO DA BIA", "RESPOSTA PARA A BIA", "DA OUTRA CONEXAO", "DA OUTRA ORGANIZACAO"]) {
      expect(serializado).not.toContain(proibido);
    }
  });

  it.each([
    ["a outra visitante da mesma conexão", pedido(ORG_A, CS_A, BIA), ["SEGREDO DA BIA", "RESPOSTA PARA A BIA"]],
    ["o mesmo id de visitante em outra conexão", pedido(ORG_A, CS_A2, ANA), ["DA OUTRA CONEXAO"]],
    ["o mesmo id de visitante em outra organização", pedido(ORG_B, CS_B, ANA), ["DA OUTRA ORGANIZACAO"]],
  ])("%s vê só o que é dela", async (_nome, p, esperado) => {
    const { admin } = banco(cenarioDeIsolamento());
    expect((await lerHistoricoDoVisitante(admin, p)).map((m) => m.texto)).toEqual(esperado);
  });

  it.each([
    ["conexão de uma organização com a organização de outra", pedido(ORG_B, CS_A, ANA)],
    ["visitante que não existe", pedido(ORG_A, CS_A, "33333333-3333-4333-8333-333333333333")],
  ])("%s: lista vazia", async (_nome, p) => {
    const { admin } = banco(cenarioDeIsolamento());
    expect(await lerHistoricoDoVisitante(admin, p)).toEqual([]);
  });

  it("toda consulta leva organization_id, e a de mensagens leva a conversa achada pelo token", async () => {
    const { admin, consultas } = banco(cenarioDeIsolamento());
    await lerHistoricoDoVisitante(admin, pedido());
    expect(consultas.map((c) => c.tabela)).toEqual(["conversations", "conversations", "contacts", "messages", "messages"]);
    for (const c of consultas) {
      expect(c.filtros).toContainEqual(["eq", "organization_id", ORG_A]);
    }
    const [achar] = consultas;
    expect(achar!.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "channel", "webchat"],
        ["eq", "channel_session_id", CS_A],
        ["eq", "provider_conversation_id", ANA],
      ]),
    );
    // As duas consultas de mensagens (entrada e saída) levam a conversa, o piso de 24 horas e
    // a exclusão das revogadas; a de saída leva ainda o tipo e o status, tudo antes do limite.
    const [deEntrada, deSaida] = [consultas[3]!, consultas[4]!];
    const piso = new Date(AGORA.getTime() - 24 * 60 * 60 * 1000).toISOString();
    for (const c of [deEntrada, deSaida]) {
      expect(c.filtros).toContainEqual(["eq", "conversation_id", "conv-ana"]);
      expect(c.filtros).toContainEqual(["is", "revoked_at", null]);
      expect(c.filtros).toContainEqual(["gte", "created_at", piso]);
    }
    expect(deEntrada.filtros).toEqual(expect.arrayContaining([["eq", "direction", "inbound"], ["eq", "type", "text"]]));
    expect(deSaida.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "direction", "outbound"],
        ["in", "type", ["text", "image", "document"]],
        ["in", "status", ["sent", "delivered", "read"]],
      ]),
    );
  });

  it("mensagem com a conversa certa e a organização ERRADA (linha corrompida) não sai", async () => {
    const dados = cenarioDeIsolamento();
    dados.messages.push(msg("conv-ana", ORG_B, { body: "LINHA DE OUTRA ORGANIZACAO NA MESMA CONVERSA" }));
    const { admin } = banco(dados);
    expect(JSON.stringify(await lerHistoricoDoVisitante(admin, pedido()))).not.toContain("LINHA DE OUTRA");
  });

  it("com duas conversas do mesmo visitante (voltou depois de anonimizado), vale só a mais recente", async () => {
    const { admin } = banco({
      conversations: [
        conversa("conv-velha", ORG_A, CS_A, ANA, "ct-velho", 5000),
        conversa("conv-nova", ORG_A, CS_A, ANA, "ct-novo", 60),
      ],
      contacts: [contato("ct-velho", ORG_A, true), contato("ct-novo", ORG_A)],
      messages: [
        msg("conv-velha", ORG_A, { body: "DA CONVERSA ANONIMIZADA", created_at: haMinutos(20) }),
        msg("conv-nova", ORG_A, { body: "da conversa nova", created_at: haMinutos(10) }),
      ],
    });
    expect((await lerHistoricoDoVisitante(admin, pedido())).map((m) => m.texto)).toEqual(["da conversa nova"]);
  });
});

describe("lerHistoricoDoVisitante: o que nunca volta", () => {
  function comMensagens(mensagens: Linha[], contatoAnonimizado = false) {
    return banco({
      conversations: [conversa("conv-ana", ORG_A, CS_A, ANA, "ct-ana")],
      contacts: [contato("ct-ana", ORG_A, contatoAnonimizado)],
      messages: mensagens,
    });
  }

  it.each<[string, Linha]>([
    ["mensagem de sistema", { type: "system", body: "ATRIBUIDA A FULANO" }],
    ["tipo que a janela não mostra (áudio)", { type: "audio", body: "AUDIO" }],
    ["tipo desconhecido", { type: "internal_note", body: "NOTA INTERNA" }],
    ["mensagem revogada", { revoked_at: haMinutos(1), body: "APAGADA PARA TODOS" }],
    ["saída ainda na fila", { status: "queued", body: "NA FILA" }],
    ["saída sendo enviada", { status: "sending", body: "ENVIANDO" }],
    ["saída que falhou", { status: "failed", body: "FALHOU" }],
    ["saída sem status", { status: null, body: "SEM STATUS" }],
    ["direção desconhecida", { direction: "internal", body: "INTERNA" }],
    ["entrada que não é texto", { direction: "inbound", status: null, type: "image", body: "IMAGEM DE ENTRADA" }],
  ])("%s", async (_nome, extra) => {
    const { admin } = comMensagens([
      msg("conv-ana", ORG_A, { body: "visível", created_at: haMinutos(20) }),
      msg("conv-ana", ORG_A, { created_at: haMinutos(10), ...extra }),
    ]);
    expect((await lerHistoricoDoVisitante(admin, pedido())).map((m) => m.texto)).toEqual(["visível"]);
  });

  it.each(["sent", "delivered", "read"])("saída com status %s volta", async (status) => {
    const { admin } = comMensagens([msg("conv-ana", ORG_A, { status, body: "saiu" })]);
    expect((await lerHistoricoDoVisitante(admin, pedido())).map((m) => m.texto)).toEqual(["saiu"]);
  });

  it("contato anonimizado: nada volta, nem as mensagens recentes", async () => {
    const { admin, consultas } = comMensagens([msg("conv-ana", ORG_A, { body: "DADO DE QUEM PEDIU PARA APAGAR" })], true);
    expect(await lerHistoricoDoVisitante(admin, pedido())).toEqual([]);
    // Nem chega a ler as mensagens.
    expect(consultas.map((c) => c.tabela)).not.toContain("messages");
  });

  it("contato que não é achado (ou sem o campo): nada volta (na dúvida, a janela abre limpa)", async () => {
    const semContato = banco({
      conversations: [conversa("conv-ana", ORG_A, CS_A, ANA, "ct-sumiu")],
      contacts: [],
      messages: [msg("conv-ana", ORG_A, { body: "X" })],
    });
    expect(await lerHistoricoDoVisitante(semContato.admin, pedido())).toEqual([]);
    const semCampo = banco({
      conversations: [conversa("conv-ana", ORG_A, CS_A, ANA, "ct-ana")],
      contacts: [{ id: "ct-ana", organization_id: ORG_A }],
      messages: [msg("conv-ana", ORG_A, { body: "X" })],
    });
    expect(await lerHistoricoDoVisitante(semCampo.admin, pedido())).toEqual([]);
  });

  it("contato de outra organização com o mesmo id não libera o histórico", async () => {
    const { admin } = banco({
      conversations: [conversa("conv-ana", ORG_A, CS_A, ANA, "ct-ana")],
      contacts: [contato("ct-ana", ORG_B)],
      messages: [msg("conv-ana", ORG_A, { body: "X" })],
    });
    expect(await lerHistoricoDoVisitante(admin, pedido())).toEqual([]);
  });
});

describe("lerHistoricoDoVisitante: 24 horas e limite", () => {
  const base = { conversations: [conversa("conv-ana", ORG_A, CS_A, ANA, "ct-ana", 100000)], contacts: [contato("ct-ana", ORG_A)] };

  it("as 24 horas são janela: mensagem de 23 h 59 min atrás volta, e a de três dias atrás não", async () => {
    const { admin } = banco({
      ...base,
      messages: [
        msg("conv-ana", ORG_A, { body: "de três dias atrás", created_at: haMinutos(3 * 24 * 60) }),
        msg("conv-ana", ORG_A, { body: "de ontem", created_at: haMinutos(24 * 60 - 1) }),
      ],
    });
    expect((await lerHistoricoDoVisitante(admin, pedido())).map((m) => m.texto)).toEqual(["de ontem"]);
  });

  it("conversa com mensagens de três dias atrás e uma de agora: só a de agora volta", async () => {
    const { admin } = banco({
      ...base,
      messages: [
        msg("conv-ana", ORG_A, { direction: "inbound", status: null, body: "pergunta de três dias atrás", created_at: haMinutos(3 * 24 * 60) }),
        msg("conv-ana", ORG_A, { body: "resposta de três dias atrás", created_at: haMinutos(3 * 24 * 60 - 1) }),
        msg("conv-ana", ORG_A, { direction: "inbound", status: null, body: "voltei agora", created_at: haMinutos(1) }),
      ],
    });
    expect((await lerHistoricoDoVisitante(admin, pedido())).map((m) => m.texto)).toEqual(["voltei agora"]);
  });

  it("mensagem exatamente no piso das 24 horas volta; um milissegundo antes, não", async () => {
    const noPiso = new Date(AGORA.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const antes = new Date(AGORA.getTime() - 24 * 60 * 60 * 1000 - 1).toISOString();
    const { admin } = banco({
      ...base,
      messages: [
        msg("conv-ana", ORG_A, { body: "antes do piso", created_at: antes }),
        msg("conv-ana", ORG_A, { body: "no piso", created_at: noPiso }),
      ],
    });
    expect((await lerHistoricoDoVisitante(admin, pedido())).map((m) => m.texto)).toEqual(["no piso"]);
  });

  it("os filtros vêm ANTES do limite: 60 saídas que falharam agora não esvaziam o histórico", async () => {
    const falhas = Array.from({ length: 60 }, (_, i) =>
      msg("conv-ana", ORG_A, { body: `falha ${i}`, status: "failed", created_at: haMinutos(1 + i / 100) }),
    );
    const revogadas = Array.from({ length: 60 }, (_, i) =>
      msg("conv-ana", ORG_A, { body: `revogada ${i}`, revoked_at: haMinutos(1), created_at: haMinutos(2 + i / 100) }),
    );
    const { admin } = banco({
      ...base,
      messages: [
        msg("conv-ana", ORG_A, { direction: "inbound", status: null, body: "pergunta", created_at: haMinutos(120) }),
        msg("conv-ana", ORG_A, { body: "resposta", created_at: haMinutos(119) }),
        ...falhas,
        ...revogadas,
      ],
    });
    expect((await lerHistoricoDoVisitante(admin, pedido())).map((m) => m.texto)).toEqual(["pergunta", "resposta"]);
  });

  it("entrada e saída misturadas saem em ordem de tempo, e o corte de 50 é sobre as duas juntas", async () => {
    const mensagens = Array.from({ length: 80 }, (_, i) =>
      msg(
        "conv-ana",
        ORG_A,
        i % 2 === 0
          ? { direction: "inbound", status: null, body: `v${i}`, created_at: haMinutos(200 - i) }
          : { body: `a${i}`, created_at: haMinutos(200 - i) },
      ),
    );
    const { admin } = banco({ ...base, messages: mensagens });
    const historico = await lerHistoricoDoVisitante(admin, pedido());
    expect(historico).toHaveLength(LIMITE_DO_HISTORICO);
    expect(historico.map((m) => m.texto)).toEqual(
      Array.from({ length: 50 }, (_, k) => (k % 2 === 0 ? `v${30 + k}` : `a${30 + k}`)),
    );
  });

  it("última mensagem há 24 h e 1 min: nada volta, e nada é apagado", async () => {
    const dados = { ...base, messages: [msg("conv-ana", ORG_A, { body: "velha", created_at: haMinutos(24 * 60 + 1) })] };
    const { admin } = banco(dados);
    expect(await lerHistoricoDoVisitante(admin, pedido())).toEqual([]);
    expect(dados.messages).toHaveLength(1);
  });

  it("a mensagem que NÃO volta (revogada, de sistema) não renova as 24 horas", async () => {
    const { admin } = banco({
      ...base,
      messages: [
        msg("conv-ana", ORG_A, { body: "velha", created_at: haMinutos(30 * 60) }),
        msg("conv-ana", ORG_A, { body: "revogada agora", created_at: haMinutos(1), revoked_at: haMinutos(1) }),
        msg("conv-ana", ORG_A, { type: "system", body: "sistema agora", created_at: haMinutos(1) }),
      ],
    });
    expect(await lerHistoricoDoVisitante(admin, pedido())).toEqual([]);
  });

  it("saída que falhou agora não ressuscita uma conversa de ontem", async () => {
    const { admin } = banco({
      ...base,
      messages: [
        msg("conv-ana", ORG_A, { body: "velha", created_at: haMinutos(30 * 60) }),
        msg("conv-ana", ORG_A, { body: "falhou agora", created_at: haMinutos(1), status: "failed" }),
      ],
    });
    expect(await lerHistoricoDoVisitante(admin, pedido())).toEqual([]);
  });

  it("conversa sem mensagem nenhuma: lista vazia", async () => {
    const { admin } = banco({ ...base, messages: [] });
    expect(await lerHistoricoDoVisitante(admin, pedido())).toEqual([]);
  });

  it("devolve no máximo as 50 mais recentes, da mais antiga para a mais nova", async () => {
    const mensagens = Array.from({ length: 60 }, (_, i) =>
      msg("conv-ana", ORG_A, { body: `n${i + 1}`, created_at: haMinutos(600 - i) }),
    );
    const { admin } = banco({ ...base, messages: mensagens });
    const historico = await lerHistoricoDoVisitante(admin, pedido());
    expect(historico).toHaveLength(LIMITE_DO_HISTORICO);
    expect(historico[0]!.texto).toBe("n11");
    expect(historico[49]!.texto).toBe("n60");
  });

  it("texto muito comprido é cortado no teto", async () => {
    const { admin } = banco({ ...base, messages: [msg("conv-ana", ORG_A, { body: "a".repeat(LIMITE_DO_TEXTO_NO_HISTORICO + 500) })] });
    expect((await lerHistoricoDoVisitante(admin, pedido()))[0]!.texto).toHaveLength(LIMITE_DO_TEXTO_NO_HISTORICO);
  });

  it("cada mensagem sai só com id, de, texto, em e o anexo: nada de metadata, contato ou conversa", async () => {
    const { admin } = banco({
      ...base,
      messages: [msg("conv-ana", ORG_A, { body: "oi", metadata: { webchat_aceite: { versao: "v1" }, interno: "SEGREDO" } })],
    });
    const [m] = await lerHistoricoDoVisitante(admin, pedido());
    expect(Object.keys(m!).sort()).toEqual(["de", "em", "id", "texto"]);
  });
});

describe("lerHistoricoDoVisitante: anexos", () => {
  const base = { conversations: [conversa("conv-ana", ORG_A, CS_A, ANA, "ct-ana")], contacts: [contato("ct-ana", ORG_A)] };
  const caminhoDaConversa = `${ORG_A}/conv-ana/foto.png`;

  it("imagem do atendimento volta com URL assinada, e só o caminho da própria conversa é assinado", async () => {
    const { admin, assinados } = banco({
      ...base,
      messages: [msg("conv-ana", ORG_A, { type: "image", body: "legenda", media_storage_path: caminhoDaConversa, media_mime: "image/png" })],
    });
    const [m] = await lerHistoricoDoVisitante(admin, pedido());
    expect(m!.anexo).toMatchObject({ tipo: "imagem", url: `https://storage.example.com/assinado/${caminhoDaConversa}` });
    expect(assinados).toEqual([caminhoDaConversa]);
  });

  it.each([
    ["de outra conversa", `${ORG_A}/conv-bia/foto.png`],
    ["de outra organização", `${ORG_B}/conv-ana/foto.png`],
    ["com volta de diretório", `${ORG_A}/conv-ana/../conv-bia/foto.png`],
  ])("caminho %s não é assinado: sai como arquivo indisponível", async (_nome, caminho) => {
    const { admin, assinados } = banco({
      ...base,
      messages: [msg("conv-ana", ORG_A, { type: "document", body: "", media_storage_path: caminho })],
    });
    const [m] = await lerHistoricoDoVisitante(admin, pedido());
    expect(m!.anexo).toBeUndefined();
    expect(m!.anexo_indisponivel).toBe(true);
    expect(assinados).toEqual([]);
  });

  it("falha ao assinar não derruba o histórico: a mensagem sai sem o arquivo, e as outras saem", async () => {
    const { admin } = banco(
      {
        ...base,
        messages: [
          msg("conv-ana", ORG_A, { body: "antes", created_at: haMinutos(3) }),
          msg("conv-ana", ORG_A, { type: "image", body: "foto", media_storage_path: caminhoDaConversa, created_at: haMinutos(2) }),
          msg("conv-ana", ORG_A, { body: "depois", created_at: haMinutos(1) }),
        ],
      },
      { assinar: () => null },
    );
    const historico = await lerHistoricoDoVisitante(admin, pedido());
    expect(historico.map((m) => m.texto)).toEqual(["antes", "foto", "depois"]);
    expect(historico[1]!.anexo).toBeUndefined();
    expect(historico[1]!.anexo_indisponivel).toBe(true);
  });

  it("as assinaturas saem em paralelo, e a ordem das mensagens não muda", async () => {
    let emAndamento = 0;
    let pico = 0;
    const lento = banco(
      {
        ...base,
        messages: Array.from({ length: 5 }, (_, i) =>
          msg("conv-ana", ORG_A, {
            type: "image",
            body: `foto ${i}`,
            media_storage_path: `${ORG_A}/conv-ana/foto-${i}.png`,
            created_at: haMinutos(10 - i),
          }),
        ),
      },
      {},
    );
    const assinar = (lento.admin as unknown as { storage: { from: () => { createSignedUrl: (c: string) => Promise<unknown> } } }).storage;
    const original = assinar.from().createSignedUrl;
    assinar.from = () => ({
      createSignedUrl: async (caminho: string) => {
        emAndamento += 1;
        pico = Math.max(pico, emAndamento);
        // A primeira demora mais que as outras: em série, a ordem de chegada seria a mesma; em
        // paralelo ela termina por último, e mesmo assim sai na posição dela.
        await new Promise((r) => setTimeout(r, caminho.endsWith("foto-0.png") ? 30 : 5));
        emAndamento -= 1;
        return original(caminho);
      },
    });
    const historico = await lerHistoricoDoVisitante(lento.admin, pedido());
    expect(pico).toBeGreaterThan(1);
    expect(historico.map((m) => m.texto)).toEqual(["foto 0", "foto 1", "foto 2", "foto 3", "foto 4"]);
    expect(historico.every((m) => m.anexo !== undefined)).toBe(true);
  });

  it("uma assinatura que lança não derruba as outras", async () => {
    const { admin } = banco(
      {
        ...base,
        messages: [
          msg("conv-ana", ORG_A, { type: "image", body: "boa", media_storage_path: `${ORG_A}/conv-ana/boa.png`, created_at: haMinutos(3) }),
          msg("conv-ana", ORG_A, { type: "image", body: "ruim", media_storage_path: `${ORG_A}/conv-ana/ruim.png`, created_at: haMinutos(2) }),
        ],
      },
      {
        assinar: (caminho) => {
          if (caminho.endsWith("ruim.png")) throw new Error("storage fora do ar");
          return `https://storage.example.com/assinado/${caminho}`;
        },
      },
    );
    const historico = await lerHistoricoDoVisitante(admin, pedido());
    expect(historico[0]!.anexo).toBeDefined();
    expect(historico[1]!.anexo).toBeUndefined();
    expect(historico[1]!.anexo_indisponivel).toBe(true);
  });

  it("anexo que a retenção já apagou (sem caminho e sem URL): arquivo indisponível", async () => {
    const { admin } = banco({ ...base, messages: [msg("conv-ana", ORG_A, { type: "document", body: "contrato" })] });
    const [m] = await lerHistoricoDoVisitante(admin, pedido());
    expect(m!.anexo_indisponivel).toBe(true);
  });
});
