// @vitest-environment node
/**
 * A MENSAGEM AGENDADA NUM GRUPO SAI NO GRUPO (#7226).
 *
 * O envio agendado procurava de novo uma conversa pelo contato, e essa busca
 * (`fn_service_begin`) só enxerga conversa individual: para o contato de um
 * grupo ela criava uma, sem telefone, e a mensagem morria em
 * `missing_phone_number`. A escolha da conversa conectada também não separava
 * grupo de individual e podia trocar o grupo pela conversa que sobrou.
 *
 * Tudo aqui é código real — rota do cron, escolha da conversa, envio e
 * `sendMessageHandler` — sobre tabelas em memória que APLICAM os filtros. A
 * `fn_service_begin` do dublê faz o que a do banco faz: ignora grupo e cria a
 * individual quando não acha. O que se conta é o que chega ao provedor.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/cron/mensagens-agendadas/route";
import { agendadaSeraBarradaPeloModoDeTeste } from "@/lib/agendamento-mensagem/modo-de-teste";

type Linha = Record<string, unknown>;

const b = vi.hoisted(() => ({
  t: {} as Record<string, Array<Record<string, unknown>>>,
  copias: [] as Array<{ origem: string; destino: string }>,
  servicosAbertos: 0,
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco() }));

const ORG = "11111111-1111-4111-8111-111111111111";
const GRUPO = "22222222-2222-4222-8222-222222222222";
const GRUPO_NOVO = "22222222-2222-4222-8222-22222222222b";
const SOBRA = "22222222-2222-4222-8222-2222222222ff";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const SESSAO = "44444444-4444-4444-8444-444444444444";
const SESSAO_NOVA = "44444444-4444-4444-8444-44444444444b";
const AG = "66666666-6666-4666-8666-666666666666";
const CHAT = "120363000000000001@g.us";
const NUMERO = "+5511300000000";
const AGORA = new Date("2026-12-28T12:00:00.000Z");

function comEmbutidos(tabela: string, l: Linha): Linha {
  const achar = (t: string, id: unknown) => b.t[t]!.find((x) => x.id === id) ?? null;
  if (tabela === "conversations")
    return { ...l, contacts: achar("contacts", l.contact_id), channel_sessions: achar("channel_sessions", l.channel_session_id) };
  if (tabela === "mensagens_agendadas") return { ...l, organizations: achar("organizations", l.organization_id) };
  return { ...l };
}

function banco() {
  return {
    from(tabela: string) {
      const linhas = (b.t[tabela] ??= []);
      const filtros: Array<(l: Linha) => boolean> = [];
      let acao: "ler" | "inserir" | "alterar" | "apagar" = "ler";
      let dados: Linha = {};
      const executar = (): { data: Linha[] | null; error: { code: string; message: string } | null } => {
        if (acao === "inserir") {
          const nova = { id: `${tabela}-${linhas.length + 1}`, status: "queued", metadata: {}, ...dados };
          if (linhas.some((l) => l.id === nova.id)) return { data: null, error: { code: "23505", message: "duplicate key" } };
          linhas.push(nova);
          return { data: [{ ...nova }], error: null };
        }
        const alvo = linhas.filter((l) => filtros.every((f) => f(comEmbutidos(tabela, l))));
        if (acao === "alterar") for (const l of alvo) Object.assign(l, dados);
        if (acao === "apagar") b.t[tabela] = linhas.filter((l) => !alvo.includes(l));
        return { data: alvo.map((l) => comEmbutidos(tabela, l)), error: null };
      };
      const uma = async () => {
        const r = executar();
        return { data: r.data?.[0] ?? null, error: r.error };
      };
      const valor = (l: Linha, c: string): unknown =>
        c.split(".").reduce<unknown>((v, k) => (v as Linha | null | undefined)?.[k], l);
      const q: Record<string, unknown> = {
        insert: (d: Linha) => ((acao = "inserir"), (dados = d), q),
        update: (d: Linha) => ((acao = "alterar"), (dados = d), q),
        delete: () => ((acao = "apagar"), q),
        eq: (c: string, v: unknown) => (filtros.push((l) => valor(l, c) === v), q),
        neq: (c: string, v: unknown) => (filtros.push((l) => valor(l, c) !== v), q),
        is: (c: string, v: unknown) => (filtros.push((l) => (valor(l, c) ?? null) === v), q),
        in: (c: string, v: unknown[]) => (filtros.push((l) => v.includes(valor(l, c))), q),
        lte: (c: string, v: string) => (filtros.push((l) => String(valor(l, c)) <= v), q),
        gte: (c: string, v: string) => (filtros.push((l) => String(valor(l, c)) >= v), q),
        // Só a trava do cron usa `or`: livre ou vencida.
        or: (e: string) => {
          const corte = e.split("claimed_until.lt.")[1];
          if (corte) filtros.push((l) => l.claimed_until == null || String(l.claimed_until) < corte);
          return q;
        },
        maybeSingle: uma,
        single: uma,
        then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
          Promise.resolve().then(executar).then(ok, falha),
      };
      for (const m of ["select", "order", "limit", "not", "like"]) q[m] = () => q;
      return q;
    },
    rpc: async (nome: string, a: Record<string, unknown> = {}) => {
      const conversas = b.t.conversations!;
      const fronteira = (c: Linha) => ({
        organization_id: ORG, contact_id: c.contact_id, conversation_id: c.id,
        service_revision: 1, demanda_id: null, demanda_revision: null,
        status: "open", demanda_fechada_em: null, service_started_at: AGORA.toISOString(),
      });
      if (nome === "fn_service_begin") {
        b.servicosAbertos++;
        let c = conversas.find((x) => x.contact_id === a.p_contact && !x.is_group && x.channel_session_id === a.p_session);
        if (!c) {
          c = conversa({ id: SOBRA, is_group: false, group_chat_id: null, channel_session_id: a.p_session });
          conversas.push(c);
        }
        return { data: fronteira(c), error: null };
      }
      if (nome === "fn_service_boundary") {
        const c = conversas.find((x) => x.id === a.p_conversation);
        return { data: c ? fronteira(c) : null, error: null };
      }
      return { data: null, error: null };
    },
    storage: {
      from: () => ({
        copy: async (origem: string, destino: string) => (b.copias.push({ origem, destino }), { error: null }),
        createSignedUrl: async (caminho: string) => ({ data: { signedUrl: `https://midia.example/${caminho}` }, error: null }),
      }),
    },
  } as never;
}

function conversa(p: Linha = {}): Linha {
  return {
    id: GRUPO, organization_id: ORG, contact_id: CONTATO, channel_session_id: SESSAO, status: "open",
    is_group: true, group_chat_id: CHAT, provider_conversation_id: null, metadata: {},
    last_inbound_at: "2026-12-20T10:00:00.000Z", created_at: "2026-12-01T10:00:00.000Z", ...p,
  };
}

/** A individual que o defeito deixou: nome do grupo, sem telefone, criada depois da última mensagem do grupo. */
const sobra = (p: Linha = {}) =>
  conversa({ id: SOBRA, is_group: false, group_chat_id: null, last_inbound_at: null, created_at: "2026-12-27T10:00:00.000Z", ...p });

