/**
 * A VOLTA TEM DE DESTRAVAR AS TRÊS TRAVAS, NÃO UMA.
 *
 * O defeito que este arquivo prende: `reactivate-bot` limpava `bot_silenced_until`
 * e respondia `{ reactivated: true }` com o agente ainda morto por
 * `contacts.force_human` (lido por `workers/ai-response-worker.ts`,
 * `isLeadInHandoff` e `before-send.ts`) e por `assignee_kind='user'`.
 *
 * O teste é escrito por EFEITO OBSERVÁVEL — as escritas que saem para o banco —,
 * não por chamada de função interna. Um teste que só verificasse "a função X foi
 * chamada" continuaria verde se alguém trocasse o valor escrito, que é
 * exatamente o formato do defeito original: a operação acontecia, só não fazia o
 * que dizia.
 */
import { describe, expect, it, vi } from "vitest";

import { devolverAtendimentoAoAgente, type OrigemDaRetomada } from "@/lib/escalacao/retomada";
import type { Actor } from "@/lib/api/handlers/types";
import { RECUSA_DO_ATENDIMENTO_AUTOMATIZADO } from "@/lib/lgpd/recusa-registrada";

vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));
// A limpeza do setor tem a sua própria prova (`devolucao-limpa-setor-da-ia.test.ts`);
// aqui se prova QUANDO a devolução a chama — e que falhar nela não derruba nada.
const limparSetor = vi.fn();
vi.mock("@/lib/atendimento/setor-da-conversa", () => ({
  limparSetorDaIaNaDevolucao: (...a: unknown[]) => limparSetor(...a),
}));
// O cliente de serviço enxerga o MESMO cenário do dublê da sessão (`fazerSupabase` liga os dois).
const servico = vi.hoisted(() => ({ cliente: "servico", from: (_tabela: string): unknown => undefined }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => servico }));

const ORG = "22222222-2222-4222-8222-222222222222";
const CONV = "44444444-4444-4444-8444-444444444444";
const CONTATO = "55555555-5555-4555-8555-555555555555";
const NEGOCIO = "66666666-6666-4666-8666-666666666666";
const ATENDENTE = "11111111-1111-4111-8111-111111111111";
const CHAMADO = "33333333-3333-4333-8333-333333333333";

const USUARIO: Actor = { type: "user", id: ATENDENTE, role: "manager" };

interface Escrita {
  tabela: string;
  valores: Record<string, unknown>;
}

interface Captura {
  updates: Escrita[];
  inserts: Escrita[];
  rpc: Array<{ fn: string; args: Record<string, unknown> }>;
}

interface CenarioBanco {
  /** null = conversa não encontrada / de outra org. */
  conversa: Record<string, unknown> | null;
  /**
   * A linha de `contacts` que a retomada lê antes de escrever — é ali que mora
   * `ai_opt_out`, a marca permanente "sempre atendimento humano" (issue 2379).
   * Ausente = contato sem a marca (o caso que já funcionava).
   */
  contato?: Record<string, unknown> | null;
  /** Falha na LEITURA do contato — a retomada tem de recusar sem escrever nada. */
  erroAoLerContato?: { message: string } | null;
  /** 0 linhas no UPDATE da conversa = alguém assumiu na corrida. */
  updateDaConversaCasa?: boolean;
  chamados?: Array<Record<string, unknown>>;
  eventosDeChamado?: Array<Record<string, unknown>>;
  notas?: Array<Record<string, unknown>>;
  checkpointAnterior?: Record<string, unknown> | null;
  negocios?: Array<Record<string, unknown>>;
  erroDoEmitEvent?: { message: string } | null;
  /** Falha no UPDATE de `contacts.force_human` — a primeira escrita de `retomada.ts`. */
  erroAoLimparForceHuman?: { message: string } | null;
  /**
   * A marca "sempre atendimento humano" como está NA HORA DA ESCRITA — pode
   * divergir de `contato.ai_opt_out` (a leitura): é a marca ligada entre as duas.
   * O dublê só recusa a linha se o UPDATE trouxer o filtro `ai_opt_out = false`,
   * como o Postgres faria.
   */
  marcaNaEscrita?: boolean;
  /**
   * `contacts.consent` como está NA HORA DA ESCRITA — a recusa do titular que
   * chega entre a leitura e a escrita. Ausente = a escrita não devolve `consent`.
   */
  consentNaEscrita?: Record<string, unknown>;
  /**
   * Sinal humano DEPOIS do corte do cron, como está na hora da escrita (cron
   * handoff-devolucao): `fn_conversation_return_to_ai` responde `false`.
   */
  respostaDepoisDoCorte?: boolean;
  /** Erro de banco na devolução por prazo vencido. */
  erroNaDevolucaoPorPrazo?: { message: string };
}

/**
 * Dublê do supabase-js suficiente para o caminho da retomada. Cada terminal
 * responde pela TABELA, não pela ordem das chamadas — assim o teste não quebra
 * quando alguém reordena passos que não têm dependência entre si.
 */
