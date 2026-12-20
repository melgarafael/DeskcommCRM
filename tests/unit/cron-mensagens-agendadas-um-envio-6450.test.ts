// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { criarDubleDoHandler, type LinhaDoDuble } from "@/tests/helpers/duble-do-handler";

/**
 * UM ENVIO POR AGENDAMENTO (POR OCORRÊNCIA) MESMO QUANDO A TRAVA VENCE (#6450).
 *
 * ─── O que continua duplicando depois do #6505 ──────────────────────────────
 *
 * O #6505 fez a trava contar do claim e ganhou uma batida (`comLeaseVivo`) que a
 * renova enquanto o envio roda. Sobram dois casos medidos na issue:
 *
 *  1. envio preso além do teto da batida (900 s): a última renovação é aos 800 s,
 *     a trava vence aos 1.100 s e a rodada seguinte pega a linha com a mensagem
 *     ainda `queued` no provedor — e chama o provedor de novo;
 *  2. o envio termina, mas a marcação de `sent` e a gravação do desfecho falham
 *     as duas: a trava vence, a linha de `messages` segue `queued` e a rodada
 *     seguinte manda de novo.
 *
 * Nos dois, a rodada B reencontra a MESMA linha de `messages` pelo id fixo da
 * ocorrência (`internalMessageId`), no replay do 23505. O `sendMessageHandler`
 * só devolve sem chamar o provedor quando a linha está `sent`/`delivered`/`read`/
 * `failed` — com `queued`, ele segue até o transporte.
 *
 * ─── O contrato que este teste trava ────────────────────────────────────────
 *
 * O envio de uma ocorrência agendada é idempotente pelo id da linha: se a linha
 * já existe, o replay NÃO chama o provedor de novo, qualquer que seja o status
 * (inclusive `queued`/`sending`). O provedor é contado no `fetch` do adapter WAHA,
 * como na bancada da issue; o resto é código real — rota do cron, claim, batida,
 * `encaminharAgendamento`, `sendMessageHandler` e o dublê de banco do handler.
 *
 * Controles que já passavam e seguem iguais: duas rodadas em série = 1 envio;
 * trava ainda válida = a rodada B processa 0 e não chama o provedor; T1 (só o
 * desfecho falha) = 1 envio.
 *
 * ─── O custo declarado ──────────────────────────────────────────────────────
 *
 * `queued` também é o estado de um processo que morreu entre o INSERT e o envio.
 * Com este contrato, a rodada seguinte deixa de reenviá-lo sozinha: a ocorrência
 * é fechada apontando para a linha existente, e quem a recupera é o vigia do
 * WAHA (`redriveQueued`); o reenvio manual não alcança mensagem de automação
 * (lib/messaging/reenvio.ts:82). É a troca que a issue pede: melhor não sair do
 * que sair duas vezes.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const USER = "55555555-5555-4555-8555-555555555555";
const AG = "66666666-6666-4666-8666-666666666666";
const WAHA_BASE = "http://localhost:3030";
const T0 = new Date("2026-06-01T12:00:00.000Z");
const iso = (ms: number): string => new Date(ms).toISOString();
const base = T0.getTime();

type Resumo = {
  processadas: number;
  encaminhadas: number;
  falhas: number;
  canceladas: number;
  esperando: number;
};

type Agendamento = {
  id: string;
  organization_id: string;
  contact_id: string;
  conversation_id: string;
  channel_session_id: string;
  created_by_user_id: string | null;
  body: string;
  scheduled_at: string;
  se_desconectado: "esperar" | "cancelar";
  recorrencia: "nenhuma";
  intervalo_dias: null;
  inicio_local: null;
  termino_local: null;
  tz: string;
  status: "agendada" | "encaminhada" | "falhou" | "cancelada";
  motivo: string | null;
  message_id: string | null;
  claimed_until: string | null;
  created_at: string;
  updated_at: string;
};

const banco = vi.hoisted(() => ({
  agendamentos: [] as Agendamento[],
  /** O dublê do handler (tabelas dele) e o cliente composto da rodada. */
  estado: {
    falharMarcacao: false,
    falharDesfecho: false,
    segurarProvedor: false,
    provedorPreso: false,
    chamadasAoProvedor: 0,
  },
  sinalDeFetchPreso: null as null | (() => void),
  soltarProvedor: null as null | (() => void),
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/agendamento-mensagem/sessao-do-contato", () => ({
  resolverConversaConectada: async () => ({ conversation_id: CONV, channel_session_id: SESSION }),
  avaliarSaudeDoNumero: async () => ({ diagnostico: { mudo: false, presos: 0, desde: null }, aviso: "nada" }),
}));

