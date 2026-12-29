/**
 * #5879 — MENCIONAR participantes (e "todos") ao responder em grupo.
 *
 * A leitura já existia (#3566): a menção que chega é gravada e a bolha mostra o
 * nome. O envio não existia: o `@` da resposta não abria lista, e um `@Fulano`
 * digitado saía como texto, sem notificar ninguém. Estes casos prendem o fio
 * inteiro, da tela ao transporte:
 *
 *   1. o compositor monta as opções (participantes + "todos") e troca cada
 *      `@Nome` escolhido por `@<dígitos>`, pela MESMA régua de posição da nota;
 *   2. o contrato da rota aceita a lista de JIDs e recusa o que não é JID;
 *   3. o handler só manda a lista em GRUPO e em TEXTO, grava `metadata.mentions`
 *      no formato da menção recebida (com o nome do CRM) e ignora a lista
 *      forjada no `metadata` do cliente;
 *   4. o adapter e o cliente do WAHA levam `mentions` ao `sendText` — e o
 *      corpo de quem não menciona ninguém continua byte a byte o de antes;
 *   5. a lista de participantes é lida na forma MEDIDA no WAHA real;
 *   6. o reenvio de uma mensagem que falhou marca as mesmas pessoas.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import {
  corpoComMencoesDoGrupo,
  ehMencaoDeGrupo,
  opcoesDeMencaoDoGrupo,
  type MembroDoGrupoNaTela,
} from "@/lib/grupos/mencao-no-compositor";
import {
  jidsDasMencoesGravadas,
  jidsDeMencao,
  mencoesDoReenvio,
  participanteDoJid,
} from "@/lib/grupos/mencao-no-envio";
import { completarPeloQueOGrupoJaViu } from "@/lib/grupos/rotulos-de-participantes";
import type * as RotulosDeParticipantes from "@/lib/grupos/rotulos-de-participantes";
import { lerMencoesDeGrupo, textoComMencoesResolvidas } from "@/lib/messaging/mencoes-de-grupo";
import { sendMessageSchema, type SendMessageInput } from "@/lib/schemas";
import { lerParticipantesDoGrupo } from "@/lib/waha/client";
import { criarDubleDoHandler } from "@/tests/helpers/duble-do-handler";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ createSignedUrl: vi.fn() }) } }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
// A função de verdade, só espiada: o caso do #6944 abaixo troca UMA chamada.
vi.mock("@/lib/grupos/rotulos-de-participantes", async (importOriginal) => {
  const original = await importOriginal<typeof RotulosDeParticipantes>();
  return { ...original, completarPeloQueOGrupoJaViu: vi.fn(original.completarPeloQueOGrupoJaViu) };
});

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";
const GRUPO = "120363000000000001@g.us";

/** Identificadores fictícios, no formato medido (LID de 13–15 dígitos). */
const ANA = { jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001", name: "Ana Souza" };
const BRUNO = { jid: "20000000000002@lid", lid: "20000000000002", phone: "+5511900000002", name: null };
const CARLA = { jid: "30000000000001@lid", lid: "30000000000001", phone: null, name: "Andréia Lima" };
const MEMBROS: MembroDoGrupoNaTela[] = [ANA, BRUNO, CARLA];

const t = (texto: string) => texto;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock("@/lib/waha/client");
  vi.resetModules();
});

// ─── 1. O compositor ─────────────────────────────────────────────────────────