function fazerSupabase(cenario: CenarioBanco, cap: Captura) {
  const from = (tabela: string) => {
    let ehUpdate = false;
    const filtros: Array<[string, unknown]> = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: () => chain,
      eq: (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return chain;
      },
      is: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      update: (valores: Record<string, unknown>) => {
        ehUpdate = true;
        cap.updates.push({ tabela, valores });
        // O dublê APLICA a escrita no cenário, como o banco faria: a leitura
        // seguinte devolve o `metadata` que acabou de entrar. Sem isto o
        // desfazer da marca (#6117) não teria o que ler de volta.
        if (tabela === "conversations" && valores && "metadata" in valores) {
          cenario.conversa = { ...(cenario.conversa ?? {}), metadata: valores.metadata };
        }
        return chain;
      },
      insert: (valores: Record<string, unknown>) => {
        cap.inserts.push({ tabela, valores });
        return Promise.resolve({ data: null, error: null });
      },
      maybeSingle: () => {
        if (ehUpdate && tabela === "contacts") {
          if (cenario.erroAoLimparForceHuman) {
            return Promise.resolve({ data: null, error: cenario.erroAoLimparForceHuman });
          }
          const condicionado = filtros.some(([c, v]) => c === "ai_opt_out" && v === false);
          const casa = !(condicionado && cenario.marcaNaEscrita === true);
          const linha = { id: CONTATO, ...(cenario.consentNaEscrita ? { consent: cenario.consentNaEscrita } : {}) };
          return Promise.resolve({ data: casa ? linha : null, error: null });
        }
        if (ehUpdate) {
          const casa = cenario.updateDaConversaCasa ?? true;
          return Promise.resolve({ data: casa ? { id: CONV } : null, error: null });
        }
        if (tabela === "conversations") {
          return Promise.resolve({ data: cenario.conversa, error: null });
        }
        if (tabela === "contacts") {
          return Promise.resolve({
            data: cenario.contato ?? null,
            error: cenario.erroAoLerContato ?? null,
          });
        }
        if (tabela === "lead_checkpoints") {
          return Promise.resolve({ data: cenario.checkpointAnterior ?? null, error: null });
        }
        if (tabela === "crm_pipelines") {
          return Promise.resolve({ data: { id: "pipe-1" }, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      },
      then: (res: (v: unknown) => unknown) => {
        const listas: Record<string, unknown[]> = {
          agent_cases: cenario.chamados ?? [],
          agent_case_events: cenario.eventosDeChamado ?? [],
          conversation_notes: cenario.notas ?? [],
          crm_leads: cenario.negocios ?? [],
        };
        return Promise.resolve({ data: listas[tabela] ?? [], error: null }).then(res);
      },
    };
    return chain;
  };

  servico.from = from;
  return {
    // A memória durável do lead é escrita só pelo servidor: a sessão não passa por ela.
    from: (tabela: string) => {
      if (tabela === "lead_checkpoints") throw new Error("lead_checkpoints pelo cliente da sessão");
      return from(tabela);
    },
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "fn_conversation_patch") {
        // O dublê faz o que a função faz (#6122): grava e remove SÓ as chaves
        // nomeadas sobre o metadata de AGORA e devolve a linha. Entra como escrita
        // na conversa, não em `cap.rpc`: os casos medem o metadata resultante.
        const atual = cenario.conversa?.metadata;
        const metadata: Record<string, unknown> = {
          ...(atual && typeof atual === "object" ? (atual as Record<string, unknown>) : {}),
          ...(args.p_metadata_set as Record<string, unknown>),
        };
        for (const chave of args.p_metadata_remove as string[]) delete metadata[chave];
        cenario.conversa = { ...(cenario.conversa ?? {}), metadata };
        cap.updates.push({ tabela: "conversations", valores: { metadata } });
        return Promise.resolve({ data: cenario.conversa, error: null });
      }
      cap.rpc.push({ fn, args });
      if (fn === "emit_event") {
        return Promise.resolve({ data: null, error: cenario.erroDoEmitEvent ?? null });
      }
      if (fn === "fn_conversation_return_to_ai") {
        if (cenario.erroNaDevolucaoPorPrazo) {
          return Promise.resolve({ data: null, error: cenario.erroNaDevolucaoPorPrazo });
        }
        return Promise.resolve({ data: cenario.respostaDepoisDoCorte !== true, error: null });
      }
      return Promise.resolve({ data: [{ id: CONV }], error: null });
    },
  };
}

function conversaPassadaAHumano(over: Record<string, unknown> = {}) {
  return {
    id: CONV,
    contact_id: CONTATO,
    status: "claimed",
    assigned_to_user_id: ATENDENTE,
    assignee_kind: "user",
    bot_silenced_until: "infinity",
    ...over,
  };
}

const NEGOCIO_ABERTO = {
  id: NEGOCIO,
  organization_id: ORG,
  pipeline_id: "pipe-1",
  status: "open",
  last_activity_at: "2026-08-01T10:00:00Z",
  created_at: "2026-07-30T10:00:00Z",
};

const DECISAO_HUMANA = {
  case_id: CHAMADO,
  human_action: "resolved",
  body: "Aprovei 15% de desconto, prazo de entrega segue 5 dias.",
  created_at: "2026-08-04T12:00:00Z",
};

function cenarioComAtendimentoHumano(over: Partial<CenarioBanco> = {}): CenarioBanco {
  return {
    conversa: conversaPassadaAHumano(),
    chamados: [
      {
        id: CHAMADO,
        title: "Desconto acima da alçada",
        status: "resolved",
        opened_at: "2026-08-04T11:00:00Z",
        closed_at: "2026-08-04T12:00:00Z",
      },
    ],
    eventosDeChamado: [DECISAO_HUMANA],
    notas: [],
    negocios: [NEGOCIO_ABERTO],
    ...over,
  };
}

function novaCaptura(): Captura {
  return { updates: [], inserts: [], rpc: [] };
}

/** Todas as escritas na conversa, na ordem em que saíram. */
function escritasDaConversa(cap: Captura): Escrita[] {
  return cap.updates.filter((u) => u.tabela === "conversations");
}

