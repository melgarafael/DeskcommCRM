/**
 * RAJADA NA MESMA LINHA NÃO PODE ACABAR EM `55P03` (issue #5219).
 *
 * ─── O defeito, como o relato o mediu ────────────────────────────────────────
 *
 * Num único minuto de uso normal do Inbox, o log do Postgres mostrou 8 × `55P03`
 * (`lock timeout`), 1 × `57014` (`statement timeout`) e 1 × `40P01` (deadlock),
 * com cinco processos esperando a MESMA tupla de `contacts` por 1,0–1,6 s e dois
 * esperando a MESMA tupla de `conversations` por até 3,4 s.
 *
 * O log do container fecha o diagnóstico: naquele minuto entraram QUATRO
 * mensagens distintas e QUATROZE entregas — uma mensagem inbound foi
 * reentregue SEIS vezes (`waha.ingest: inbound ja ingerido, dedup por
 * external_id`) —, e o `57014` de 8 s aconteceu DENTRO do `INSERT INTO messages`
 * (`fn_emit_message_event → fn_log_event → insert into event_log`), isto é: uma
 * transação da linha passou do `statement_timeout` inteiro, e quem estava atrás
 * dela desistiu aos 4 s do papel `authenticator` (migration 0243) — `55P03` —,
 * foi reentregue pelo WAHA e voltou para a MESMA fila.
 *
 * ─── A causa, e por que o conserto é de ESCOPO, não de prazo ───────────────
 *
 * A rajada chega como N requisições CONCORRENTES do mesmo chat. Cada uma abria
 * a sua transação na mesma linha do banco — contato, conversa, o INSERT da
 * mensagem e o carimbo da conversa —, e o banco virava a fila, com prazo. Pior:
 * o dedup por `external_id` do caminho de ENTRADA só acontecia no INSERT, então
 * até a sexta reentrega da mesma mensagem pagava contato + conversa antes de
 * descobrir que não tinha nada para gravar. E as duas RPCs escreviam a linha
 * INTEIRA mesmo quando o payload não trazia nada de novo (`updated_at = now()` e
 * o mesmo `source_metadata`): um UPDATE que não muda nada ainda assim pega trava
 * exclusiva de tupla.
 *
 * Medido em Postgres 17, duas sessões, com `lock_timeout = 300ms` e as funções
 * da `main` de hoje:
 *
 *     B> ERROR: canceling statement due to lock timeout
 *     B> CONTEXT: while locking tuple (0,1) in relation "conversations"
 *     B> SQL statement "insert into public.conversations … on conflict … do update set updated_at = now()"
 *
 * A sessão A apenas segurava a linha (`select … for update`), como a transação
 * da mensagem anterior; a B não tinha NADA para escrever.
 *
 * O caminho de SAÍDA já fazia duas das três coisas desde o #196: lê por
 * `external_id` ANTES de qualquer RPC e sai (`handleOutboundFromUserPhone`,
 * "ECO DO PRÓPRIO ENVIO"). Por isso os 8 ecos daquele minuto não entraram na
 * fila. O conserto dá ao caminho de ENTRADA a mesma leitura, põe a conversa numa
 * fila LOCAL (uma transação por vez, sem prazo para estourar) e tira do upsert a
 * escrita que não tinha o que escrever. NUNCA aumentar o `lock_timeout`.
 *
 * ─── O que este arquivo mede, e o que NÃO mede ──────────────────────────────
 *
 * 1. PELO CAMINHO DE PRODUÇÃO (`dispatchWahaEvent`): a rajada do relato contra um
 *    banco de mentira cuja ÚNICA regra é a do relato — a transação da linha dura
 *    mais que os 4 s do `lock_timeout` (o `57014` prova ≥ 8 s), então duas
 *    transações da mesma linha abertas ao mesmo tempo terminam em `55P03` para a
 *    de trás. É o modelo mais generoso com o defeito que o log permite: basta a
 *    SEGUNDA chegar enquanto a primeira está no ar.
 * 2. A CONTAGEM por entrega: quantas transações cada entrega abre na linha. É ela
 *    que muda com o conserto, e é ela que este arquivo trava.
 * 3. O SQL (âncora no fonte): o upsert da conversa não escreve quando a conversa
 *    existe e o do contato só escreve quando o payload muda alguma coluna. É o
 *    que tira as duas posições de fila por mensagem NOVA — e é o que o dublê de
 *    (1) NÃO consegue enxergar, porque ele modela a linha, não o corpo da RPC.
 *    Quem prova o comportamento do SQL é a medição de duas sessões citada no
 *    corpo do PR; no CI, `pnpm test:db` aplica o baseline.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

// `ingest.ts` importa `@/lib/audit` (→ supabase/server → env) e o pipeline local;
// os dois mocks cortam a cadeia sem tocar no que está sob teste.
vi.mock("@/lib/audit", async () => {
  const real = await vi.importActual<Record<string, unknown>>("@/lib/audit");
  return { ...real, audit: vi.fn() };
});
vi.mock("@/lib/dev/kick-local-pipeline", async () => {
  const real = await vi.importActual<Record<string, unknown>>("@/lib/dev/kick-local-pipeline");
  return { ...real, acelerarPipelineDeEventos: vi.fn() };
});

import { dispatchWahaEvent, type WahaEnvelope, type WahaPayload } from "@/lib/waha/ingest";

const RAIZ = join(__dirname, "..", "..");

const ORG = "org-1";
const SESSION = { id: "sessao-1", organization_id: ORG };
const OUTRO_CHAT = "5511999999999@c.us";

interface LinhaMensagem {
  id: string;
  organization_id: string;
  channel_session_id: string;
  external_id: string;
  direction: string;
  contact_id: string;
  body: string | null;
}

/**
 * Banco de mentira com a ÚNICA regra de banco de que o desfecho depende.
 *
 * Do relato: a transação que pega a linha fica com ela por mais que os 4 s do
 * `lock_timeout` (o `57014` de 8 s é essa transação passando do
 * `statement_timeout`). Logo, duas transações da MESMA linha abertas ao mesmo
 * tempo só podem terminar de um jeito: a de trás recebe `55P03`.
 *
 * O dublê NÃO decide o que é escrita: quem decide é o código — se o ingest parar
 * de chamar a RPC antes de saber que a mensagem já existe (ou se as chamadas
 * deixarem de se sobrepor), a falha deixa de existir. É por isso que a prova vale.
 */