describe("as opções do @ numa resposta em grupo", () => {
  it("'todos' vem primeiro, depois os participantes", () => {
    const opcoes = opcoesDeMencaoDoGrupo(MEMBROS, "", t);
    expect(opcoes.map((o) => o.rotulo)).toEqual(["todos", "Ana Souza", "+5511900000002", "Andréia Lima"]);
    expect(opcoes[0]?.membro.user_id).toBe("todos");
    expect(opcoes[0]?.detalhe, "o 'todos' precisa dizer o que faz").toBeTruthy();
  });

  it("quem não é contato aparece pelo telefone — nunca pelo LID", () => {
    const rotulos = opcoesDeMencaoDoGrupo(MEMBROS, "", t).map((o) => o.rotulo).join(" ");
    expect(rotulos).not.toContain(BRUNO.lid);
    expect(rotulos).toContain("+5511900000002");
  });

  it("a busca ignora acento e caixa, como o menu da nota", () => {
    expect(opcoesDeMencaoDoGrupo(MEMBROS, "andreia", t).map((o) => o.rotulo)).toEqual(["Andréia Lima"]);
    expect(opcoesDeMencaoDoGrupo(MEMBROS, "TOD", t).map((o) => o.rotulo)).toEqual(["todos"]);
  });

  it("sem participantes, 'todos' não aparece (não haveria a quem notificar)", () => {
    expect(opcoesDeMencaoDoGrupo([], "", t)).toEqual([]);
  });
});

describe("o corpo que sai do compositor", () => {
  it("cada @Nome escolhido vira @<dígitos>, e o JID vai na lista", () => {
    const texto = "@Ana Souza e @+5511900000002, segue o edital";
    const { corpo, mentions } = corpoComMencoesDoGrupo(
      texto,
      [
        { id: ANA.jid, nome: "Ana Souza", inicio: 0 },
        { id: BRUNO.jid, nome: "+5511900000002", inicio: 13 },
      ],
      MEMBROS,
    );
    expect(corpo).toBe(`@${ANA.lid} e @${BRUNO.lid}, segue o edital`);
    expect(mentions).toEqual([ANA.jid, BRUNO.jid]);
  });

  it("@todos fica escrito e põe o grupo inteiro na lista", () => {
    const { corpo, mentions } = corpoComMencoesDoGrupo(
      "@todos prazo amanhã",
      [{ id: "todos", nome: "todos", inicio: 0 }],
      MEMBROS,
    );
    expect(corpo).toBe("@todos prazo amanhã");
    expect(mentions).toEqual(MEMBROS.map((m) => m.jid));
  });

  it("quem teve o @Nome apagado não é mencionado", () => {
    const { corpo, mentions } = corpoComMencoesDoGrupo(
      "bom dia",
      [{ id: ANA.jid, nome: "Ana Souza", inicio: 0 }],
      MEMBROS,
    );
    expect(corpo).toBe("bom dia");
    expect(mentions).toEqual([]);
  });

  it("escolha da NOTA (user_id) não vira menção no WhatsApp", () => {
    const nota = { id: USER, nome: "Ana Souza", inicio: 0 };
    expect(ehMencaoDeGrupo(nota)).toBe(false);
    const { corpo, mentions } = corpoComMencoesDoGrupo("@Ana Souza oi", [nota], MEMBROS);
    expect(corpo).toBe("@Ana Souza oi");
    expect(mentions).toEqual([]);
  });

  it("dois participantes com o MESMO rótulo: a posição decide quem é quem", () => {
    const outraAna = { ...ANA, jid: "40000000000004@lid", lid: "40000000000004" };
    const { corpo, mentions } = corpoComMencoesDoGrupo(
      "@Ana Souza e @Ana Souza",
      [
        { id: outraAna.jid, nome: "Ana Souza", inicio: 13 },
        { id: ANA.jid, nome: "Ana Souza", inicio: 0 },
      ],
      [ANA, outraAna],
    );
    expect(corpo).toBe(`@${ANA.lid} e @${outraAna.lid}`);
    expect(new Set(mentions)).toEqual(new Set([ANA.jid, outraAna.jid]));
  });

  it("IDA E VOLTA: o corpo enviado, com as menções gravadas, mostra os nomes na bolha", () => {
    const { corpo, mentions } = corpoComMencoesDoGrupo(
      "@Ana Souza veja",
      [{ id: ANA.jid, nome: "Ana Souza", inicio: 0 }],
      MEMBROS,
    );
    const gravadas = mentions.map(participanteDoJid).map((m) => ({ ...m!, name: "Ana Souza" }));
    expect(textoComMencoesResolvidas(corpo, gravadas)).toBe("@Ana Souza veja");
  });
});