/** Cadeia mínima da tabela `mensagens_agendadas` da rota do cron. */
function cadeiaDosAgendamentos() {
  let operacao: "select" | "update" | null = null;
  let patch: Record<string, unknown> = {};
  let devolverLinhas = false;
  let ou: string | null = null;
  const iguais: Array<[string, unknown]> = [];
  const menoresOuIguais: Array<[string, string]> = [];
  const ordens: Array<{ coluna: string; asc: boolean }> = [];
  let teto: number | null = null;

  const casaOu = (linha: Agendamento, expressao: string): boolean =>
    expressao.split(",").some((condicao) => {
      const [coluna, operador, ...resto] = condicao.split(".");
      const alvo = resto.join(".");
      if (coluna !== "claimed_until") return false;
      if (operador === "is" && alvo === "null") return linha.claimed_until == null;
      if (operador === "lt") return linha.claimed_until != null && linha.claimed_until < alvo;
      return false;
    });

  const executar = () => {
    let alvo = banco.agendamentos.filter(
      (linha) =>
        iguais.every(([coluna, valor]) =>
          coluna === "organizations.status" ? valor === "active" : linha[coluna as keyof Agendamento] === valor,
        ) && menoresOuIguais.every(([coluna, valor]) => String(linha[coluna as keyof Agendamento]) <= valor),
    );
    if (ou) alvo = alvo.filter((linha) => casaOu(linha, ou as string));

    if (operacao === "update") {
      if (banco.estado.falharDesfecho && Object.prototype.hasOwnProperty.call(patch, "status")) {
        banco.estado.falharDesfecho = false;
        return { data: null, error: { message: "falha forcada no desfecho" } };
      }
      for (const linha of alvo) Object.assign(linha, patch);
      return { data: devolverLinhas ? alvo.map((linha) => ({ ...linha })) : null, error: null };
    }

    const ordenada = [...alvo].sort((a, b) => {
      for (const { coluna, asc } of ordens) {
        const va = String(a[coluna as keyof Agendamento]);
        const vb = String(b[coluna as keyof Agendamento]);
        if (va === vb) continue;
        return (va < vb ? -1 : 1) * (asc ? 1 : -1);
      }
      return 0;
    });
    const recortada = teto == null ? ordenada : ordenada.slice(0, teto);
    return {
      data: recortada.map((linha) => ({ id: linha.id, organizations: { status: "active" } })),
      error: null,
    };
  };

  const cadeia: Record<string, unknown> = {
    select: () => {
      if (operacao === "update") devolverLinhas = true;
      else operacao = "select";
      return cadeia;
    },
    update: (alteracoes: Record<string, unknown>) => {
      operacao = "update";
      patch = alteracoes;
      return cadeia;
    },
    eq: (coluna: string, valor: unknown) => {
      iguais.push([coluna, valor]);
      return cadeia;
    },
    lte: (coluna: string, valor: string) => {
      menoresOuIguais.push([coluna, valor]);
      return cadeia;
    },
    or: (expressao: string) => {
      ou = expressao;
      return cadeia;
    },
    order: (coluna: string, opcoes?: { ascending?: boolean }) => {
      ordens.push({ coluna, asc: opcoes?.ascending !== false });
      return cadeia;
    },
    limit: (n: number) => {
      teto = n;
      return cadeia;
    },
    maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve: (v: unknown) => unknown) => resolve(executar()),
  };
  return cadeia;
}