/**
 * A escrita que DEVOLVE O COMANDO — a que traz `assignee_kind`.
 *
 * Desde o #6117 a devolução grava a conversa DUAS vezes: a marca `ia_retomada`
 * antes de soltar a trava (passo 0a) e o comando depois do release (passo 2).
 * `find(tabela === "conversations")` passaria a devolver a marca sozinha, e o
 * caso mediria a escrita errada — verde ou vermelho pelo motivo errado.
 */
function escritaDoComando(cap: Captura): Escrita | undefined {
  return escritasDaConversa(cap).find((u) => "assignee_kind" in u.valores);
}

async function retomar(
  cenario: CenarioBanco,
  cap: Captura,
  actor: Actor = USUARIO,
  origem?: OrigemDaRetomada,
) {
  return devolverAtendimentoAoAgente(
    {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supabase: fazerSupabase(cenario, cap) as any,
      organizationId: ORG,
      actor,
      requestId: "req-1",
    },
    { conversationId: CONV, origem },
  );
}

describe("devolver o atendimento ao agente", () => {
  it("limpa force_human do contato — a trava que ninguém soltava", async () => {
    const cap = novaCaptura();
    const res = await retomar(cenarioComAtendimentoHumano(), cap);

    expect(res.ok).toBe(true);
    const noContato = cap.updates.filter((u) => u.tabela === "contacts");
    expect(
      noContato,
      "sem esta escrita o agente continua morto nos três guards (worker nativo, harness e before-send)",
    ).toContainEqual({ tabela: "contacts", valores: { force_human: false } });
    // Retomada manual = re-autoriza o contato (gate opt-in 'allowlist', 0203):
    // sem isto, "devolver ao automático" apagaria as travas de handoff e a IA
    // seguiria muda porque ai_authorized_at continuaria nulo/expirado.
    expect(noContato).toContainEqual(
      expect.objectContaining({
        tabela: "contacts",
        valores: expect.objectContaining({ ai_authorized_reason: "retomada_manual" }),
      }),
    );
  });

  it("devolve o comando da conversa: silêncio some, marca de passagem some, dono vira a IA", async () => {
    const cap = novaCaptura();
    await retomar(cenarioComAtendimentoHumano(), cap);

    const naConversa = escritaDoComando(cap);
    expect(naConversa?.valores).toMatchObject({
      bot_silenced_until: null,
      last_handoff_at: null,
      last_handoff_reason: null,
      assignee_kind: "ai",
      status: "ai_handling",
    });
  });

  it("solta o dono humano pela regra que já existe, em vez de escrever a coluna na mão", async () => {
    const cap = novaCaptura();
    await retomar(cenarioComAtendimentoHumano(), cap);

    expect(cap.rpc.filter((r) => r.fn === "fn_conversation_assign")).toEqual([
      {
        fn: "fn_conversation_assign",
        args: {
          p_organization_id: ORG,
          p_conversation_id: CONV,
          p_to_user_id: null,
          p_reason: "release",
          p_expected_assignee: null,
          p_enforce_expected: false,
        },
      },
    ]);
    // A coluna do dono NUNCA é escrita direto: quem escreve é a função, que grava
    // o evento de atribuição na mesma transação.
    for (const escrita of escritasDaConversa(cap)) {
      expect(Object.keys(escrita.valores)).not.toContain("assigned_to_user_id");
    }
  });

  it("conversa sem dono humano não gera release inútil", async () => {
    const cap = novaCaptura();
    await retomar(
      cenarioComAtendimentoHumano({
        conversa: conversaPassadaAHumano({ assigned_to_user_id: null, assignee_kind: null }),
      }),
      cap,
    );
    expect(cap.rpc.filter((r) => r.fn === "fn_conversation_assign")).toEqual([]);
  });

  it("grava o que a pessoa decidiu no checkpoint — é de onde o próximo turno lê", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({
        checkpointAnterior: {
          commitments: ["enviar proposta"],
          objections: ["achou caro"],
          next_action: "reenviar orçamento",
          rolling_summary: "Cliente pediu orçamento de 200 unidades.",
        },
      }),
      cap,
    );

    expect(res.ok).toBe(true);
    const checkpoint = cap.inserts.find((i) => i.tabela === "lead_checkpoints");
    expect(checkpoint, "sem checkpoint o agente volta cego").toBeDefined();

    const resumo = String(checkpoint!.valores.rolling_summary);
    // O acumulado ANTERIOR sobrevive: sobrescrever apagaria o histórico da
    // conversa justamente para contar um pedaço dela.
    expect(resumo).toContain("Cliente pediu orçamento de 200 unidades.");
    // E o que a pessoa decidiu entra com o TEXTO dela, não com um rótulo.
    expect(resumo).toContain("Aprovei 15% de desconto");
    expect(resumo).toContain("Desconto acima da alçada");
    expect(checkpoint!.valores.commitments).toEqual(["enviar proposta"]);
  });

  it("pedido feito ao cliente vira a próxima ação do agente", async () => {
    const cap = novaCaptura();
    await retomar(
      cenarioComAtendimentoHumano({
        eventosDeChamado: [
          { ...DECISAO_HUMANA, human_action: "need_lead_info", body: "Confirmar o CNPJ da empresa." },
        ],
      }),
      cap,
    );
    const checkpoint = cap.inserts.find((i) => i.tabela === "lead_checkpoints");
    expect(checkpoint!.valores.next_action).toBe("Confirmar o CNPJ da empresa.");
  });

  it("sem rastro humano nenhum não inventa checkpoint de retomada", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({ chamados: [], eventosDeChamado: [], notas: [] }),
      cap,
    );
    expect(res.ok).toBe(true);
    expect(cap.inserts.find((i) => i.tabela === "lead_checkpoints")).toBeUndefined();
    if (res.ok) expect(res.continuidade.houveAtendimentoHumano).toBe(false);
  });

  it("a volta aparece na linha do tempo do negócio", async () => {
    const cap = novaCaptura();
    await retomar(cenarioComAtendimentoHumano(), cap);

    const atividade = cap.inserts.find((i) => i.tabela === "crm_lead_activities");
    expect(atividade, "a ida emitia atividade e a volta não emitia nada").toBeDefined();
    expect(atividade!.valores).toMatchObject({
      organization_id: ORG,
      lead_id: NEGOCIO,
      type: "handoff_resolved",
      actor_kind: "user",
      performed_by_user_id: ATENDENTE,
    });
  });

  it("devolução automática (prazo vencido): o rastro diz que foi o prazo, não uma pessoa", async () => {
    const cap = novaCaptura();
    const cron: Actor = { type: "webhook_source", id: "cron:handoff-devolucao" };
    const res = await retomar(cenarioComAtendimentoHumano(), cap, cron, { automatica: { minutos: 60 } });
    expect(res.ok).toBe(true);

    // A autorização do contato entra como REGRA DE AUTOMAÇÃO, não como
    // "retomada_manual": quem investiga por que a IA voltou a falar lê daqui.
    expect(cap.updates.filter((u) => u.tabela === "contacts")).toContainEqual(
      expect.objectContaining({
        valores: expect.objectContaining({ ai_authorized_reason: "automacao:devolucao_apos_prazo" }),
      }),
    );
    // As três travas saem do mesmo jeito que no clique.
    expect(escritaDoComando(cap)?.valores).toMatchObject({
      bot_silenced_until: null,
      assignee_kind: "ai",
    });
    // E a linha do tempo diz o prazo, como ato do sistema.
    const atividade = cap.inserts.find((i) => i.tabela === "crm_lead_activities");
    expect(atividade?.valores).toMatchObject({ type: "handoff_resolved", actor_kind: "system" });
    expect(JSON.stringify(atividade?.valores)).toContain("automaticamente após 60 min");
  });

  it("negócio ambíguo não vira atividade no card errado", async () => {
    const cap = novaCaptura();
    // Dois negócios abertos tocados no MESMO instante: adivinhar moveria o card
    // do cliente errado (resolveActiveLeadForContact recusa de propósito).
    const res = await retomar(
      cenarioComAtendimentoHumano({
        negocios: [
          NEGOCIO_ABERTO,
          { ...NEGOCIO_ABERTO, id: "77777777-7777-4777-8777-777777777777" },
        ],
      }),
      cap,
    );
    expect(res.ok).toBe(true);
    expect(cap.inserts.find((i) => i.tabela === "crm_lead_activities")).toBeUndefined();
  });

  it("emite o sinal de retomada do acompanhamento e falha alto se ele não sair", async () => {
    const cap = novaCaptura();
    const res = await retomar(cenarioComAtendimentoHumano(), cap);
    expect(cap.rpc.some((r) => r.fn === "emit_event")).toBe(true);

    const capFalha = novaCaptura();
    const falhou = await retomar(
      cenarioComAtendimentoHumano({ erroDoEmitEvent: { message: "boom" } }),
      capFalha,
    );
    // Único produtor do sinal que retoma um acompanhamento pausado — engolir aqui
    // órfã o agendamento para sempre.
    expect(falhou).toMatchObject({ ok: false, erro: "resume_signal_failed" });
    expect(res.ok).toBe(true);
  });

  it("conversa de outra organização não é encontrada", async () => {
    const cap = novaCaptura();
    const res = await retomar({ conversa: null }, cap);
    expect(res).toMatchObject({ ok: false, erro: "conversation_not_found" });
    expect(cap.updates).toEqual([]);
  });

  it("alguém assumiu na corrida: reporta conflito SEM detalhe — é esse o discriminador", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({
        updateDaConversaCasa: false,
        contato: { id: CONTATO, ai_opt_out: false, force_human: true },
      }),
      cap,
    );
    expect(res).toMatchObject({ ok: false, erro: "assignment_conflict" });
    // A AUSÊNCIA de `detalhe` é contrato, não detalhe de implementação: é por ela
    // que o cron `handoff-devolucao` separa a corrida benigna (a pessoa ganhou,
    // segue o baile) dos erros de banco que também voltam como
    // `assignment_conflict`. Encher isto aqui faz um defeito real voltar a sair
    // calado lá — ver o caso irmão logo abaixo.
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.detalhe).toBeUndefined();
    // A trava é limpa primeiro (é a escrita que confere a marca) e, com a
    // devolução falhando depois, VOLTA ao que era: devolver metade seria pior
    // que não devolver.
    expect(cap.updates.filter((u) => u.tabela === "contacts")).toEqual([
      { tabela: "contacts", valores: { force_human: false } },
      { tabela: "contacts", valores: { force_human: true } },
    ]);
  });

  it("erro ao limpar force_human volta como conflito COM detalhe — não é corrida, é defeito", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({ erroAoLimparForceHuman: { message: "deadlock detected" } }),
      cap,
    );
    // Mesmo código de erro da corrida — o tipo `RetomadaFalha` não os separa —,
    // mas é defeito de banco, não disputa: quem classifica só pelo `erro` trata
    // os dois igual e perde este.
    expect(res).toMatchObject({ ok: false, erro: "assignment_conflict" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.detalhe).toBe("deadlock detected");
    // A marca do passo (0a) entrou antes da trava; falhando a trava, ela volta
    // atrás — a conversa não fica com um `ia_retomada` de uma devolução que não
    // aconteceu, nem sai da fila humana.
    const naConversa = escritasDaConversa(cap);
    expect(naConversa, "a marca entra, e só ela").toHaveLength(2);
    expect(naConversa[0]?.valores.metadata).toHaveProperty("ia_retomada");
    expect(naConversa.at(-1)?.valores.metadata).not.toHaveProperty("ia_retomada");
    expect(cap.rpc).toEqual([]);
    // Controle positivo do dublê: a escrita SAIU (foi o banco que a recusou).
    // Sem isto, um dublê que simplesmente não chamasse o UPDATE daria o mesmo
    // vermelho por outro motivo.
    expect(cap.updates.filter((u) => u.tabela === "contacts")).toContainEqual({
      tabela: "contacts",
      valores: { force_human: false },
    });
  });

  /**
   * O CRON DECIDE SOBRE UMA LEITURA ANTIGA (cron `handoff-devolucao`).
   *
   * Entre a varredura e a escrita o atendente pode responder sem trocar de dono,
   * e a resposta pela tela só carimba a conversa depois do provedor. O corte vai
   * para DENTRO da transação que solta o dono e devolve o comando
   * (`fn_conversation_return_to_ai`, migration 9698). O que ela confere é provado
   * em `tests/invariants/handoff-devolucao-confere-resposta-em-voo.test.ts`; aqui,
   * o que a função do app faz com cada resposta dela.
   */
  const CORTE = "2026-08-04T12:00:00.000Z";
  async function retomarPeloCron(cenario: CenarioBanco, cap: Captura) {
    return devolverAtendimentoAoAgente(
      {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        supabase: fazerSupabase(cenario, cap) as any,
        organizationId: ORG,
        actor: { type: "webhook_source", id: "cron:handoff-devolucao" } as Actor,
        requestId: "req-1",
      },
      {
        conversationId: CONV,
        origem: { automatica: { minutos: 60 } },
        expectedAssignee: (cenario.conversa?.assigned_to_user_id ?? null) as string | null,
        semSinalHumanoDesde: CORTE,
      },
    );
  }

  const semDono = () => conversaPassadaAHumano({ assigned_to_user_id: null, assignee_kind: null });

  it.each([
    ["com dono", undefined, ATENDENTE],
    ["sem dono", semDono(), null],
  ])("cron, conversa %s: uma escrita só, com o dono lido, o corte e a marca", async (_nome, conversa, dono) => {
    const cap = novaCaptura();
    const res = await retomarPeloCron(cenarioComAtendimentoHumano(conversa ? { conversa } : {}), cap);
    expect(res.ok).toBe(true);
    expect(cap.rpc.filter((r) => r.fn.startsWith("fn_conversation_"))).toEqual([
      {
        fn: "fn_conversation_return_to_ai",
        args: {
          p_organization_id: ORG,
          p_conversation_id: CONV,
          p_expected_assignee: dono,
          p_sem_sinal_humano_desde: CORTE,
          p_retomada: { em: expect.any(String), por: "automatica" },
        },
      },
    ]);
    // A conversa sai da fila humana pela FUNÇÃO, numa transação só (#9698) — e a
    // única escrita daqui na conversa é a marca do passo (0a), que entra antes de
    // a trava do contato cair (#6117).
    const naConversa = escritasDaConversa(cap);
    expect(naConversa).toHaveLength(1);
    expect(naConversa[0]?.valores).toEqual({
      metadata: { ia_retomada: { em: expect.any(String), por: "automatica" } },
    });
    expect(cap.rpc.some((r) => r.fn === "emit_event")).toBe(true);
  });

  it.each([
    ["com dono", undefined],
    ["sem dono", semDono()],
  ])("cron, conversa %s: sinal humano depois do corte → nada volta à IA, conflito SEM detalhe", async (_nome, conversa) => {
    const cap = novaCaptura();
    const res = await retomarPeloCron(
      cenarioComAtendimentoHumano({
        ...(conversa ? { conversa } : {}),
        respostaDepoisDoCorte: true,
        contato: { id: CONTATO, ai_opt_out: false, force_human: true },
      }),
      cap,
    );
    expect(res).toEqual({ ok: false, erro: "assignment_conflict" });
    // A marca entrou antes da trava e saiu junto com a recusa: nada de
    // `ia_retomada` de uma devolução que o corte desfez.
    const naConversa = escritasDaConversa(cap);
    expect(naConversa).toHaveLength(2);
    expect(naConversa.at(-1)?.valores.metadata).not.toHaveProperty("ia_retomada");
    expect(cap.rpc.some((r) => r.fn === "emit_event")).toBe(false);
    expect(cap.updates.filter((u) => u.tabela === "contacts")).toEqual([
      { tabela: "contacts", valores: { force_human: false } },
      { tabela: "contacts", valores: { force_human: true } },
    ]);
  });

  it("cron: erro de banco na devolução volta COM detalhe e restaura a trava", async () => {
    const cap = novaCaptura();
    const res = await retomarPeloCron(
      cenarioComAtendimentoHumano({
        erroNaDevolucaoPorPrazo: { message: "deadlock detected" },
        contato: { id: CONTATO, ai_opt_out: false, force_human: true },
      }),
      cap,
    );
    expect(res).toEqual({ ok: false, erro: "assignment_conflict", detalhe: "deadlock detected" });
    // A trava volta e a marca sai: a devolução não aconteceu, nem metade dela.
    expect(cap.updates.filter((u) => u.tabela === "contacts").at(-1)).toEqual({
      tabela: "contacts",
      valores: { force_human: true },
    });
    expect(escritasDaConversa(cap).at(-1)?.valores.metadata).not.toHaveProperty("ia_retomada");
  });

  it("é idempotente: repetir com a conversa já no agente segue devolvendo ok", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({
        conversa: conversaPassadaAHumano({
          assigned_to_user_id: null,
          assignee_kind: "ai",
          bot_silenced_until: null,
          status: "ai_handling",
        }),
      }),
      cap,
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.jaEstavaComOAgente).toBe(true);
  });

  it("conversa encerrada não é reaberta pela volta", async () => {
    const cap = novaCaptura();
    await retomar(
      cenarioComAtendimentoHumano({
        conversa: conversaPassadaAHumano({ status: "closed", assigned_to_user_id: null }),
      }),
      cap,
    );
    expect(escritaDoComando(cap)?.valores.status).toBe("closed");
  });

  // ─── A TRAVA PERMANENTE "SEMPRE ATENDIMENTO HUMANO" (issue 2379) ──────────
  //
  // O defeito que estes casos prendem: a devolução — CLICADA ou AUTOMÁTICA —
  // limpava `contacts.force_human` e trazia a conversa de volta para a IA de um
  // contato que a operação marcou para ficar com humano para sempre. A marca é
  // `contacts.ai_opt_out` (migration 0624), separada da trava de handoff, e é
  // lida ANTES de qualquer escrita: com ela ligada, a função recusa e o estado
  // volta intacto.
  //
  // Escritos por EFEITO OBSERVÁVEL, pelo mesmo motivo do resto do arquivo: um
  // caso que só pedisse "recusou" continuaria verde se alguém recusasse DEPOIS
  // de já ter limpado a trava — que é exatamente o formato do defeito original.

  it("contato com a trava permanente NÃO é devolvido à IA: recusa sem tocar em nada", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({ contato: { id: CONTATO, ai_opt_out: true } }),
      cap,
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.erro).toBe("contato_sempre_humano");
    // NADA escrito: nem a conversa (que voltaria para a IA), nem o contato (que
    // perderia force_human), nem a autorização do allowlist.
    expect(cap.updates, "escreveu estado com a trava ligada").toEqual([]);
    expect(cap.inserts).toEqual([]);
    expect(cap.rpc.map((c) => c.fn), "emitiu sinal de retomada").toEqual([]);
  });

  it("devolução AUTOMÁTICA (cron) respeita a MESMA trava — é o caminho que a issue mediu", async () => {
    const cap = novaCaptura();
    const cron: Actor = { type: "webhook_source", id: "cron:handoff-devolucao" };
    const res = await retomar(
      cenarioComAtendimentoHumano({ contato: { id: CONTATO, ai_opt_out: true } }),
      cap,
      cron,
      { automatica: { minutos: 60 } },
    );

    // O cron chama a MESMA função — o conserto é um só para os dois caminhos.
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.erro).toBe("contato_sempre_humano");
    expect(cap.updates).toEqual([]);
    expect(cap.rpc).toEqual([]);
  });

  it("contato SEM a trava permanente continua sendo devolvido — o controle do mesmo cenário", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({ contato: { id: CONTATO, ai_opt_out: false } }),
      cap,
    );

    expect(res.ok).toBe(true);
    expect(cap.updates.filter((u) => u.tabela === "contacts")).toContainEqual({
      tabela: "contacts",
      valores: { force_human: false },
    });
  });

  it("marca ligada ENTRE a leitura e a escrita: a escrita confere a marca e nada é devolvido", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({
        // A leitura viu o contato sem a marca; quando a escrita chega, ela está ligada.
        contato: { id: CONTATO, ai_opt_out: false, force_human: true },
        marcaNaEscrita: true,
      }),
      cap,
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.erro).toBe("contato_sempre_humano");
    // A escrita condicionada casou 0 linhas no banco, então nada foi devolvido —
    // e a marca que entrou antes dela (#6117) sai. Dono, silêncio, autorização,
    // sinal e linha do tempo ficam intocados.
    expect(cap.updates.filter((u) => u.tabela === "contacts")).toEqual([
      { tabela: "contacts", valores: { force_human: false } },
    ]);
    expect(escritasDaConversa(cap).at(-1)?.valores.metadata).not.toHaveProperty("ia_retomada");
    expect(cap.inserts).toEqual([]);
    expect(cap.rpc).toEqual([]);
  });

  it("leitura do contato falhando: fail-closed — recusa sem escrever nada", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({ erroAoLerContato: { message: "conexao caiu" } }),
      cap,
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.erro).toBe("contact_state_unreadable");
    expect(cap.updates).toEqual([]);
  });

  // ─── FECHAR COM "DEVOLVER AO AUTOMÁTICO" (#3313, item 1) ───────────────────
  //
  // O fechamento da conversa NÃO tem regra própria: ele chama esta função
  // DEPOIS de a `fn_service_status` gravar `closed` (`app/api/v1/conversations/
  // [id]/close/route.ts`). Estes dois casos prendem o que a ordem escolhida
  // significa no banco — a conversa encerrada NÃO reabre, e a trava do contato
  // vai embora; o contato marcado para ficar com gente continua com gente.

  it("conversa já encerrada: a devolução solta a trava e NÃO reabre o atendimento", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({
        conversa: conversaPassadaAHumano({ status: "closed", assigned_to_user_id: null }),
        contato: { id: CONTATO, ai_opt_out: false },
      }),
      cap,
    );

    expect(res.ok).toBe(true);
    expect(cap.updates.filter((u) => u.tabela === "contacts")).toContainEqual({
      tabela: "contacts",
      valores: { force_human: false },
    });
    const naConversa = escritaDoComando(cap);
    expect(naConversa?.valores).toMatchObject({
      status: "closed",
      bot_silenced_until: null,
      assignee_kind: "ai",
    });
  });

  it("fechar com o contato marcado 'sempre atendimento humano': segue com a equipe, nada é escrito", async () => {
    const cap = novaCaptura();
    const res = await retomar(
      cenarioComAtendimentoHumano({
        conversa: conversaPassadaAHumano({ status: "closed", assigned_to_user_id: null }),
        contato: { id: CONTATO, ai_opt_out: true },
      }),
      cap,
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.erro).toBe("contato_sempre_humano");
    expect(cap.updates, "a conversa fechou e a trava CONTINUA — é isso que a tela conta").toEqual([]);
    expect(cap.rpc).toEqual([]);
  });
});