// ─── 2. O contrato da rota ───────────────────────────────────────────────────

describe("o campo `mentions` no envio", () => {
  const base = { conversation_id: CONV, type: "text", body: "oi" };

  it("aceita JIDs @lid e @c.us", () => {
    const r = sendMessageSchema.safeParse({ ...base, mentions: [ANA.jid, "5511900000001@c.us"] });
    expect(r.success).toBe(true);
  });

  it.each([["10000000000001"], ["abc@lid"], ["5511@g.us"], ["@lid"]])("recusa %s", (jid) => {
    expect(sendMessageSchema.safeParse({ ...base, mentions: [jid] }).success).toBe(false);
  });

  it("sem o campo, o corpo validado não ganha chave nova (hash de idempotência intacto)", () => {
    const r = sendMessageSchema.safeParse(base);
    expect(r.success && "mentions" in r.data).toBe(false);
  });
});

// ─── 3. As regras puras do envio ─────────────────────────────────────────────

describe("a régua da menção no envio", () => {
  it("jidsDeMencao tira repetição e descarta o malformado um a um", () => {
    expect(jidsDeMencao([ANA.jid, "lixo", ANA.jid, BRUNO.jid])).toEqual([ANA.jid, BRUNO.jid]);
  });

  it("participanteDoJid devolve o formato da menção recebida", () => {
    expect(participanteDoJid(ANA.jid)).toEqual({ lid: ANA.lid, phone: null, name: null });
    expect(participanteDoJid("5511900000001@c.us")).toEqual({ lid: null, phone: "+5511900000001", name: null });
    expect(participanteDoJid("123@c.us"), "telefone fora do E.164 não entra").toBeNull();
  });

  it("o reenvio reconstrói os JIDs a partir do que foi gravado", () => {
    const metadata = {
      mentions: [
        { lid: ANA.lid, phone: null, name: "Ana Souza" },
        { lid: null, phone: "+5511900000002", name: null },
      ],
    };
    expect(jidsDasMencoesGravadas(lerMencoesDeGrupo(metadata))).toEqual([ANA.jid, "5511900000002@c.us"]);
    expect(mencoesDoReenvio(metadata)).toEqual({ mentions: [ANA.jid, "5511900000002@c.us"] });
    expect(mencoesDoReenvio({}), "sem menção, o reenvio não ganha campo").toEqual({});
  });
});

// ─── 4. A lista de participantes, na forma medida ────────────────────────────

describe("a leitura dos participantes do grupo", () => {
  it("v2 (medida no WAHA 2026.11.1): `{ id: <lid>@lid, pn: <tel>@c.us, role }`", () => {
    expect(
      lerParticipantesDoGrupo([
        { id: "10000000000001@lid", pn: "5511900000001@c.us", role: "participant" },
        { id: "20000000000002@lid", pn: "5511900000002@c.us", role: "admin" },
      ]),
    ).toEqual([
      { jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001" },
      { jid: "20000000000002@lid", lid: "20000000000002", phone: "+5511900000002" },
    ]);
  });

  it("v1: `{ id, phoneNumber: <tel>@s.whatsapp.net, admin }` e telefone ausente", () => {
    expect(
      lerParticipantesDoGrupo([
        { id: "10000000000001@lid", phoneNumber: "5511900000001@s.whatsapp.net", admin: null },
        { id: "30000000000001@lid", admin: "superadmin" },
      ]),
    ).toEqual([
      { jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001" },
      { jid: "30000000000001@lid", lid: "30000000000001", phone: null },
    ]);
  });

  it("grupo legado endereçado por telefone vira @c.us", () => {
    expect(lerParticipantesDoGrupo([{ id: "5511900000001@s.whatsapp.net" }])).toEqual([
      { jid: "5511900000001@c.us", lid: null, phone: "+5511900000001" },
    ]);
  });

  it("item fora do formato é descartado; resposta que não é lista vira lista vazia", () => {
    expect(lerParticipantesDoGrupo([null, { id: 12 }, { id: "x@lid" }, "a"])).toEqual([]);
    expect(lerParticipantesDoGrupo({ erro: true })).toEqual([]);
  });
});

// ─── 5. O cliente e o adapter do WAHA ────────────────────────────────────────

function espiaoDoFetch() {
  const pedidos: Array<{ url: string; corpo: Record<string, unknown> | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: { body?: string }) => {
      pedidos.push({ url: String(url), corpo: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null });
      return new Response(JSON.stringify([{ id: "10000000000001@lid", pn: "5511900000001@c.us" }]), { status: 200 });
    }),
  );
  return pedidos;
}

