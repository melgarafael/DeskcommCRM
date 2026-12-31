/**
 * O GANCHO DE EXTENSÃO **NO TURNO DE VERDADE** (#3076, #3477) — o ponto de integração.
 *
 * `gancho-de-extensao.test.ts` prova a decisão do gancho e `extensoes-turno-desfechos-reais.test.ts`
 * prova os callbacks reais. Nenhum dos dois prova a LIGAÇÃO: em que ponto de `runAgentTurn` o
 * gancho roda, e o que o turno faz com cada desfecho. Foi o achado C' de 27/11 no #3063 — o ponto
 * de integração sem um único teste. A ordem que este arquivo fixa:
 *
 *   portas da main (público do agente #3722, opt-out) → gancho → roteiro → modelo.
 *
 * Roda `runAgentTurn` (o caminho de produção, com a abertura real) e troca só o
 * `prepararGanchoDoTurno` por um espião que, por padrão, CHAMA O REAL. O modelo nunca é
 * alcançável aqui: a org não tem config de LLM, então "chegou ao modelo" aparece como
 * `/config LLM/` — a mesma régua de `publico-do-agente-no-turno.test.ts`.
 *
 *  - zero extensões de turno (o gancho real, sem fluxo ativo): o turno chega ao modelo, como na
 *    main, e o gancho não escreve nada no banco;
 *  - o gancho assume (`assumido`, `passado`, `concluido`, `ja_tratado`): o turno RESOLVE sem
 *    chegar ao modelo;
 *  - o gancho devolve (`nao_e_comigo`): o turno segue para o modelo;
 *  - público barrado (#3722) e contato com opt-out: o gancho NEM É CHAMADO.
 *
 * Mover a chamada do gancho para antes do portão do público deixa o caso do público VERMELHO;
 * mover para depois do modelo deixa o `assumido` VERMELHO (ele passa a lançar `/config LLM/`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  passagem: vi.fn(),
  emHandoff: vi.fn(),
  aviso: vi.fn(),
  cancel: vi.fn(),
  gancho: vi.fn(),
  enviarSemModelo: vi.fn(),
  ganchoReal: undefined as undefined | ((...args: unknown[]) => unknown),
}));

vi.mock("@/lib/agent-engine/agent/human-handoff", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isLeadInHandoff: mocks.emHandoff,
  performHumanHandoff: mocks.passagem,
}));
vi.mock("@/lib/agent-engine/agent/aviso-de-escalacao", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  avisarLeadDaEscalacao: mocks.aviso,
}));
vi.mock("@/lib/agent-engine/cron/scheduler", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  cancelPendingCronsForLead: mocks.cancel,
}));
// O gancho é o REAL por padrão (o espião chama através); cada caso que precisa de um desfecho
// específico o pede com `mockResolvedValueOnce`.
vi.mock("@/lib/agent-engine/agent/gancho-de-extensao", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  mocks.ganchoReal = real.prepararGanchoDoTurno as (...args: unknown[]) => unknown;
  return { ...real, prepararGanchoDoTurno: mocks.gancho, enviarTextoSemModelo: mocks.enviarSemModelo };
});

import { runAgentTurn } from "@/lib/agent-engine/agent/inbound-turn";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTATO = "22222222-2222-4222-8222-222222222222";
const CONVERSA = "33333333-3333-4333-8333-333333333333";
const CANAL = "44444444-4444-4444-8444-444444444444";
const JOB = "55555555-5555-4555-8555-555555555555";
const MENSAGEM = "66666666-6666-4666-8666-666666666666";

function contato(isBlocked: boolean) {
  return {
    name: "Paciente",
    display_name: null,
    email: null,
    phone_number: "5511999999999",
    tags: [],
    is_blocked: isBlocked,
    is_personal: false,
    source: "whatsapp",
    consent: null,
    is_anonymized: false,
  };
}

/** O mínimo que a abertura real consulta; o resto cai em `rows: []` (zero extensões ativas). */
function poolDaConversa(opts: { isBlocked?: boolean; inbound?: Record<string, unknown> } = {}) {
  const consultas: string[] = [];
  const pool = {
    query: vi.fn(async (sql: string) => {
      consultas.push(sql);
      if (/from contacts where organization_id = \$1 and id = \$2/.test(sql)) {
        return { rows: [contato(opts.isBlocked ?? false)] };
      }
      // A linha do job (`loadInboundForJob`): só quando o caso a pede.
      if (opts.inbound && /select type, body, media_url, media_storage_path, media_derived_text, metadata(?:, reply_to_message_id)?\s+from messages/.test(sql)) {
        return { rows: [{ media_url: null, media_storage_path: null, media_derived_text: null, metadata: {}, ...opts.inbound }] };
      }
      if (sql.includes("playbook_pointers")) {
        return { rows: [{ layer: "platform", version_id: "v1", content: "plataforma" }] };
      }
      return { rows: [] };
    }),
  };
  return { pool: pool as never, consultas };
}