function sessao(p: Linha = {}): Linha {
  return {
    id: SESSAO, organization_id: ORG, provider: "waha", waha_session_name: "default", status: "WORKING",
    phone_number: NUMERO, archived_at: null, metadata: {}, last_status_change_at: null, ...p,
  };
}

function agendar(p: Linha = {}) {
  b.t.mensagens_agendadas = [{
    id: AG, organization_id: ORG, contact_id: CONTATO, conversation_id: GRUPO, channel_session_id: SESSAO,
    created_by_user_id: "u1", body: "Reunião às 15h", media_storage_path: null, media_filename: null, media_mime: null,
    media_size_bytes: null, scheduled_at: "2026-12-28T11:59:00.000Z", se_desconectado: "esperar", recorrencia: "nenhuma",
    intervalo_dias: null, inicio_local: null, termino_local: null, tz: "UTC", status: "agendada", motivo: null,
    message_id: null, claimed_until: null, updated_at: "2026-12-28T10:00:00.000Z", ...p,
  }];
}

const ag = () => b.t.mensagens_agendadas![0]!;
const mensagens = () => b.t.messages!;
const idsDasConversas = () => b.t.conversations!.map((c) => c.id);

/** O que chegou ao provedor: rota e destino. */
let enviados: Array<{ rota: string; chatId: unknown }>;
let provedorRecusa: boolean;