function bancoDaMesmaLinha() {
  const messages: LinhaMensagem[] = [];
  const escritasPorEntrega = new Map<string, string[]>();
  /**
   * Quem está com cada linha agora. Uma linha = a ficha do contato daquele chat
   * (o `fn_service_lock` é por contato): chats diferentes são linhas diferentes.
   */
  const donoDaLinha = new Map<string, string | null>();
  /** Quantas transações se sobrepuseram na MESMA linha (deveria ser zero). */
  let sobreposicoes = 0;

  async function entrarNaLinha(etapa: string, entrega: string, linha: string) {
    const dono = donoDaLinha.get(linha) ?? null;
    if (dono !== null && dono !== entrega) {
      sobreposicoes += 1;
      return {
        code: "55P03",
        message: `canceling statement due to lock timeout (${etapa}: a linha está com ${dono})`,
      };
    }
    donoDaLinha.set(linha, entrega);
    escritasPorEntrega.set(entrega, [...(escritasPorEntrega.get(entrega) ?? []), etapa]);
    return null;
  }

  /** A consulta encadeável: `.eq().in().neq().is().order().limit().maybeSingle()`. */
  const consulta = (nome: string) => {
    const filtros: Array<[string, unknown]> = [];
    const diferentes: Array<[string, unknown]> = [];
    const q = {
      eq(coluna: string, valor: unknown) {
        filtros.push([coluna, valor]);
        return q;
      },
      in(coluna: string, valores: unknown[]) {
        filtros.push([coluna, valores]);
        return q;
      },
      neq(coluna: string, valor: unknown) {
        diferentes.push([coluna, valor]);
        return q;
      },
      is(coluna: string, valor: unknown) {
        filtros.push([coluna, valor]);
        return q;
      },
      gte() {
        return q;
      },
      order() {
        return q;
      },
      limit() {
        return q;
      },
      maybeSingle() {
        if (nome !== "messages") return Promise.resolve({ data: null, error: null });
        const casam = (m: LinhaMensagem) =>
          filtros.every(([c, v]) => {
            const valor = (m as unknown as Record<string, unknown>)[c];
            return Array.isArray(v) ? v.includes(valor) : valor === v;
          }) && diferentes.every(([c, v]) => (m as unknown as Record<string, unknown>)[c] !== v);
        const achada = messages.find(casam);
        return Promise.resolve({
          data: achada ? { id: achada.id, contact_id: achada.contact_id, body: achada.body } : null,
          error: null,
        });
      },
      then(ok: (v: unknown) => unknown) {
        if (nome !== "messages") return Promise.resolve(ok({ data: [], error: null }));
        const casam = (m: LinhaMensagem) =>
          filtros.every(([c, v]) => (m as unknown as Record<string, unknown>)[c] === v);
        return Promise.resolve(ok({ data: messages.filter(casam), error: null }));
      },
    };
    return q;
  };

  /**
   * Um `admin` com o rótulo da entrega (a contagem sai POR entrega) e a linha
   * que ele disputa — uma por chat, como a ficha do contato no banco.
   */
  function adminDa(entrega: string, filaDaLinha = "contato-do-chat") {
    return {
      from: (nome: string) => ({
        select: () => consulta(nome),
        insert: (linha: Record<string, unknown>) => ({
          select: () => ({
            async maybeSingle() {
              if (nome !== "messages") return { data: { id: "x" }, error: null };
              // A linha é tomada ANTES do unique: o INSERT passa pelo
              // `trg_message_service_lock` e, na mesma transação, pelo
              // `fn_emit_message_event` (o `57014` do relato).
              const erroDeTrava = await entrarNaLinha("messages.insert", entrega, filaDaLinha);
              if (erroDeTrava) {
                donoDaLinha.set(filaDaLinha, null);
                return { data: null, error: erroDeTrava };
              }
              const externo = linha.external_id as string;
              const colide = messages.some(
                (m) =>
                  m.organization_id === linha.organization_id &&
                  m.channel_session_id === linha.channel_session_id &&
                  m.external_id === externo,
              );
              if (colide) {
                donoDaLinha.set(filaDaLinha, null);
                return {
                  data: null,
                  error: {
                    code: "23505",
                    message: 'duplicate key value violates "messages_org_external_id_unique"',
                  },
                };
              }
              const nova = { id: `msg-${messages.length + 1}`, ...linha } as LinhaMensagem;
              messages.push(nova);
              donoDaLinha.set(filaDaLinha, null);
              return { data: { id: nova.id }, error: null };
            },
          }),
        }),
        update: () => {
          const encadeavel: { error: null; eq: () => typeof encadeavel; in: () => typeof encadeavel } = {
            error: null,
            eq: () => encadeavel,
            in: () => encadeavel,
          };
          return encadeavel;
        },
      }),
      rpc: async (fn: string) => {
        if (
          fn !== "fn_upsert_wa_contact" &&
          fn !== "fn_upsert_wa_conversation" &&
          fn !== "fn_mark_conversation_message"
        ) {
          return { data: null, error: null };
        }
        const erro = await entrarNaLinha(fn, entrega, filaDaLinha);
        donoDaLinha.set(filaDaLinha, null);
        if (erro) return { data: null, error: erro };
        if (fn === "fn_upsert_wa_contact") return { data: "contato-1", error: null };
        if (fn === "fn_upsert_wa_conversation") return { data: "conversa-1", error: null };
        return { data: null, error: null };
      },
    };
  }

  return {
    adminDa,
    escritas: escritasPorEntrega,
    messages,
    sobreposicoes: () => sobreposicoes,
  };
}