function clienteComposto(duble: ReturnType<typeof criarDubleDoHandler>) {
  const baseDeMensagens = duble.supabase.from("messages");
  const mensagens = {
    insert: (row: LinhaDoDuble) => {
      // A PK de `messages` é o id fixo da ocorrência: o segundo INSERT colide.
      if (typeof row.id === "string" && duble.mensagens.some((m) => m.id === row.id)) {
        return {
          select: () => ({
            single: async () => ({
              data: null,
              error: { code: "23505", message: 'duplicate key value violates unique constraint "messages_pkey"' },
            }),
          }),
        };
      }
      return baseDeMensagens.insert(row);
    },
    update: (patch: LinhaDoDuble) => {
      if (banco.estado.falharMarcacao && patch.status === "sent") {
        const cadeia: Record<string, unknown> = {
          eq: () => cadeia,
          select: () => cadeia,
          maybeSingle: async () => ({ data: null, error: { code: "57014", message: "marcacao falhou" } }),
          single: async () => ({ data: null, error: { code: "57014", message: "marcacao falhou" } }),
        };
        return cadeia;
      }
      return baseDeMensagens.update(patch);
    },
    select: (...args: unknown[]) => baseDeMensagens.select(...(args as [string?])),
    delete: () => baseDeMensagens.delete(),
  };

  const userOrganizations = () => {
    const cadeia: Record<string, unknown> = {
      select: () => cadeia,
      eq: () => cadeia,
      is: () => cadeia,
      maybeSingle: async () => ({ data: { role: "agent" }, error: null }),
    };
    return cadeia;
  };

  const fronteira = {
    organization_id: ORG,
    contact_id: CONTACT,
    conversation_id: CONV,
    service_revision: 1,
    demanda_id: null,
    demanda_revision: null,
  };

  const from = (tabela: string): unknown => {
    if (tabela === "mensagens_agendadas") return cadeiaDosAgendamentos();
    if (tabela === "mensagens_agendadas_envios") return { insert: async () => ({ error: null }) };
    if (tabela === "user_organizations") return userOrganizations();
    if (tabela === "messages") return mensagens;
    return duble.supabase.from(tabela);
  };

  const rpc = async (nome: string, args?: Record<string, unknown>) => {
    if (nome === "fn_service_begin") return { data: fronteira, error: null };
    if (nome === "fn_service_boundary") {
      return { data: { ...fronteira, status: "open", demanda_fechada_em: null }, error: null };
    }
    return rpcDoDuble(nome, args);
  };

  const rpcDoDuble = (nome: string, args?: Record<string, unknown>) =>
    duble.supabase.rpc(nome, (args ?? {}) as Record<string, unknown>);

  return {
    from,
    rpc,
    storage: {
      from: () => ({
        createSignedUrl: async () => ({ data: { signedUrl: "https://signed.example/a.jpg" }, error: null }),
      }),
    },
  };
}

function conversaDoHandler(): LinhaDoDuble {
  return {
    id: CONV,
    organization_id: ORG,
    contact_id: CONTACT,
    channel_session_id: SESSION,
    is_group: false,
    group_chat_id: null,
    provider_conversation_id: null,
    contacts: {
      phone_number: "+553****8888",
      wa_identity: null,
      wa_lid: null,
      is_blocked: false,
    },
    channel_sessions: {
      provider: "waha",
      waha_session_name: "default",
      status: "WORKING",
      archived_at: null,
      metadata: {},
    },
  };
}

function semearAgendamento(over: Partial<Agendamento> = {}): void {
  banco.agendamentos.push({
    id: AG,
    organization_id: ORG,
    contact_id: CONTACT,
    conversation_id: CONV,
    channel_session_id: SESSION,
    created_by_user_id: USER,
    body: "Mensagem agendada",
    scheduled_at: iso(base - 60_000),
    se_desconectado: "cancelar",
    recorrencia: "nenhuma",
    intervalo_dias: null,
    inicio_local: null,
    termino_local: null,
    tz: "UTC",
    status: "agendada",
    motivo: null,
    message_id: null,
    claimed_until: null,
    created_at: iso(base - 120_000),
    updated_at: iso(base - 120_000),
    ...over,
  });
}

let duble: ReturnType<typeof criarDubleDoHandler>;
let adminAtual: ReturnType<typeof clienteComposto>;
let fetchMock: ReturnType<typeof vi.fn>;

async function rodar(): Promise<Resumo> {
  const { GET } = await import("@/app/api/v1/cron/mensagens-agendadas/route");
  const resposta = await GET(new NextRequest("http://localhost/api/v1/cron/mensagens-agendadas"));
  expect(resposta.status).toBe(200);
  const corpo = (await resposta.json()) as { data: Resumo };
  return corpo.data;
}