async function tick() {
  const r = await GET(new NextRequest("http://localhost/api/v1/cron/mensagens-agendadas"));
  expect(r.status).toBe(200);
  return ((await r.json()) as { data: Record<string, number> }).data;
}

beforeEach(() => {
  vi.useFakeTimers({ now: AGORA, toFake: ["Date"] });
  vi.stubEnv("WAHA_API_BASE_URL", "http://localhost:3030");
  vi.stubEnv("WAHA_API_KEY", "chave");
  b.copias.length = 0;
  b.servicosAbertos = 0;
  b.t = {
    organizations: [{ id: ORG, status: "active", settings: {} }],
    user_organizations: [{ organization_id: ORG, user_id: "u1", role: "agent", revoked_at: null }],
    contacts: [{
      id: CONTATO, organization_id: ORG, kind: "whatsapp_group", source_metadata: { group_chat_id: CHAT },
      phone_number: null, wa_identity: null, wa_lid: null, social_identity: null, is_blocked: false, is_personal: false,
    }],
    channel_sessions: [sessao()],
    conversations: [conversa()],
    messages: [],
    mensagens_agendadas_envios: [],
  };
  enviados = [];
  provedorRecusa = false;
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: { body?: unknown }) => {
    const rota = new URL(String(url)).pathname;
    if (!rota.startsWith("/api/send") || rota === "/api/sendSeen") return Response.json({});
    if (provedorRecusa) return Response.json({ message: "recusado" }, { status: 422 });
    enviados.push({ rota, chatId: (JSON.parse(String(init?.body)) as Linha).chatId });
    return Response.json({ key: { id: `ENVIO-${enviados.length}` } });
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("mensagem agendada em grupo (#7226)", () => {
  it("sai no grupo e não cria conversa individual", async () => {
    agendar();
    expect(await tick()).toMatchObject({ encaminhadas: 1, falhas: 0 });
    expect(enviados).toEqual([{ rota: "/api/sendText", chatId: CHAT }]);
    expect(idsDasConversas()).toEqual([GRUPO]);
    expect(b.servicosAbertos).toBe(0);
    expect(mensagens()).toEqual([expect.objectContaining({ id: AG, conversation_id: GRUPO, status: "sent" })]);
    expect(ag()).toMatchObject({ status: "encaminhada", conversation_id: GRUPO, message_id: AG });
  });

  it("a conversa individual que o defeito deixou não toma o lugar do grupo, e continua lá", async () => {
    b.t.conversations!.push(sobra());
    agendar();
    await tick();
    expect(enviados.map((e) => e.chatId)).toEqual([CHAT]);
    expect(idsDasConversas()).toEqual([GRUPO, SOBRA]);
  });

  it("agendamento que o defeito já tinha levado para a conversa individual volta ao grupo, com o anexo", async () => {
    b.t.conversations!.push(sobra());
    agendar({ conversation_id: SOBRA, body: "", media_storage_path: `${ORG}/${SOBRA}/out-a.pdf`, media_filename: "a.pdf", media_mime: "application/pdf" });
    await tick();
    expect(enviados.map((e) => e.chatId)).toEqual([CHAT]);
    expect(ag()).toMatchObject({ status: "encaminhada", conversation_id: GRUPO, media_storage_path: `${ORG}/${GRUPO}/out-a.pdf` });
  });

  it("número reconectado por QR: sai pelo mesmo grupo na conexão nova, nunca pela individual", async () => {
    b.t.channel_sessions = [sessao({ status: "STOPPED" }), sessao({ id: SESSAO_NOVA })];
    b.t.conversations = [
      conversa(),
      conversa({ id: GRUPO_NOVO, channel_session_id: SESSAO_NOVA, last_inbound_at: "2026-12-26T10:00:00.000Z" }),
      sobra({ channel_session_id: SESSAO_NOVA }),
    ];
    agendar();
    await tick();
    expect(enviados.map((e) => e.chatId)).toEqual([CHAT]);
    expect(ag()).toMatchObject({ status: "encaminhada", conversation_id: GRUPO_NOVO, channel_session_id: SESSAO_NOVA });
  });

  it("reconectado, mas o grupo ainda não existe na conexão nova: espera em vez de sair pela individual", async () => {
    b.t.channel_sessions = [sessao({ status: "STOPPED" }), sessao({ id: SESSAO_NOVA })];
    b.t.conversations!.push(sobra({ channel_session_id: SESSAO_NOVA }));
    agendar();
    expect(await tick()).toMatchObject({ esperando: 1, encaminhadas: 0, falhas: 0 });
    expect(enviados).toEqual([]);
    expect(ag()).toMatchObject({ status: "agendada", conversation_id: GRUPO });
  });

  it("anexo sai no grupo, sem copiar o arquivo", async () => {
    agendar({ media_storage_path: `${ORG}/${GRUPO}/out-a.pdf`, media_filename: "a.pdf", media_mime: "application/pdf" });
    expect(await tick()).toMatchObject({ encaminhadas: 1, falhas: 0 });
    expect(enviados).toEqual([{ rota: "/api/sendFile", chatId: CHAT }]);
    expect(b.copias).toEqual([]);
    expect(mensagens()[0]).toMatchObject({ conversation_id: GRUPO, type: "document" });
  });

  it("mensagem recorrente: cada ocorrência sai uma vez no grupo, e a série segue nele", async () => {
    agendar({ recorrencia: "diaria", inicio_local: "2026-12-27T11:59" });
    await tick();
    expect(ag()).toMatchObject({ status: "agendada", conversation_id: GRUPO });
    vi.setSystemTime(new Date(Date.parse(String(ag().scheduled_at)) + 30_000));
    await tick();
    expect(enviados.map((e) => e.chatId)).toEqual([CHAT, CHAT]);
    expect(new Set(mensagens().map((m) => m.id)).size).toBe(2);
    expect(b.t.mensagens_agendadas_envios!.map((o) => [o.conversation_id, o.status])).toEqual([
      [GRUPO, "encaminhada"], [GRUPO, "encaminhada"],
    ]);
    expect(idsDasConversas()).toEqual([GRUPO]);
  });

  it("repetir a mesma ocorrência não manda de novo", async () => {
    agendar();
    await tick();
    // O envio saiu, mas o desfecho se perdeu: a linha volta para a fila.
    Object.assign(ag(), { status: "agendada", message_id: null, claimed_until: null });
    expect(await tick()).toMatchObject({ encaminhadas: 1 });
    expect(enviados).toHaveLength(1);
    expect(mensagens()).toHaveLength(1);
  });

  it("empresa suspensa durante o envio: nada sai e o agendamento espera", async () => {
    agendar();
    // Operante na seleção do lote, suspensa quando o envio relê a organização.
    b.t.organizations![0] = { id: ORG, settings: {}, lidas: 0, get status() { return (this.lidas as number)++ < 2 ? "active" : "suspended"; } } as Linha;
    await tick();
    expect(enviados).toEqual([]);
    expect(mensagens()).toEqual([]);
    expect(ag()).toMatchObject({ status: "agendada", claimed_until: null, motivo: null });
  });

  it("número em modo de teste: barrada, com o motivo na conversa do grupo, e o aviso ao agendar concorda", async () => {
    b.t.conversations!.push(sobra());
    b.t.channel_sessions = [sessao({ metadata: { ai_gate: "allowlist", ai_gate_mode: "pre_go_live", ai_test_phone_numbers: ["+5511999998888"] } })];
    agendar();
    expect(await agendadaSeraBarradaPeloModoDeTeste(banco(), {
      organizationId: ORG, conversationId: GRUPO, contactId: CONTATO, channelSessionId: SESSAO,
    })).toBe(true);
    expect(await tick()).toMatchObject({ falhas: 1 });
    expect(enviados).toEqual([]);
    expect(mensagens()).toEqual([expect.objectContaining({ conversation_id: GRUPO, status: "failed", error_code: "pre_go_live" })]);
  });

  it("provedor recusou: o motivo fica na mensagem do grupo e no agendamento do grupo", async () => {
    provedorRecusa = true;
    agendar();
    expect(await tick()).toMatchObject({ falhas: 1 });
    expect(mensagens()).toEqual([expect.objectContaining({ conversation_id: GRUPO, status: "failed", error_code: expect.any(String) })]);
    expect(ag()).toMatchObject({ status: "falhou", motivo: "envio_recusado", conversation_id: GRUPO });
  });

  it("dois grupos no mesmo contato (contatos mesclados): sai no grupo em que foi agendada", async () => {
    b.t.conversations!.push(conversa({ id: GRUPO_NOVO, group_chat_id: "120363000000000002@g.us", last_inbound_at: "2026-12-27T10:00:00.000Z" }));
    agendar();
    await tick();
    expect(enviados.map((e) => e.chatId)).toEqual([CHAT]);
  });
});

describe("ficha de grupo que absorveu a de uma pessoa (#7226)", () => {
  /** O que `fn_mesclar_contatos` deixa: telefone herdado, `mesclado_de` e a conversa da pessoa na ficha do grupo. */
  function juntarComPessoa(daPessoa: Linha) {
    Object.assign(b.t.contacts![0]!, {
      phone_number: "+5511988887777",
      source_metadata: { group_chat_id: CHAT, mesclado_de: ["99999999-9999-4999-8999-999999999999"] },
    });
    b.t.conversations = [
      conversa({ last_inbound_at: "2026-12-27T10:00:00.000Z" }),
      conversa({ id: "da-pessoa", is_group: false, group_chat_id: null, ...daPessoa }),
    ];
  }

  it("agendada para a pessoa, que já escreveu: sai para o telefone dela, nunca no grupo", async () => {
    juntarComPessoa({});
    agendar({ conversation_id: "da-pessoa" });
    expect(await tick()).toMatchObject({ encaminhadas: 1, falhas: 0 });
    expect(enviados).toHaveLength(1);
    expect(String(enviados[0]!.chatId)).toMatch(/@c\.us$/);
    expect(ag()).toMatchObject({ status: "encaminhada", conversation_id: "da-pessoa" });
  });

  it.each([
    ["esperar", { esperando: 1 }, { status: "agendada" }],
    ["cancelar", { canceladas: 1 }, { status: "cancelada", motivo: "numero_desconectado" }],
  ])("conversa individual sem mensagem recebida: nada sai, vale a opção de %s", async (opcao, resumo, linha) => {
    juntarComPessoa({ last_inbound_at: null });
    agendar({ conversation_id: "da-pessoa", se_desconectado: opcao });
    expect(await tick()).toMatchObject({ encaminhadas: 0, falhas: 0, ...resumo });
    expect(enviados).toEqual([]);
    expect(ag()).toMatchObject({ conversation_id: "da-pessoa", ...linha });
  });

  it("agendada no grupo: continua saindo no grupo", async () => {
    juntarComPessoa({ last_inbound_at: "2026-12-28T10:00:00.000Z" });
    agendar();
    await tick();
    expect(enviados.map((e) => e.chatId)).toEqual([CHAT]);
  });
});

describe("conversa individual segue igual (#7226)", () => {
  it("abre o atendimento e sai para o telefone, mesmo com um grupo mais recente no contato", async () => {
    Object.assign(b.t.contacts![0]!, { kind: "person", source_metadata: {}, phone_number: "+5511988887777" });
    b.t.conversations = [
      conversa({ id: "individual", is_group: false, group_chat_id: null }),
      conversa({ last_inbound_at: "2026-12-27T10:00:00.000Z" }),
    ];
    agendar({ conversation_id: "individual" });
    expect(await tick()).toMatchObject({ encaminhadas: 1 });
    expect(b.servicosAbertos).toBe(1);
    expect(enviados).toHaveLength(1);
    expect(String(enviados[0]!.chatId)).toMatch(/@c\.us$/);
    expect(ag()).toMatchObject({ conversation_id: "individual" });
  });
});