/**
 * A DEVOLUÇÃO GRAVA A MARCA QUE SEGURA O RODÍZIO, E UMA PESSOA ENCERRA A
 * CLASSIFICAÇÃO DA IA (D6 numa instalação de teste, 2026-11-20).
 */
describe("a marca da retomada e a classificação da IA", () => {
  async function retomarComo(
    cenario: CenarioBanco,
    cap: Captura,
    extra: { origem?: OrigemDaRetomada; limparClassificacaoDaIa?: boolean },
  ) {
    return devolverAtendimentoAoAgente(
      {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        supabase: fazerSupabase(cenario, cap) as any,
        organizationId: ORG,
        actor: USUARIO,
        requestId: "req-1",
      },
      { conversationId: CONV, ...extra },
    );
  }

  it("⭐ a marca `ia_retomada` entra ANTES da soltura da trava, preservando o metadata que já existia", async () => {
    limparSetor.mockReset();
    const cap = novaCaptura();
    const cenario = cenarioComAtendimentoHumano({
      conversa: conversaPassadaAHumano({ metadata: { setor_origem: "ia", outra_chave: 1 } }),
    });
    await retomarComo(cenario, cap, { limparClassificacaoDaIa: true });

    // A ordem é o que a issue #6117 mede: a marca sai na PRIMEIRA escrita, antes
    // de a trava do contato cair. O merge do jsonb é o de sempre — as chaves dos
    // outros módulos sobrevivem.
    const naConversa = escritasDaConversa(cap);
    const indiceDaMarca = naConversa.findIndex((u) => "metadata" in u.valores);
    const indiceDaTrava = cap.updates.findIndex(
      (u) => u.tabela === "contacts" && u.valores.force_human === false,
    );
    expect(indiceDaMarca, "a marca foi escrita").toBe(0);
    expect(indiceDaTrava, "a trava saiu depois da marca").toBeGreaterThan(indiceDaMarca);

    const metadata = naConversa[0]?.valores.metadata as Record<string, unknown>;
    expect(metadata.outra_chave).toBe(1);
    expect(metadata.setor_origem).toBe("ia");
    expect(metadata.ia_retomada).toMatchObject({ por: "pessoa" });
    expect(Number.isFinite(Date.parse(String((metadata.ia_retomada as { em: string }).em)))).toBe(true);

    // O comando repete a MESMA marca — um `em` só para a devolução inteira.
    const comando = escritaDoComando(cap);
    expect(comando?.valores).toMatchObject({ assignee_kind: "ai", bot_silenced_until: null });
    expect((comando?.valores.metadata as Record<string, unknown>).ia_retomada).toEqual(
      metadata.ia_retomada,
    );
  });

  it("a devolução automática também marca — por `automatica` — e NÃO limpa a classificação", async () => {
    limparSetor.mockReset();
    const cap = novaCaptura();
    await retomarComo(cenarioComAtendimentoHumano(), cap, { origem: { automatica: { minutos: 60 } } });
    const metadata = escritaDoComando(cap)?.valores.metadata as Record<string, unknown>;
    expect(metadata.ia_retomada).toMatchObject({ por: "automatica" });
    expect(limparSetor).not.toHaveBeenCalled();
  });

  it("sem o pedido explícito (ex.: a reação à derivação técnica) a classificação fica", async () => {
    limparSetor.mockReset();
    const cap = novaCaptura();
    await retomarComo(cenarioComAtendimentoHumano(), cap, {});
    expect(limparSetor).not.toHaveBeenCalled();
  });

  it("uma PESSOA devolveu: a limpeza é chamada uma vez, para esta conversa e organização, com o cliente de serviço para o módulo", async () => {
    limparSetor.mockReset();
    limparSetor.mockResolvedValue({ limpou: true, de: "setor-tecnico" });
    const cap = novaCaptura();
    const res = await retomarComo(cenarioComAtendimentoHumano(), cap, { limparClassificacaoDaIa: true });
    expect(res.ok).toBe(true);
    expect(limparSetor).toHaveBeenCalledTimes(1);
    expect(limparSetor.mock.calls[0]![0]).toMatchObject({
      organizationId: ORG,
      conversationId: CONV,
      admin: servico,
      ator: { tipo: "user", userId: ATENDENTE },
    });
  });

  it("a limpeza falhar (ou lançar) NÃO derruba a devolução: o comando já voltou para a IA", async () => {
    limparSetor.mockReset();
    limparSetor.mockRejectedValue(new Error("banco fora"));
    const cap = novaCaptura();
    const res = await retomarComo(cenarioComAtendimentoHumano(), cap, { limparClassificacaoDaIa: true });
    expect(res.ok).toBe(true);
    expect(cap.rpc.map((r) => r.fn)).toContain("emit_event");
  });
});