function envelope(p: WahaPayload): WahaEnvelope {
  return { event: "message", session: "default", payload: p };
}

/** O inbound do relato: texto, no mesmo chat, entregue várias vezes. */
function inbound(n: number, chat = "5511968914004@c.us"): WahaPayload {
  return {
    id: `false_${chat.split("@")[0]}_3EB0RAJADA${n}`,
    from: chat,
    fromMe: false,
    body: `mensagem ${n} da rajada`,
    timestamp: 1_760_000_000 + n,
  };
}

describe("a rajada de reentregas não abre transação que trava a linha (issue #5219)", () => {
  it("⭐ as SEIS entregas da mesma mensagem passam sem nenhum 55P03", async () => {
    // O cenário do relato, no lado que ele mediu: UMA mensagem inbound
    // reentregue seis vezes entre 14:17:52 e 14:19:56 UTC, enquanto a transação
    // do INSERT ainda estava no ar (o `57014` de 8 s do mesmo minuto). Hoje as
    // seis abrem transação juntas na mesma linha: as cinco de trás estouram os
    // 4 s do `lock_timeout`, viram `55P03`, e o WAHA reentrega — realimentando.
    const banco = bancoDaMesmaLinha();

    const entregas = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => {
        const entrega = `entrega ${i + 1}`;
        return dispatchWahaEvent(
          banco.adminDa(entrega) as never,
          SESSION as never,
          envelope(inbound(1)),
          `req-${i + 1}`,
        );
      }),
    );

    const falhas = entregas.flatMap((e) => (e.status === "rejected" ? [e.reason as Error] : []));
    const resumo = falhas.map((f) => `${f.name}: ${f.message}`).join(" | ");
    expect(
      falhas.map((f) => f.message).join(" | "),
      `a rajada estourou o lock_timeout de 4s (transações sobrepostas na linha: ${banco.sobreposicoes()}) — ${resumo}`,
    ).toBe("");

    // A contagem que o conserto move: quantas transações cada entrega abre.
    const porEntrega = Array.from({ length: 6 }, (_, i) => banco.escritas.get(`entrega ${i + 1}`) ?? []);
    const total = porEntrega.reduce((soma, e) => soma + e.length, 0);
    expect(total, "as seis entregas da MESMA mensagem custaram transações demais na linha").toBe(4);
    expect(porEntrega[0], "a entrega que GRAVA a mensagem não pode perder nada do caminho").toEqual([
      "fn_upsert_wa_contact",
      "fn_upsert_wa_conversation",
      "messages.insert",
      "fn_mark_conversation_message",
    ]);
    for (const [i, escritas] of porEntrega.entries()) {
      if (i === 0) continue;
      expect(
        escritas,
        `a ${i + 1}ª entrega da MESMA mensagem abriu ${escritas.length} transação(ões) na linha ` +
          `(${escritas.join(", ")}): reentrega não tem o que escrever — só ler e sair`,
      ).toEqual([]);
    }
    expect(banco.messages, "e a mensagem tem de existir UMA vez").toHaveLength(1);
  });

  it("controle: mensagens DIFERENTES no mesmo chat continuam entrando, uma de cada vez", async () => {
    const banco = bancoDaMesmaLinha();

    const entregas = await Promise.allSettled(
      Array.from({ length: 3 }, (_, i) =>
        dispatchWahaEvent(
          banco.adminDa(`distinta ${i + 1}`) as never,
          SESSION as never,
          envelope(inbound(i + 1)),
          `req-d${i + 1}`,
        ),
      ),
    );

    expect(
      entregas.filter((e) => e.status === "rejected").map((e) => (e as PromiseRejectedResult).reason.message),
      "a fila da conversa não pode recusar mensagem nova",
    ).toEqual([]);
    expect(banco.messages, "três mensagens distintas, três linhas").toHaveLength(3);
    expect(banco.sobreposicoes(), "nenhuma transação da linha pode se sobrepor à outra").toBe(0);
  });

  it("controle: chats DIFERENTES não esperam na fila um do outro", async () => {
    const banco = bancoDaMesmaLinha();

    const entregas = await Promise.allSettled([
      dispatchWahaEvent(
        banco.adminDa("chat A", "linha do chat A") as never,
        SESSION as never,
        envelope(inbound(1)),
        "req-a",
      ),
      dispatchWahaEvent(
        banco.adminDa("chat B", "linha do chat B") as never,
        SESSION as never,
        envelope(inbound(2, OUTRO_CHAT)),
        "req-b",
      ),
    ]);

    expect(
      entregas.filter((e) => e.status === "rejected").map((e) => (e as PromiseRejectedResult).reason.message),
      "chat diferente tem fila própria: não pode haver 55P03 entre eles",
    ).toEqual([]);
    expect(banco.messages).toHaveLength(2);
  });

  it("controle: uma mensagem NOVA continua gravando (a rajada não pode virar no-op)", async () => {
    const banco = bancoDaMesmaLinha();

    await dispatchWahaEvent(banco.adminDa("única") as never, SESSION as never, envelope(inbound(7)), "req-unico");

    expect(banco.messages, "a mensagem nova tem que existir no banco").toHaveLength(1);
    expect(banco.messages[0]!.external_id).toBe("false_5511968914004_3EB0RAJADA7");
    expect(banco.escritas.get("única") ?? []).toContain("fn_mark_conversation_message");
  });
});