function logFalso() {
  const info = vi.fn();
  return { info, warn: vi.fn(), error: vi.fn(), debug: vi.fn(), infoChamado: info };
}

async function turno(
  pool: never,
  log: ReturnType<typeof logFalso>,
  opts: { silencioPeloPublico?: boolean } = {},
): Promise<void> {
  const job = {
    id: JOB,
    organization_id: ORG,
    contact_id: CONTATO,
    kind: "inbound_turn",
    payload: {},
    attempts: 1,
    claimed_by: "w",
    claimed_at: new Date(),
  };
  const deps = {
    log,
    llmCfg: {},
    crmCfg: {},
    knobs: { maxSteps: 1 },
    clock: () => new Date("2026-10-06T15:00:00Z"),
    channel: () => ({ send: vi.fn(async () => ({ kind: "sent" })) }),
  };
  await runAgentTurn(deps as never, job as never, pool, { workerId: "w" }, {
    resolvedAgent: {
      config: null,
      routerId: null,
      intentName: null,
      confidence: null,
      outcome: "no_router",
      ...(opts.silencioPeloPublico ? { silencioPeloPublico: true } : {}),
    },
    channelSessionId: CANAL,
    conversationId: CONVERSA,
    inboundMessageId: MENSAGEM,
    buildOpening: () => "",
  } as never);
}

const mensagensDeLog = (log: ReturnType<typeof logFalso>): string[] =>
  log.infoChamado.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.emHandoff.mockResolvedValue(false);
  mocks.aviso.mockResolvedValue({ avisado: true });
  mocks.passagem.mockResolvedValue(undefined);
  mocks.cancel.mockResolvedValue(0);
  mocks.gancho.mockImplementation((...args: unknown[]) => mocks.ganchoReal!(...args));
  mocks.enviarSemModelo.mockResolvedValue({ aceito: true, aviso: { avisado: true } });
});

describe("turno REAL — zero extensões de turno: o turno é o da main", () => {
  it("o gancho real roda, devolve e o turno chega ao modelo; nenhuma escrita do gancho", async () => {
    const { pool, consultas } = poolDaConversa();
    await expect(turno(pool, logFalso())).rejects.toThrow(/config LLM/);
    expect(mocks.gancho, "o gancho não foi chamado no turno").toHaveBeenCalledTimes(1);
    expect(await mocks.gancho.mock.results[0]!.value).toMatchObject({ tipo: "nao_e_comigo" });
    // Item 7 da doutrina de extensões: sem extensão ativa, o gancho não grava estado nenhum.
    const escritasDoGancho = consultas.filter(
      (sql) => /^\s*(update|insert|delete)\b/i.test(sql) && /gancho_de_extensao/.test(sql),
    );
    expect(escritasDoGancho).toEqual([]);
  });

  it("o gancho recebe a organização, a conversa e a mensagem do turno — nunca de outro lugar", async () => {
    const { pool } = poolDaConversa();
    await expect(turno(pool, logFalso())).rejects.toThrow(/config LLM/);
    const [, entrada] = mocks.gancho.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(entrada).toMatchObject({
      organizationId: ORG,
      contactId: CONTATO,
      conversationId: CONVERSA,
      messageId: MENSAGEM,
    });
  });
});

describe("turno REAL — o gancho recebe o TIPO da mensagem do job (#3063)", () => {
  // `textoQueOFluxoLe` decide mídia pelo tipo; se a ligação passar `tipo: null`, a foto volta a
  // ser lida pelo corpo composto (`[image]`) e vira valor de campo. Este caso vigia a ligação.
  it.each([
    [{ type: "image", body: null, media_url: "https://midia.local/foto.jpg" }, "image", "[image]"],
    [{ type: "text", body: "Maria Silva" }, "text", "Maria Silva"],
  ] as const)("mensagem %j chega ao gancho com tipo %s", async (inbound, tipo, texto) => {
    await expect(turno(poolDaConversa({ inbound }).pool, logFalso())).rejects.toThrow(/config LLM/);
    const [, entrada] = mocks.gancho.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(entrada).toMatchObject({ tipo, texto, messageId: MENSAGEM });
  });
});