// ─── A RECUSA DO ATENDIMENTO AUTOMATIZADO ───────────────────────────────────
//
// A regra: o contato cujo titular recusou o atendimento automatizado
// (`contacts.consent.automated_service`) não é devolvido ao agente pela
// devolução (botão, encerramento, comando, ferramenta e devolução por prazo);
// a conversa continua com a equipe. Quem registra a recusa é o
// formulário de captação (`fn_authorize_ai_form_capture`), e a devolução a lê
// onde ela está gravada.
//
// Cada linha da tabela é a forma como UM chamador chama a função. Todos passam
// pela mesma porta, e é nela que a regra mora.
describe("a devolução respeita a recusa do atendimento automatizado", () => {
  const RECUSA = { automated_service: { declined_at: "2026-12-01T10:00:00Z", source: "formulario:f1" } };
  const contatoQueRecusou = (consent: Record<string, unknown> = RECUSA) => ({
    id: CONTATO,
    ai_opt_out: false,
    force_human: true,
    consent,
  });
  const SISTEMA: Actor = { type: "webhook_source", id: "sistema" };

  type Entrada = Parameters<typeof devolverAtendimentoAoAgente>[1];
  function devolver(cenario: CenarioBanco, cap: Captura, actor: Actor, entrada: Omit<Entrada, "conversationId">) {
    return devolverAtendimentoAoAgente(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { supabase: fazerSupabase(cenario, cap) as any, organizationId: ORG, actor, requestId: "req-1" },
      { conversationId: CONV, ...entrada },
    );
  }

  const CHAMADORES: Array<[string, Actor, Omit<Entrada, "conversationId">, Record<string, unknown>]> = [
    ["botão da tela e encerrar devolvendo", USUARIO, { expectedAssignee: ATENDENTE, limparClassificacaoDaIa: true }, {}],
    [
      "devolução por prazo vencido",
      SISTEMA,
      {
        origem: { automatica: { minutos: 60 } },
        expectedAssignee: ATENDENTE,
        semSinalHumanoDesde: "2026-12-01T09:00:00Z",
      },
      {},
    ],
    ["comando #on do celular", SISTEMA, { limparClassificacaoDaIa: true }, {}],
    ["tool chamada por pessoa ou integração", USUARIO, { limparClassificacaoDaIa: true }, {}],
    ["devolução da passagem técnica", SISTEMA, { expectedAssignee: null }, { assigned_to_user_id: null, assignee_kind: "ai" }],
  ];

  it.each(CHAMADORES)("%s: o contato segue com a equipe e nada é escrito", async (_nome, actor, entrada, conversa) => {
    const cap = novaCaptura();
    const res = await devolver(
      cenarioComAtendimentoHumano({ conversa: conversaPassadaAHumano(conversa), contato: contatoQueRecusou() }),
      cap,
      actor,
      entrada,
    );

    expect(res.ok, "devolveu ao agente o contato cujo titular recusou").toBe(false);
    if (!res.ok) expect(res.erro).toBe(RECUSA_DO_ATENDIMENTO_AUTOMATIZADO);
    // `force_human` intacto, nada reautorizado, dono e silêncio como estavam.
    expect(cap.updates).toEqual([]);
    expect(cap.inserts).toEqual([]);
    expect(cap.rpc).toEqual([]);
  });

  // FALHA FECHADA: com o campo presente, só a concessão explícita e bem formada
  // libera. Um formato que a leitura não reconhece não pode virar devolução.
  it.each<[string, unknown]>([
    ["`granted: false`", { granted: false }],
    ["booleano solto `automated_service: false`", false],
    ["`granted` em texto: \"false\"", { granted: "false" }],
    ["`granted` em texto: \"true\"", { granted: "true" }],
    ["objeto vazio", {}],
    ["concessão com recusa posterior", { granted: true, declined_at: "2026-12-01T10:00:00Z" }],
  ])("formato %s: conta como recusa e nada é escrito", async (_nome, valor) => {
    const cap = novaCaptura();
    const res = await devolver(
      cenarioComAtendimentoHumano({ contato: contatoQueRecusou({ automated_service: valor }) }),
      cap,
      USUARIO,
      {},
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.erro).toBe(RECUSA_DO_ATENDIMENTO_AUTOMATIZADO);
    expect(cap.updates).toEqual([]);
  });

  it.each([
    ["consentiu", { automated_service: { granted: true } }],
    ["recusou só marketing", { marketing: { declined_at: "2026-12-01T10:00:00Z" } }],
    ["ninguém perguntou", {}],
    ["campo nulo", { automated_service: null }],
  ])("controle — %s: continua sendo devolvido", async (_nome, consent) => {
    const cap = novaCaptura();
    const res = await devolver(cenarioComAtendimentoHumano({ contato: contatoQueRecusou(consent) }), cap, USUARIO, {});
    expect(res.ok).toBe(true);
    expect(cap.updates).toContainEqual({ tabela: "contacts", valores: { force_human: false } });
  });

  it("recusa registrada ENTRE a leitura e a escrita: a trava volta e nada é devolvido", async () => {
    const cap = novaCaptura();
    const res = await devolver(
      cenarioComAtendimentoHumano({ contato: contatoQueRecusou({}), consentNaEscrita: RECUSA }),
      cap,
      USUARIO,
      {},
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.erro).toBe(RECUSA_DO_ATENDIMENTO_AUTOMATIZADO);
    expect(cap.updates.filter((u) => u.tabela === "contacts").at(-1)).toEqual({
      tabela: "contacts",
      valores: { force_human: true },
    });
    expect(escritasDaConversa(cap).at(-1)?.valores.metadata).not.toHaveProperty("ia_retomada");
    expect(escritaDoComando(cap)).toBeUndefined();
    expect(cap.inserts).toEqual([]);
    expect(cap.rpc).toEqual([]);
  });
});