describe("o upsert da ingestão não escreve quando não há o que mudar (issue #5219)", () => {
  const RELEITURA_TRAVADA =
    /if v_phone is not null and v_telefone_antes is null then\s+select phone_number into v_telefone_antes\s+from public\.contacts where id = v_id for update;\s+end if;/;
  const MIGRATION = join(
    RAIZ,
    "supabase/migrations/20261206120002_9664_upsert_da_ingestao_nao_escreve_a_toa.sql",
  );
  const BASELINE = join(RAIZ, "supabase/baseline.sql");

  it("controle: a migration existe, não está vazia e o baseline a espelha", () => {
    const migration = readFileSync(MIGRATION, "utf8");
    const baseline = readFileSync(BASELINE, "utf8");
    expect(migration.length).toBeGreaterThan(1_000);
    expect(baseline.includes(migration), "o apêndice do baseline tem de ser o MESMO texto").toBe(true);
  });

  it("a conversa que já existe é LIDA, não reescrita (`do update set updated_at` sai)", () => {
    const migration = readFileSync(MIGRATION, "utf8");
    const conversa = migration.slice(
      migration.indexOf("function public.fn_upsert_wa_conversation"),
      migration.indexOf("function public.fn_upsert_wa_contact"),
    );

    expect(
      conversa,
      "`on conflict do update set updated_at = now()` escreve a MESMA linha a cada mensagem: " +
        "versão nova, trava exclusiva de tupla e uma posição na fila por entrega",
    ).not.toMatch(/do update\s+set/i);
    expect(conversa, "o caminho de leitura tem de vir antes do INSERT").toMatch(
      /select id into v_id from public\.conversations[\s\S]*if v_id is not null then return v_id; end if;[\s\S]*insert into public\.conversations/i,
    );
  });

  it("o contato só é reescrito quando o payload muda alguma coluna", () => {
    const migration = readFileSync(MIGRATION, "utf8");
    const ramo = migration.slice(migration.indexOf("function public.fn_upsert_wa_contact"));

    // O UPDATE do ramo "já existe" passa a ter guarda de conteúdo: se nada muda,
    // ele casa ZERO linhas e o Postgres não pega trava nenhuma.
    expect(
      ramo,
      "sem guarda, todo webhook reescreve a ficha do contato só para carimbar updated_at",
    ).toMatch(/where id = v_id\s+and \(/);
    expect(ramo, "a guarda tem de cobrir o notify_name, que é o que muda de verdade").toMatch(
      /source_metadata->>'notify_name'/,
    );
  });

  it("a função do contato continua a VIGENTE: a guarda corta escrita, não comportamento", () => {
    const migration = readFileSync(MIGRATION, "utf8");
    const ramo = migration.slice(migration.indexOf("function public.fn_upsert_wa_contact"));

    // Reescrever `fn_upsert_wa_contact` "de memória", a partir de uma versão
    // antiga do baseline, apaga em silêncio o que a main ganhou depois dela. O
    // conserto é UMA condição no `where`; o resto do corpo tem de ser o de hoje.
    const vigente: Array<[string, string]> = [
      ["contact_phones", "a busca e a gravação do telefone EXTRA (Spec 31/B1)"],
      ["phone_whatsapp", "o selo de WhatsApp da ficha"],
      ["contact.phone_added", "a emissão na transição de telefone vazio (#3315)"],
      ["tag_de_contato_novo", "a tag de contato novo da organização (9611)"],
    ];
    for (const [marca, porque] of vigente) {
      expect(ramo, `o corpo perdeu ${porque}: a migration não pode encolher a função`).toContain(marca);
    }

    // E a leitura do "antes" não pode voltar a travar a linha: o `for update`
    // aqui reintroduziria, em toda mensagem, a fila que o conserto tira.
    expect(ramo, "a primeira leitura do telefone de antes vai sem trava").toMatch(
      /select phone_number into v_telefone_antes\s+from public\.contacts where id = v_id;/,
    );
    expect(
      ramo.replace(RELEITURA_TRAVADA, ""),
      "`select … for update` fora da releitura pega a trava mesmo quando não há o que escrever",
    ).not.toMatch(/for update\s*;/i);
  });

  it("(#3315) a ficha vazia que pode ganhar telefone é relida com a linha travada", () => {
    const migration = readFileSync(MIGRATION, "utf8");
    const ramo = migration.slice(migration.indexOf("function public.fn_upsert_wa_contact"));

    // Dois escritores na mesma ficha vazia liam os dois "vazio" sem trava, e o
    // segundo emitia `contact.phone_added` de novo depois do primeiro gravar. A
    // releitura travada só roda quando há transição possível, então não volta a
    // pôr a rajada na fila.
    expect(
      ramo,
      "sem a releitura travada, dois escritores simultâneos emitem contact.phone_added duas vezes",
    ).toMatch(RELEITURA_TRAVADA);
    const releitura = ramo.search(RELEITURA_TRAVADA);
    expect(releitura, "a releitura tem de vir antes do UPDATE que decide a emissão").toBeLessThan(
      ramo.indexOf("update public.contacts set\n      -- Promove"),
    );
  });
});