function fetchDoProvedor(): ReturnType<typeof vi.fn> {
  return vi.fn((url: unknown) => {
    const endereco = String(url);
    if (!endereco.endsWith("/api/sendText")) return Promise.resolve(Response.json({}));
    banco.estado.chamadasAoProvedor += 1;
    const resposta = Response.json({ key: { id: `TEXT-${banco.estado.chamadasAoProvedor}` } });
    if (banco.estado.segurarProvedor && !banco.estado.provedorPreso) {
      banco.estado.provedorPreso = true;
      banco.sinalDeFetchPreso?.();
      return new Promise<Response>((resolver) => {
        banco.soltarProvedor = () => resolver(resposta);
      });
    }
    return Promise.resolve(resposta);
  });
}

async function esperarProvedorPreso(): Promise<void> {
  await new Promise<void>((resolver) => {
    banco.sinalDeFetchPreso = resolver;
  });
}

function soltarProvedor(): void {
  const soltar = banco.soltarProvedor;
  banco.soltarProvedor = null;
  soltar?.();
}

beforeEach(async () => {
  await import("@/app/api/v1/cron/mensagens-agendadas/route");
  vi.useFakeTimers({ now: T0, toFake: ["Date", "setInterval", "clearInterval"] });
  vi.stubEnv("WAHA_API_BASE_URL", WAHA_BASE);
  vi.stubEnv("WAHA_API_KEY", "hash123");
  banco.agendamentos.length = 0;
  banco.estado = {
    falharMarcacao: false,
    falharDesfecho: false,
    segurarProvedor: false,
    provedorPreso: false,
    chamadasAoProvedor: 0,
  };
  banco.sinalDeFetchPreso = null;
  banco.soltarProvedor = null;
  duble = criarDubleDoHandler({ conversation: conversaDoHandler() });
  adminAtual = clienteComposto(duble);
  vi.mocked(createAdminClient).mockReturnValue(adminAtual as never);
  fetchMock = fetchDoProvedor();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(createAdminClient).mockReset();
});

describe("mensagens agendadas — um envio por agendamento mesmo com a trava vencida (#6450)", () => {
  it("duas rodadas em série, sem falha: 1 envio ao provedor (controle)", async () => {
    semearAgendamento();

    const primeira = await rodar();
    expect(primeira).toEqual({ processadas: 1, encaminhadas: 1, falhas: 0, canceladas: 0, esperando: 0 });

    const segunda = await rodar();
    expect(segunda.processadas).toBe(0);
    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(duble.mensagens).toHaveLength(1);
    expect(banco.agendamentos[0]).toMatchObject({ status: "encaminhada", message_id: AG });
  });

  it("trava ainda válida: A segurada no envio e B roda — B processa 0 e não chama o provedor (controle)", async () => {
    banco.estado.segurarProvedor = true;
    semearAgendamento();
    const sinal = esperarProvedorPreso();

    const rodadaA = rodar();
    await sinal;
    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(duble.mensagens[0]).toMatchObject({ status: "queued" });

    const rodadaB = await rodar();
    expect(rodadaB.processadas).toBe(0);
    expect(banco.estado.chamadasAoProvedor).toBe(1);

    soltarProvedor();
    await rodadaA;
    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(duble.mensagens).toHaveLength(1);
  });

  it("A segurada no envio + trava vencida + B roda = 1 chamada ao provedor (não 2)", async () => {
    banco.estado.segurarProvedor = true;
    semearAgendamento();
    const sinal = esperarProvedorPreso();

    const rodadaA = rodar();
    await sinal;
    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(duble.mensagens[0]).toMatchObject({ status: "queued" });

    // Passa do teto da batida (900 s): a última renovação é aos 800 s e a trava
    // vence aos 1.100 s. Aos 1.200 s a linha volta a ser reivindicável.
    await vi.advanceTimersByTimeAsync(1_200_000);
    expect(banco.agendamentos[0]?.claimed_until).toBe(iso(base + 1_100_000));

    const rodadaB = await rodar();
    expect(rodadaB.processadas).toBe(1);
    expect(banco.estado.chamadasAoProvedor).toBe(1);

    soltarProvedor();
    await rodadaA;
    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(duble.mensagens).toHaveLength(1);
  });

  it("T1: envio marcado `sent`, desfecho falha, trava vencida, B roda = 1 chamada (controle)", async () => {
    banco.estado.falharDesfecho = true;
    semearAgendamento();

    const primeira = await rodar();
    expect(primeira.processadas).toBe(1);
    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(duble.mensagens[0]).toMatchObject({ status: "sent" });
    expect(banco.agendamentos[0]?.status).toBe("agendada");

    await vi.advanceTimersByTimeAsync(400_000);
    const segunda = await rodar();
    expect(segunda.processadas).toBe(1);
    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(duble.mensagens).toHaveLength(1);
    expect(banco.agendamentos[0]?.status).toBe("encaminhada");
  });

  it("T1 com a marcação de `sent` também falhando (linha `queued`) + B roda = 1 chamada ao provedor (não 2)", async () => {
    banco.estado.falharMarcacao = true;
    banco.estado.falharDesfecho = true;
    semearAgendamento();

    const primeira = await rodar();
    expect(primeira.processadas).toBe(1);
    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(duble.mensagens[0]).toMatchObject({ status: "queued" });
    expect(banco.agendamentos[0]?.status).toBe("agendada");

    banco.estado.falharMarcacao = false;
    banco.estado.falharDesfecho = false;
    await vi.advanceTimersByTimeAsync(400_000);

    const segunda = await rodar();
    expect(segunda.processadas).toBe(1);
    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(duble.mensagens).toHaveLength(1);
    expect(banco.agendamentos[0]?.status).toBe("encaminhada");
  });
});