describe("o cliente do WAHA", () => {
  it("`sendText` leva `mentions` quando há menção", async () => {
    const pedidos = espiaoDoFetch();
    const { WahaClient } = await import("@/lib/waha/client");
    await new WahaClient("http://waha", "chave").sendMessage("s1", GRUPO, `@${ANA.lid} oi`, null, [ANA.jid]);
    expect(pedidos[0]?.corpo?.mentions).toEqual([ANA.jid]);
  });

  it("CONTROLE: sem menção (ou lista vazia), o corpo é o de antes", async () => {
    const pedidos = espiaoDoFetch();
    const { WahaClient } = await import("@/lib/waha/client");
    const c = new WahaClient("http://waha", "chave");
    await c.sendMessage("s1", GRUPO, "oi");
    await c.sendMessage("s1", GRUPO, "oi", null, []);
    expect(Object.keys(pedidos[0]?.corpo ?? {})).toEqual(["session", "chatId", "text"]);
    expect(Object.keys(pedidos[1]?.corpo ?? {})).toEqual(["session", "chatId", "text"]);
  });

  it("a lista de participantes vem da rota v2 do grupo", async () => {
    const pedidos = espiaoDoFetch();
    const { WahaClient } = await import("@/lib/waha/client");
    const lista = await new WahaClient("http://waha", "chave").participantesDoGrupo("s1", GRUPO);
    expect(pedidos[0]?.url).toBe(`http://waha/api/s1/groups/${encodeURIComponent(GRUPO)}/participants/v2`);
    expect(lista).toEqual([{ jid: "10000000000001@lid", lid: "10000000000001", phone: "+5511900000001" }]);
  });
});

describe("o adapter do canal por QR", () => {
  async function adapterComClienteDublado() {
    const chamadas: unknown[][] = [];
    vi.doMock("@/lib/waha/client", async (orig) => ({
      ...(await orig<Record<string, unknown>>()),
      getWahaClient: () => ({
        sendMessage: (...a: unknown[]) => {
          chamadas.push(a);
          return Promise.resolve({ id: "3EB0ABC" });
        },
        sendSeen: () => Promise.resolve({}),
      }),
    }));
    vi.resetModules();
    const { wahaAdapter } = await import("@/lib/channels/adapters/waha");
    return { wahaAdapter, chamadas };
  }

  it("`envelope.mentions` chega ao 5º argumento do envio", async () => {
    const { wahaAdapter, chamadas } = await adapterComClienteDublado();
    await wahaAdapter.send({
      organizationId: ORG,
      sessionRef: "s1",
      to: GRUPO,
      kind: "text",
      body: `@${ANA.lid} oi`,
      mentions: [ANA.jid],
    });
    expect(chamadas[0]?.[4], "o adapter ignorou a menção").toEqual([ANA.jid]);
  });

  it("CONTROLE: sem menção, o 5º argumento é null", async () => {
    const { wahaAdapter, chamadas } = await adapterComClienteDublado();
    await wahaAdapter.send({ organizationId: ORG, sessionRef: "s1", to: GRUPO, kind: "text", body: "oi" });
    expect(chamadas[0]?.[4]).toBeNull();
  });
});