describe("turno REAL — o desfecho do gancho decide se o modelo roda", () => {
  it.each(["assumido", "passado", "concluido", "ja_tratado"] as const)(
    "'%s': o turno resolve SEM chegar ao modelo, com o desfecho no log",
    async (tipo) => {
      mocks.gancho.mockResolvedValueOnce({ tipo, fluxo: "laudo-do-exame" });
      const log = logFalso();
      await expect(turno(poolDaConversa().pool, log)).resolves.toBeUndefined();
      expect(
        mensagensDeLog(log).some((m) => m.includes("gancho de extensão") && m.includes("a IA não roda")),
      ).toBe(true);
    },
  );

  it("CONTROLE — 'nao_e_comigo': o mesmo turno segue para o modelo (/config LLM/)", async () => {
    mocks.gancho.mockResolvedValueOnce({ tipo: "nao_e_comigo", porque: "sem_gatilho" });
    await expect(turno(poolDaConversa().pool, logFalso())).rejects.toThrow(/config LLM/);
    expect(mocks.gancho).toHaveBeenCalledTimes(1);
  });
});

describe("turno REAL — as portas da main vêm ANTES do gancho", () => {
  it("público do agente barrado (#3722): o turno cala e o gancho NEM É CHAMADO", async () => {
    // Se o gancho viesse antes do portão do público, uma extensão poderia responder a um contato
    // que nenhum agente publicado atende — o defeito que a #3722 fechou, reaberto por outro lado.
    mocks.gancho.mockResolvedValue({ tipo: "assumido", fluxo: "laudo-do-exame" });
    const log = logFalso();
    await expect(turno(poolDaConversa().pool, log, { silencioPeloPublico: true })).resolves.toBeUndefined();
    expect(mocks.gancho).not.toHaveBeenCalled();
    expect(mensagensDeLog(log).some((m) => m.includes("turno pulado") && m.includes("público"))).toBe(true);
  });

  it("contato com opt-out: o gancho NEM É CHAMADO, qualquer que seja o desfecho do turno", async () => {
    mocks.gancho.mockResolvedValue({ tipo: "assumido", fluxo: "laudo-do-exame" });
    await turno(poolDaConversa({ isBlocked: true }).pool, logFalso()).catch(() => undefined);
    expect(mocks.gancho).not.toHaveBeenCalled();
  });
});

describe("turno REAL — o aviso da passagem não toma o seq da IA", () => {
  type Deps = {
    passarParaHumano: (a: { campos: Record<string, string>; aviso: string }) => Promise<void>;
    enviar: (texto: string) => Promise<boolean>;
  };

  it("o aviso sai com seq 0 (o do aviso de escalação) e a bolha do gancho com seq 1", async () => {
    mocks.gancho.mockImplementationOnce(async (deps: Deps) => {
      await deps.passarParaHumano({ campos: { exame: "hemograma" }, aviso: "Já te passo." });
      await deps.enviar("Qual exame?");
      return { tipo: "passado", fluxo: "laudo-do-exame" };
    });
    await turno(poolDaConversa().pool, logFalso());
    const seqs = mocks.enviarSemModelo.mock.calls.map(
      (c) => [(c[0] as { texto: string }).texto, (c[0] as { seq: number }).seq] as const,
    );
    expect(seqs).toEqual([
      ["Já te passo.", 0],
      ["Qual exame?", 1],
    ]);
  });

  it("a passagem lança DEPOIS do aviso: o turno volta para a IA, e o aviso não usou o seq 1", async () => {
    // O caso que o seq 1 quebrava: o aviso já está no ledger como (job, 1) e a primeira bolha
    // da IA no mesmo job voltaria `already_sent`, sem nunca chegar ao cliente.
    mocks.passagem.mockRejectedValueOnce(new Error("handoff caiu"));
    mocks.gancho.mockImplementationOnce(async (deps: Deps) => {
      await deps.passarParaHumano({ campos: {}, aviso: "Já te passo." }).catch(() => undefined);
      return { tipo: "nao_e_comigo", porque: "passagem_falhou" };
    });
    await expect(turno(poolDaConversa().pool, logFalso())).rejects.toThrow(/config LLM/);
    const seqDoAviso = (mocks.enviarSemModelo.mock.calls[0]![0] as { seq: number }).seq;
    expect(seqDoAviso).not.toBe(1);
    expect(mocks.passagem).toHaveBeenCalledTimes(1);
  });
});