/**
 * O flag que o envio agendado passa ao handler precisa existir e ser honrado:
 * sem ele, o replay de uma linha `queued` volta a chamar o provedor. Este caso
 * isola o handler do resto do caminho — é o contrato que os cenários acima
 * exercitam em conjunto. O controle sem o flag guarda o outro lado: o reenvio
 * manual (`POST /messages/{id}/retry`) grava `queued` e chama o handler com o
 * mesmo id, e depende de o replay MANDAR.
 */
describe("sendMessageHandler — replay da mensagem agendada em `queued` (#6450)", () => {
  const ctxBase = {
    organization_id: ORG,
    actor: { type: "webhook_source", id: `scheduled:${AG}` },
    requestId: `scheduled:${AG}`,
    internalMessageId: "msg-agendada-queued",
  } as HandlerCtx;

  function reenviarLinhaQueued(ctx: HandlerCtx) {
    duble = criarDubleDoHandler({
      conversation: conversaDoHandler(),
      mensagensIniciais: [
        {
          id: "msg-agendada-queued",
          organization_id: ORG,
          conversation_id: CONV,
          contact_id: CONTACT,
          channel_session_id: SESSION,
          direction: "outbound",
          type: "text",
          status: "queued",
          body: "Mensagem agendada",
          metadata: {},
        },
      ],
    });
    adminAtual = clienteComposto(duble);
    vi.mocked(createAdminClient).mockReturnValue(adminAtual as never);
    return sendMessageHandler(adminAtual as unknown as Parameters<typeof sendMessageHandler>[0], ctx, {
      conversation_id: CONV,
      type: "text",
      body: "Mensagem agendada",
    });
  }

  it("com o envio agendado, o replay de uma linha `queued` devolve a linha sem chamar o provedor", async () => {
    const mensagem = await reenviarLinhaQueued({ ...ctxBase, envioAgendadoIdempotente: true } as HandlerCtx);

    expect(mensagem).toMatchObject({ id: "msg-agendada-queued", status: "queued" });
    expect(banco.estado.chamadasAoProvedor).toBe(0);
  });

  it("sem o flag, o replay da mesma linha `queued` chama o provedor uma vez (controle do reenvio manual)", async () => {
    // O reenvio manual trava a linha antes e avisa o handler (#6722).
    const mensagem = await reenviarLinhaQueued({ ...ctxBase, linhaJaTravada: true } as HandlerCtx);

    expect(banco.estado.chamadasAoProvedor).toBe(1);
    expect(mensagem).toMatchObject({ id: "msg-agendada-queued" });
    expect(mensagem.status).not.toBe("queued");
  });
});