// ─── 6. O handler de envio ───────────────────────────────────────────────────

function wahaRespondendo() {
  vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
  vi.stubEnv("WAHA_API_KEY", "test-key");
  const corpos: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init?: { body?: string }) => {
      if (init?.body) corpos.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(JSON.stringify({ id: { id: "3EB0ABCDEF0123456789" } }), { status: 200 });
    }),
  );
  return corpos;
}

function duble(isGroup: boolean) {
  return criarDubleDoHandler({
    contatos: [
      { organization_id: ORG, wa_lid: ANA.lid, name: "Ana Souza", display_name: null, phone_number: ANA.phone },
      { organization_id: "outra-org", wa_lid: BRUNO.lid, name: "De outra empresa", display_name: null, phone_number: null },
    ],
    conversation: {
      id: CONV,
      organization_id: ORG,
      contact_id: CONTACT,
      channel_session_id: SESSION,
      is_group: isGroup,
      group_chat_id: isGroup ? GRUPO : null,
      contacts: { phone_number: "+5511900000009", wa_identity: null, wa_lid: null, is_blocked: false },
      channel_sessions: {
        provider: "waha",
        waha_session_name: "default",
        status: "WORKING",
        archived_at: null,
        metadata: {},
      },
    },
  });
}

const ctx: HandlerCtx = { organization_id: ORG, actor: { type: "user", id: USER }, requestId: "req-5879" };

function envioDeTexto(extra: Partial<SendMessageInput>): SendMessageInput {
  return { conversation_id: CONV, type: "text", body: `@${ANA.lid} segue o edital`, ...extra } as SendMessageInput;
}

const sendText = (corpos: Record<string, unknown>[]) => corpos.find((c) => "text" in c && "chatId" in c);

describe("o handler de envio", () => {
  it("em GRUPO, a lista vai ao transporte e a linha grava `metadata.mentions`", async () => {
    const corpos = wahaRespondendo();
    const { supabase, capturas } = duble(true);

    await sendMessageHandler(supabase, ctx, envioDeTexto({ mentions: [ANA.jid] }));

    expect(sendText(corpos)?.mentions, "a menção não saiu para o WhatsApp").toEqual([ANA.jid]);
    const linha = capturas.inserts.messages?.at(-1);
    const gravadas = lerMencoesDeGrupo(linha?.metadata);
    expect(gravadas, "a linha enviada guarda a menção no formato da recebida, com o nome do CRM").toEqual([
      { lid: ANA.lid, phone: null, name: "Ana Souza" },
    ]);
  });

  it("o nome vem SÓ da própria empresa; quem não é contato fica sem nome", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble(true);

    await sendMessageHandler(
      supabase,
      ctx,
      envioDeTexto({ body: `@${BRUNO.lid} oi`, mentions: [BRUNO.jid] }),
    );

    expect(lerMencoesDeGrupo(capturas.inserts.messages?.at(-1)?.metadata)).toEqual([
      { lid: BRUNO.lid, phone: null, name: null },
    ]);
  });

  it("#6944: quem não é contato, mas já escreveu no grupo, sai com o nome visto NESTA conversa", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble(true);
    vi.mocked(completarPeloQueOGrupoJaViu).mockImplementationOnce(async (_db, _org, _conversa, participantes) =>
      participantes.map((m) => (m.lid === BRUNO.lid && m.name === null ? { ...m, name: "Bruno do grupo" } : m)),
    );

    await sendMessageHandler(supabase, ctx, envioDeTexto({ body: `@${BRUNO.lid} oi`, mentions: [BRUNO.jid] }));

    expect(completarPeloQueOGrupoJaViu).toHaveBeenCalledWith(supabase, ORG, CONV, [
      { lid: BRUNO.lid, phone: null, name: null },
    ]);
    expect(lerMencoesDeGrupo(capturas.inserts.messages?.at(-1)?.metadata)).toEqual([
      { lid: BRUNO.lid, phone: null, name: "Bruno do grupo" },
    ]);
  });

  it("#6944: a leitura de verdade do nome visto roda na conversa do envio, com a janela de 90 dias", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble(true);

    await sendMessageHandler(supabase, ctx, envioDeTexto({ body: `@${BRUNO.lid} oi`, mentions: [BRUNO.jid] }));

    // Sem `gte` no dublê a cadeia estoura antes deste registro, e a falha é engolida pelo log.
    expect(capturas.filtros.messages).toContainEqual({ coluna: "metadata->group_sender->>lid", valor: BRUNO.lid });
    expect(capturas.filtros.messages).toContainEqual({
      coluna: "sent_at",
      valor: expect.stringMatching(/^gte:\d{4}-\d{2}-\d{2}T/),
    });
  });

  it("a prévia da lista da Inbox mostra o nome, não o número", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble(true);

    await sendMessageHandler(supabase, ctx, envioDeTexto({ mentions: [ANA.jid] }));

    const previa = capturas.patches.conversations?.map((p) => p.last_message_preview).find(Boolean);
    expect(previa).toBe("@Ana Souza segue o edital");
  });

  it("fora de grupo, a lista é ignorada — sem recusa e sem campo no transporte", async () => {
    const corpos = wahaRespondendo();
    const { supabase, capturas } = duble(false);

    await sendMessageHandler(supabase, ctx, envioDeTexto({ mentions: [ANA.jid] }));

    expect(Object.keys(sendText(corpos) ?? {})).not.toContain("mentions");
    expect(lerMencoesDeGrupo(capturas.inserts.messages?.at(-1)?.metadata)).toEqual([]);
  });

  it("menção forjada no `metadata` do cliente não é gravada", async () => {
    wahaRespondendo();
    const { supabase, capturas } = duble(true);

    await sendMessageHandler(
      supabase,
      ctx,
      envioDeTexto({ metadata: { mentions: [{ lid: BRUNO.lid, phone: null, name: "Diretor" }] } }),
    );

    expect(lerMencoesDeGrupo(capturas.inserts.messages?.at(-1)?.metadata)).toEqual([]);
  });

  it("CONTROLE: em grupo e sem menção, o envio é o de antes", async () => {
    const corpos = wahaRespondendo();
    const { supabase } = duble(true);

    await sendMessageHandler(supabase, ctx, envioDeTexto({ body: "bom dia" }));

    expect(Object.keys(sendText(corpos) ?? {})).not.toContain("mentions");
  });
});

// ─── 7. A tabela de capacidade não diverge dos adapters ─────────────────────

describe("quem menciona em grupo", () => {
  it("a tabela da tela (`canalMencionaEmGrupo`) é exatamente quem implementa `participantesDoGrupo`", async () => {
    vi.resetModules();
    const { getAdapter, PROVIDERS_DE_MENSAGEM } = await import("@/lib/channels");
    const { canalMencionaEmGrupo, provedoresQueMencionamEmGrupo } = await import("@/lib/channels/mencao-em-grupo");
    const pelosAdapters = PROVIDERS_DE_MENSAGEM.filter(
      (p) => typeof getAdapter(p).participantesDoGrupo === "function",
    );
    expect([...provedoresQueMencionamEmGrupo()].sort()).toEqual([...pelosAdapters].sort());
    expect(canalMencionaEmGrupo(null)).toBe(false);
    expect(canalMencionaEmGrupo("desconhecido")).toBe(false);
  });
});

