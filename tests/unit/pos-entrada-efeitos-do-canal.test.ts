import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EntradaDeMensagem } from "@/lib/channels/pos-entrada";
import { acelerarFollowupDoInbound, drenarEventosDoInbound } from "@/lib/dev/kick-local-pipeline";
import * as desvios from "@/lib/modulos/desvios-da-entrada";
import { palavraDeSaida } from "@/lib/prospecting/rodape-de-saida";

/**
 * OS EFEITOS QUE TRANSFORMAM UMA MENSAGEM EM TRABALHO.
 *
 * ─── O defeito, medido em produção ──────────────────────────────────────────
 *
 *   ai_agent.dispatch_requested   QR 806   oficial 0
 *   leads a partir da conversa    QR  19   oficial 1  (em 28 conversas)
 *   contatos bloqueados por STOP           0 em 101
 *
 * Opt-out, nascimento do lead e despacho do agente moravam dentro de
 * `lib/waha/ingest.ts`. A pessoa que escrevia para o número oficial entrava no
 * CRM e parava ali: sem card no funil, sem agente, e — o pior — com o pedido de
 * "PARAR" evaporando num canal onde a plataforma cobra por mensagem e pune a
 * denúncia de spam.
 *
 * ─── Por que a maioria dos casos é sobre ORDEM ──────────────────────────────
 *
 * Os três efeitos rodam em sequência, e a sequência é regra de negócio:
 * inverter opt-out e lead faz quem pediu para sair virar card de oportunidade.
 * Uma troca de ordem não quebra tipo nem derruba nada em runtime — quebra em
 * silêncio, semanas depois. Só um teste que observe a ORDEM a segura.
 */

const audit = vi.fn(async () => {});
const garantirLeadDaConversa = vi.fn(async () => ({ criado: true, leadId: "lead-1" }) as never);

const encerraDemanda = vi.fn(async () => ({ lead: {}, jaEstava: false }) as never);

vi.mock("@/lib/audit", () => ({ audit: (...a: unknown[]) => audit(...(a as [])) }));
vi.mock("@/lib/leads/encerramento", () => ({
  encerraDemanda: (...a: unknown[]) => encerraDemanda(...(a as [])),
}));
vi.mock("@/lib/leads/nascimento-do-lead", () => ({
  garantirLeadDaConversa: (...a: unknown[]) => garantirLeadDaConversa(...(a as [])),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
// A inferência pelo horário tem o próprio arquivo de teste
// (`tests/unit/origem-por-horario.test.ts`); aqui só importa QUANDO ela é chamada.
const casarOrigemPorHorario = vi.fn(async (..._a: unknown[]) => {
  sequencia.push("origem:horario");
});
vi.mock("@/lib/leads/origem-por-horario", () => ({
  casarOrigemPorHorario: (...a: unknown[]) => casarOrigemPorHorario(...a),
}));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({
  acelerarFollowupDoInbound: vi.fn(async () => {}),
  drenarEventosDoInbound: vi.fn(async () => {}),
  acelerarPipelineDeEventos: vi.fn(async () => {}),
  kickLocalPipeline: vi.fn(async () => {}),
}));

/** A sequência do que ACONTECEU — é o que os casos de ordem inspecionam. */
let sequencia: string[] = [];
let updateErro: { message: string } | null = null;
let rpcErro: { message: string } | null = null;
let falharDespachoWaha = false;
let despachoWahaGravado = false;
let mensagemWahaGravada: Record<string, unknown> | null = null;
let simularArquivoWaha = false;
const ARQUIVO_WAHA = "10000000-0000-4000-8000-000000000001";
/**
 * O histórico de ENTRADA de quem escreveu, do ponto de vista da guarda de
 * "primeira mensagem". O padrão é o caso honesto e mais comum: a mensagem que
 * esta ingestão está processando é a primeira do contato.
 */
let historicoDoContato: { id: string | null; count: number } = { id: "msg-1", count: 1 };
let historicoErro: { message: string } | null = null;
let ultimoUpdate: Record<string, unknown> | null = null;
let ultimaRpc: Record<string, unknown> | null = null;
/** TODAS as chamadas de RPC, na ordem, com o NOME da função. */
let rpcChamadas: Array<{ nome: string; args: Record<string, unknown> }> = [];
/**
 * Os `.eq()` da leitura de `messages`, na ordem em que chegam. Sem eles, trocar
 * a organização e o contato no call site (dois `string` lado a lado, que o
 * tipo não distingue) passava verde: o fake respondia igual a qualquer filtro.
 */
let filtrosDeMessages: Array<[string, unknown]> = [];
/**
 * O que a tabela do ref devolve quando o UPDATE de consumo roda. `null` é o
 * ref que NÃO casa: já consumido, de outra organização, ou nunca gravado.
 */
let refCasado: {
  utm: Record<string, string>;
  created_at?: string;
  query_raw?: Record<string, unknown>;
} | null = null;
let refGoogleCasado: { gclid: string; query_raw: Record<string, unknown> } | null = null;
let filtrosDoRefGoogle: Record<string, unknown> = {};
let caminhoWaha: "sem conversa" | "pessoal" | "módulo" | "reentrega" | "comercial" = "comercial";
/** Os `.eq()`/`.is()` do consumo do ref — provam a organização e a trava de uso único. */
let filtrosDoRef: Record<string, unknown> = {};
/** Os negócios ABERTOS do contato, como a leitura de `crm_leads` os devolve. */
let leadsAbertos: Array<{ id: string }> = [];
let leadsErro: { message: string } | null = null;
/** Os `.eq()` da leitura de `crm_leads` — provam organização, contato e "só os abertos". */
let filtrosDeLeads: Array<[string, unknown]> = [];
/** As DEMANDAS ABERTAS do contato, como a leitura de `demandas` as devolve (#3288). */
let demandasAbertas: Array<{ id: string; revision: number }> = [];
let demandasErro: { message: string } | null = null;
/** Os `.eq()`/`.is()` da leitura de `demandas` — provam org, contato e "só as abertas". */
let filtrosDeDemandas: Array<[string, unknown]> = [];

/** Imita o builder do PostgREST: encadeável, o efeito acontece no `await`. */
function cadeia(rotulo: string): Record<string, unknown> {
  return new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") {
          return (resolve: (v: unknown) => void) => {
            sequencia.push(rotulo);
            return Promise.resolve({ error: updateErro }).then(resolve);
          };
        }
        return () => cadeia(rotulo);
      },
    },
  ) as Record<string, unknown>;
}

const admin = {
  from(tabela: string) {
    return {
      insert(payload?: Record<string, unknown>) {
        if (simularArquivoWaha && tabela === "messages" && payload && caminhoWaha !== "reentrega") mensagemWahaGravada = { ...payload, id: "msg-1" };
        return {
          select: () => ({
            async maybeSingle() {
              if (caminhoWaha === "reentrega") return { data: null, error: { code: "23505" } };
              return { data: { id: "msg-1" }, error: null };
            },
          }),
        };
      },
      update(payload: Record<string, unknown>) {
        if (tabela === "google_ads_click_refs") {
          const consumo = {
            eq(coluna: string, valor: unknown) {
              filtrosDoRefGoogle[coluna] = valor;
              return consumo;
            },
            is(coluna: string, valor: unknown) {
              filtrosDoRefGoogle[coluna] = valor;
              return consumo;
            },
            select() { return consumo; },
            async maybeSingle() {
              sequencia.push("update:google_ads_click_refs");
              const data = refGoogleCasado;
              refGoogleCasado = null;
              return { data, error: null };
            },
          };
          return consumo;
        }
        if (tabela === "meta_ads_click_refs") {
          const consumo = {
            eq(coluna: string, valor: unknown) {
              filtrosDoRef[coluna] = valor;
              return consumo;
            },
            is(coluna: string, valor: unknown) {
              filtrosDoRef[coluna] = valor;
              return consumo;
            },
            select(_colunas: string) {
              return consumo;
            },
            async maybeSingle() {
              sequencia.push("update:meta_ads_click_refs");
              return { data: refCasado, error: null };
            },
          };
          return consumo;
        }
        ultimoUpdate = payload;
        return cadeia(`update:${tabela}`);
      },
      /**
       * Só `messages` responde. As outras tabelas continuam devolvendo `null`,
       * como antes desta guarda existir: o teste mede o passo da origem, e uma
       * resposta inventada para as vizinhas mudaria o que os outros casos veem.
       */
      select(_colunas: string, _opcoes?: unknown) {
        /** Os filtros DESTA consulta, para o dublê responder o que foi perguntado. */
        const filtros: Array<[string, unknown]> = [];
        const consulta = {
          eq(coluna: string, valor: unknown) {
            filtros.push([coluna, valor]);
            if (tabela === "messages") filtrosDeMessages.push([coluna, valor]);
            if (tabela === "crm_leads") filtrosDeLeads.push([coluna, valor]);
            if (tabela === "demandas") filtrosDeDemandas.push([coluna, valor]);
            return consulta;
          },
          order(_coluna: string, _opcoes?: unknown) {
            return consulta;
          },
          neq() { return consulta; },
          limit(_n: number) {
            return consulta;
          },
          async maybeSingle() {
            if (simularArquivoWaha && tabela === "webhook_events_log") {
              return { data: { id: ARQUIVO_WAHA, status: "error", error_message: "transitoria: timeout" }, error: null };
            }
            if (simularArquivoWaha && tabela === "event_log") {
              return { data: despachoWahaGravado ? { id: "dispatch-1" } : null, error: null };
            }
            if (simularArquivoWaha && tabela === "messages" && _colunas.includes("channel_session_id")) {
              return { data: mensagemWahaGravada, error: null };
            }
            if (simularArquivoWaha && tabela === "conversations" && _colunas === "last_inbound_at") {
              return { data: { last_inbound_at: mensagemWahaGravada?.sent_at }, error: null };
            }
            if (tabela === "contacts" && _colunas === "is_personal") {
              return { data: { is_personal: caminhoWaha === "pessoal" }, error: null };
            }
            if (tabela !== "messages") return { data: null, count: null, error: null };
            // A pergunta por UMA mensagem (`external_id`) não é a pergunta pelo
            // histórico do contato: o `historicoDoContato` responde a segunda.
            // Quem pergunta pelo `external_id` é o dedup da reentrega (#5219),
            // e aqui a resposta honesta é "esta mensagem ainda não existe".
            if (filtros.some(([coluna]) => coluna === "external_id")) {
              return { data: null, count: null, error: null };
            }
            sequencia.push("select:messages");
            return {
              data: historicoDoContato.id ? { id: historicoDoContato.id } : null,
              count: historicoDoContato.count,
              error: historicoErro,
            };
          },
        };
        // Só a leitura de `crm_leads` é aguardada direto (sem `maybeSingle`). As
        // outras tabelas seguem não-"thenable", como antes deste passo existir.
        if (tabela === "crm_leads") {
          return Object.assign(consulta, {
            then(resolve: (v: unknown) => void) {
              sequencia.push("select:crm_leads");
              return Promise.resolve({ data: leadsAbertos, error: leadsErro }).then(resolve);
            },
          });
        }
        // A leitura de `demandas` (#3288) filtra por `fechada_em is null` e é
        // aguardada direto — então devolve o `then`, e registra o `.is()` para
        // provar que só as ABERTAS são encerradas.
        if (tabela === "demandas") {
          return Object.assign(consulta, {
            is(coluna: string, valor: unknown) {
              filtrosDeDemandas.push([coluna, valor]);
              return consulta;
            },
            then(resolve: (v: unknown) => void) {
              sequencia.push("select:demandas");
              return Promise.resolve({ data: demandasAbertas, error: demandasErro }).then(resolve);
            },
          });
        }
        return consulta;
      },
    };
  },
  async rpc(nome: string, args: Record<string, unknown>) {
    rpcChamadas.push({ nome, args });
    ultimaRpc = args;
    sequencia.push(`rpc:${args.p_event_type ?? nome}`);
    if (nome === "fn_upsert_wa_contact") return { data: "contato-1", error: null };
    if (nome === "fn_upsert_wa_conversation") {
      return { data: caminhoWaha === "sem conversa" ? null : "conversa-1", error: null };
    }
    if (simularArquivoWaha && args.p_event_type === "ai_agent.dispatch_requested") {
      if (falharDespachoWaha) return { error: { code: "57014", message: "timeout" } };
      despachoWahaGravado = true;
    }
    return { error: rpcErro };
  },
} as never;

const ENTRADA: EntradaDeMensagem = {
  organizationId: "org-1",
  contactId: "contato-1",
  conversationId: "conversa-1",
  messageId: "msg-1",
  channelSessionId: "sessao-1",
  texto: "oi, tudo bem?",
  nomeDoContato: "Cliente",
  requestId: "req-1",
  origem: "canal_de_teste",
};

async function rodar(over: Partial<EntradaDeMensagem> = {}) {
  const { aplicarEfeitosPosEntrada } = await import("@/lib/channels/pos-entrada");
  await aplicarEfeitosPosEntrada(admin, { ...ENTRADA, ...over });
}

beforeEach(() => {
  sequencia = [];
  updateErro = null;
  rpcErro = null;
  falharDespachoWaha = false;
  despachoWahaGravado = false;
  mensagemWahaGravada = null;
  simularArquivoWaha = false;
  historicoDoContato = { id: "msg-1", count: 1 };
  historicoErro = null;
  ultimoUpdate = null;
  ultimaRpc = null;
  rpcChamadas = [];
  filtrosDeMessages = [];
  refCasado = { utm: { utm_campaign: "black-friday", utm_ad: "video-depoimento-v3" } };
  refGoogleCasado = null;
  caminhoWaha = "comercial";
  filtrosDoRefGoogle = {};
  filtrosDoRef = {};
  leadsAbertos = [];
  leadsErro = null;
  filtrosDeLeads = [];
  demandasAbertas = [];
  demandasErro = null;
  filtrosDeDemandas = [];
  encerraDemanda.mockReset();
  encerraDemanda.mockResolvedValue({ lead: {}, jaEstava: false } as never);
  audit.mockClear();
  casarOrigemPorHorario.mockClear();
  garantirLeadDaConversa.mockClear();
  garantirLeadDaConversa.mockResolvedValue({ criado: true, leadId: "lead-1" } as never);
  vi.mocked(acelerarFollowupDoInbound).mockReset();
  vi.mocked(drenarEventosDoInbound).mockReset();
});

describe("a ordem dos três efeitos", () => {
  it("opt-out acontece ANTES do nascimento do lead", async () => {
    // Esta é a razão de o arquivo existir. `garantirLeadDaConversa` RELÊ o
    // contato e recusa criar card para bloqueado — mas só se o bloqueio já
    // estiver gravado. Ao contrário, quem acabou de pedir para sair vira
    // oportunidade nova no funil, e ninguém olha um card para descobrir isso.
    let leadViuASequencia: string[] = [];
    garantirLeadDaConversa.mockImplementation(async () => {
      leadViuASequencia = [...sequencia];
      return { criado: true, leadId: "lead-1" } as never;
    });

    await rodar({ texto: "PARAR" });

    expect(leadViuASequencia, "o lead nasceu antes de o opt-out ser gravado").toContain(
      "update:contacts",
    );
  });

  it("o lead nasce ANTES de o agente ser acordado", async () => {
    // O turno do agente resolve o lead ativo do contato. Despachar primeiro faz
    // o primeiro turno rodar sem lead — exatamente o buraco que esta peça fecha.
    let leadJaTinhaNascido = false;
    garantirLeadDaConversa.mockImplementation(async () => {
      leadJaTinhaNascido = !sequencia.includes("rpc:ai_agent.dispatch_requested");
      return { criado: true, leadId: "lead-1" } as never;
    });

    await rodar();

    expect(leadJaTinhaNascido, "o despacho saiu antes do lead").toBe(true);
    expect(sequencia).toContain("rpc:ai_agent.dispatch_requested");
  });
});

describe("opt-out", () => {
  it("bloqueia o contato quando a mensagem pede para sair", async () => {
    await rodar({ texto: "quero PARAR de receber" });
    expect(ultimoUpdate).toMatchObject({ is_blocked: true, blocked_reason: "stop_keyword" });
  });

  it("a palavra que a abordagem fria PROMETE é a que bloqueia aqui — a volta do laço", async () => {
    // A ida (a mensagem oferece a saída) mora em
    // `prospeccao-oferece-saida-e-a-saida-funciona`. Este é o outro lado, e os
    // dois puxam da MESMA fonte: se alguém trocar a palavra do rodapé por uma
    // que a ingestão não reconhece, um dos dois arquivos fica vermelho.
    //
    // Sem esta ligação, cada metade passava sozinha e a pessoa pedia para sair
    // sem sair — que é pior que nunca ter prometido, porque ela responde, nada
    // acontece, e conclui que foi ignorada.
    for (const locale of ["pt-BR", "es-AR", "en-US"]) {
      ultimoUpdate = null;
      await rodar({ texto: palavraDeSaida(locale) });
      expect(
        ultimoUpdate,
        `o rodapé de ${locale} promete "${palavraDeSaida(locale)}" e a ingestão não bloqueou`,
      ).toMatchObject({ is_blocked: true, blocked_reason: "stop_keyword" });
    }
  });

  it("NÃO bloqueia quem só escreveu uma palavra parecida", async () => {
    // Sem as bordas `\b`, "PARARÁ" e "SAIRÁ" bloqueariam o contato — e o cliente
    // deixaria de receber sem ter pedido nada. É o falso positivo que custa mais
    // caro dos dois, porque some em silêncio.
    await rodar({ texto: "amanhã ele sairá do escritório e pararão as obras" });
    expect(sequencia, "bloqueou por uma palavra que só CONTÉM o termo").not.toContain(
      "update:contacts",
    );
  });

  it.each([
    "tem como parar a dor?",
    "posso sair antes das 15h?",
    "preciso sair mais cedo da consulta",
    "quero parar o tratamento por enquanto",
    "dá pra parar o sangramento em casa?",
    // #4579 — no atendimento, "cancelar" sozinho é a resposta a um menu
    // ("confirmar, remarcar ou cancelar?") e "cancelar a inscrição" é a
    // matrícula do curso. Nenhuma das duas pode gravar `is_blocked` na
    // ingestão nem marcar negócio como perdido.
    "cancelar",
    "Cancelar.",
    "quero cancelar a inscrição",
    "posso cancelar a inscrição e voltar depois?",
  ])("NÃO bloqueia quem usa a palavra falando de outra coisa: %s", async (texto) => {
    // A palavra ISOLADA não é o sinal — a INTENÇÃO de parar de receber mensagem é.
    // Medido numa clínica: "tem como parar a dor?" bloqueava o paciente na ingestão,
    // antes do modelo, e todo envio seguinte era vetado. Ele sumia sem ninguém ver.
    await rodar({ texto });
    expect(sequencia, `bloqueou "${texto}", que não é pedido de descadastro`).not.toContain(
      "update:contacts",
    );
    expect(sequencia, `encerrou demandas de "${texto}", que não é pedido de descadastro`).not.toContain(
      "encerra:lead-a",
    );
  });

  it.each([
    "pode parar de mandar mensagem",
    "para de me mandar isso",
    "não quero mais receber nada de vocês",
    "me tira dessa lista",
    "quero cancelar a inscrição das mensagens",
  ])("bloqueia o pedido de descadastro escrito por extenso: %s", async (texto) => {
    // O outro lado do mesmo defeito: a regex antiga só via a palavra solta, então
    // "não quero mais receber" — opt-out inequívoco — passava batido.
    await rodar({ texto });
    expect(ultimoUpdate, `não bloqueou "${texto}"`).toMatchObject({
      is_blocked: true,
      blocked_reason: "stop_keyword",
    });
  });

  it.each([
    "Ele não para de me ligar",
    "essa loja nao para de me mandar mensagem",
    "essa empresa nao para de me mandar mensagem, que saco",
    "sua empresa nao para de me mandar mensagem",
    "seu robo nao para de mandar msg",
    "esse bot nao para de me mandar mensagem",
    "essa ia nao para de me mandar mensagem",
    "a lia nao para de me mandar mensagem",
    "a atendente nao para de me ligar",
    "o vendedor nao para de me ligar",
    "esse numero nao para de me mandar mensagem",
    "esse zap nao para de mandar msg",
    "ela nao para de me mandar msg",
    "Não para de me mandar mensagem por favor",
    "Meu marido pediu pra parar de mandar mensagem",
    "ele não para de mandar mensagem",
    "minha sogra não para de mandar mensagem",
    "o cliente não para de mandar mensagem pra gente",
    "esse cliente não para de ligar aqui",
    "esse cliente não para de mandar mensagem no meu zap",
    "o paciente não para de mandar mensagem pra nós",
    "esse cliente não para de mandar mensagem, resolve comigo",
    "esse lead não para de ligar, fala conosco",
    // doc 552: não afrouxa a saída em nenhum caminho que hoje bloqueia
    "Esse cliente não para de mandar mensagem",
  ])("#6807: negação e relato antes de “parar de” bloqueiam NA INGESTÃO, sem agente: %s", async (texto) => {
    // A faixa ambígua (parar de responder e chamar uma pessoa) só existe no turno
    // do agente. Sem agente, pausado, em modo externo ou em resposta de campanha,
    // o único efeito de opt-out é este bloqueio — se ele não sai aqui, quem pediu
    // para sair continua recebendo.
    await rodar({ texto });
    expect(ultimoUpdate, `não bloqueou "${texto}"`).toMatchObject({
      is_blocked: true,
      blocked_reason: "stop_keyword",
    });
  });

  it("mensagem sem texto não bloqueia ninguém", async () => {
    await rodar({ texto: null });
    expect(sequencia).not.toContain("update:contacts");
  });

  it("registra a auditoria do bloqueio", async () => {
    // É a linha que prova, depois, que o pedido chegou e foi respeitado.
    await rodar({ texto: "STOP" });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "contact.blocked", organizationId: "org-1" }),
    );
  });

  it("falha ao gravar o bloqueio NÃO impede o resto da ingestão", async () => {
    // A mensagem já está gravada. Derrubar aqui devolveria 500 ao provider, que
    // reenviaria tudo — trocaria um efeito faltando por uma tempestade.
    updateErro = { message: "banco indisponível" };
    await rodar({ texto: "PARAR" });
    expect(garantirLeadDaConversa).toHaveBeenCalled();
    expect(sequencia).toContain("rpc:ai_agent.dispatch_requested");
  });
});

describe("opt-out fecha o negócio aberto como perdido", () => {
  it("quem pede para sair tem cada negócio aberto encerrado como perda pedida pelo cliente", async () => {
    leadsAbertos = [{ id: "lead-a" }, { id: "lead-b" }];

    await rodar({ texto: "PARAR" });

    expect(encerraDemanda).toHaveBeenCalledTimes(2);
    for (const [i, leadId] of ["lead-a", "lead-b"].entries()) {
      const [cliente, ctx, entrada] = encerraDemanda.mock.calls[i] as unknown as [
        unknown,
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(cliente).toBe(admin);
      expect(ctx).toMatchObject({
        organization_id: "org-1",
        // Não foi uma pessoa: a mensagem chegou pelo canal e o produto agiu.
        actor: { type: "webhook_source", id: "canal-inbound" },
      });
      expect(entrada).toMatchObject({
        leadId,
        desfecho: "lost",
        // Decisão do dono (doc 85, opção B): motivo próprio. "Cliente solicitou
        // cancelamento" diria algo que o cliente não pediu — pedir silêncio não é
        // cancelar.
        motivo: "opted_out_of_messages",
      });
      expect(entrada.motivo).not.toBe("requested_by_customer");
    }
  });

  it("lê só os negócios ABERTOS do contato, na organização certa", async () => {
    await rodar({ texto: "PARAR" });

    expect(filtrosDeLeads).toEqual(
      expect.arrayContaining([
        ["organization_id", "org-1"],
        ["contact_id", "contato-1"],
        ["status", "open"],
      ]),
    );
  });

  it("fecha DEPOIS de gravar o bloqueio e ANTES de o lead nascer", async () => {
    leadsAbertos = [{ id: "lead-a" }];
    encerraDemanda.mockImplementation(async () => {
      sequencia.push("encerra:lead-a");
      return { lead: {}, jaEstava: false } as never;
    });
    garantirLeadDaConversa.mockImplementation(async () => {
      sequencia.push("lead-nasce");
      return { criado: false, motivo: "contato_bloqueado" } as never;
    });

    await rodar({ texto: "PARAR" });

    const bloqueio = sequencia.indexOf("update:contacts");
    const encerra = sequencia.indexOf("encerra:lead-a");
    const nasce = sequencia.indexOf("lead-nasce");
    expect(bloqueio, "o bloqueio não foi gravado").toBeGreaterThanOrEqual(0);
    expect(encerra, "o negócio não foi encerrado").toBeGreaterThan(bloqueio);
    expect(nasce, "o lead nasceu antes do fechamento").toBeGreaterThan(encerra);
  });

  it("mensagem que não pede para sair não fecha nada", async () => {
    leadsAbertos = [{ id: "lead-a" }];

    await rodar({ texto: "oi, tudo bem?" });

    expect(encerraDemanda).not.toHaveBeenCalled();
    expect(sequencia).not.toContain("select:crm_leads");
  });

  it("falha ao gravar o bloqueio NÃO fecha o negócio de quem o sistema não protegeu", async () => {
    updateErro = { message: "boom" };
    leadsAbertos = [{ id: "lead-a" }];

    await rodar({ texto: "PARAR" });

    expect(encerraDemanda).not.toHaveBeenCalled();
  });

  it("um negócio que não fecha não impede o seguinte nem o resto da ingestão", async () => {
    leadsAbertos = [{ id: "lead-a" }, { id: "lead-b" }];
    encerraDemanda.mockRejectedValueOnce(new Error("pipeline_no_lost_stage"));

    await rodar({ texto: "PARAR" });

    expect(encerraDemanda).toHaveBeenCalledTimes(2);
    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(sequencia).toContain("rpc:ai_agent.dispatch_requested");
  });

  it("falha na leitura dos negócios não impede o resto da ingestão", async () => {
    leadsErro = { message: "leitura falhou" };

    await rodar({ texto: "PARAR" });

    expect(encerraDemanda).not.toHaveBeenCalled();
    expect(sequencia).toContain("rpc:ai_agent.dispatch_requested");
  });
});

describe("opt-out encerra as demandas abertas do contato (#3288)", () => {
  const encerramentos = () => rpcChamadas.filter((c) => c.nome === "fn_demanda_encerrar");

  it("cada demanda aberta é encerrada como encerrada_pelo_cliente, com a revisão lida", async () => {
    // A demanda do contato abria e ficava: fechar a conversa/caso só preenche o
    // próximo passo. Com o opt-out encerrando, ela sai do Radar no mesmo ato.
    demandasAbertas = [
      { id: "dem-1", revision: 3 },
      { id: "dem-2", revision: 7 },
    ];

    await rodar({ texto: "PARAR" });

    const chamadas = encerramentos();
    expect(chamadas).toHaveLength(2);
    expect(chamadas[0]?.args).toMatchObject({
      p_org: "org-1",
      p_demanda: "dem-1",
      p_expected: 3,
      p_desfecho: "encerrada_pelo_cliente",
    });
    expect(chamadas[1]?.args).toMatchObject({ p_demanda: "dem-2", p_expected: 7 });
    // A origem do encerramento fica registrada — o MESMO ator do fechamento do
    // card (o sistema que agiu pela mensagem), não uma pessoa.
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "demanda.encerrada",
        organizationId: "org-1",
        resourceType: "demanda",
        resourceId: "dem-1",
        metadata: expect.objectContaining({
          actor_id: "canal-inbound",
          desfecho: "encerrada_pelo_cliente",
        }),
      }),
    );
  });

  it("lê só as ABERTAS do contato, na organização certa", async () => {
    // O filtro `fechada_em is null` é o que garante que demanda JÁ encerrada não
    // é tocada: sem ele, o rpc devolveria conflito e reencerraria pela porta dos
    // fundos algo que já tinha desfecho. Nenhum rpc a mais.
    await rodar({ texto: "PARAR" });

    expect(filtrosDeDemandas).toEqual(
      expect.arrayContaining([
        ["organization_id", "org-1"],
        ["contact_id", "contato-1"],
        ["fechada_em", null],
      ]),
    );
    expect(encerramentos()).toHaveLength(0);
  });

  it("contato sem demanda aberta percorre o caminho sem erro e sem rpc", async () => {
    await expect(rodar({ texto: "PARAR" })).resolves.toBeUndefined();
    expect(encerramentos()).toHaveLength(0);
    // O resto da ingestão segue: o agente ainda é despachado.
    expect(sequencia).toContain("rpc:ai_agent.dispatch_requested");
  });

  it("mensagem que não pede para sair não lê nem encerra demanda", async () => {
    demandasAbertas = [{ id: "dem-1", revision: 1 }];

    await rodar({ texto: "oi, tudo bem?" });

    expect(sequencia).not.toContain("select:demandas");
    expect(encerramentos()).toHaveLength(0);
  });

  it("falha ao encerrar uma demanda não derruba a ingestão", async () => {
    demandasAbertas = [{ id: "dem-1", revision: 1 }];
    rpcErro = { message: "demanda_stale" };

    await expect(rodar({ texto: "PARAR" })).resolves.toBeUndefined();

    // Tentou encerrar; o erro do banco ficou no log e a ingestão seguiu.
    expect(encerramentos()).toHaveLength(1);
    expect(sequencia).toContain("rpc:ai_agent.dispatch_requested");
    expect(audit).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "demanda.encerrada" }),
    );
  });
});

describe("despacho do agente", () => {
  it("emite com o payload que o consumidor lê, campo a campo", async () => {
    // O consumidor é UM só. Um payload por canal faria o worker adivinhar de
    // quem veio.
    await rodar();
    expect(ultimaRpc).toMatchObject({
      p_event_type: "ai_agent.dispatch_requested",
      p_entity_kind: "message",
      p_entity_id: "msg-1",
      p_organization_id: "org-1",
      p_payload: {
        organization_id: "org-1",
        conversation_id: "conversa-1",
        contact_id: "contato-1",
        channel_session_id: "sessao-1",
        inbound_message_id: "msg-1",
      },
    });
  });

  it("sem id de mensagem NÃO despacha", async () => {
    // Reentrega não gera linha nova. Despachar sem id faria o worker buscar uma
    // mensagem que não existe e marcar falha numa ingestão perfeita.
    await rodar({ messageId: null });
    expect(sequencia).not.toContain("rpc:ai_agent.dispatch_requested");
  });

  it("falha do emit não derruba a ingestão sem arquivo durável", async () => {
    rpcErro = { message: "rpc fora do ar" };
    await expect(rodar()).resolves.toBeUndefined();
  });

  it("ingestor com arquivo durável não esconde a falha do despacho", async () => {
    rpcErro = { message: "rpc fora do ar" };
    const aoFalharDespacho = vi.fn((erro: { message?: string | null }) => {
      throw new Error("despacho recuperável: " + erro.message);
    });
    await expect(rodar({ aoFalharDespacho })).rejects.toThrow("despacho recuperável");
    expect(aoFalharDespacho).toHaveBeenCalledOnce();
  });
});

describe("nascimento do lead", () => {
  it("sem ID retornado do INSERT ainda tenta abrir demanda sem fabricar prova CTWA", async () => {
    await rodar({ messageId: null });

    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(garantirLeadDaConversa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        organizationId: "org-1",
        contactId: "contato-1",
        conversationId: "conversa-1",
        messageId: null,
      }),
    );
    expect(sequencia).not.toContain("rpc:ai_agent.dispatch_requested");
  });

  it("uma nova tentativa apos falha do nascimento preserva a mesma identidade", async () => {
    garantirLeadDaConversa
      .mockRejectedValueOnce(new Error("falha transitoria") as never)
      .mockResolvedValueOnce({ criado: false, motivo: "ja_existe" } as never);

    await expect(rodar({ messageId: null })).resolves.toBeUndefined();
    await expect(rodar({ messageId: null })).resolves.toBeUndefined();

    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(2);
    for (const numero of [1, 2]) {
      expect(garantirLeadDaConversa).toHaveBeenNthCalledWith(
        numero,
        expect.anything(),
        expect.objectContaining({
          organizationId: "org-1",
          contactId: "contato-1",
          conversationId: "conversa-1",
          messageId: null,
        }),
      );
    }
    expect(sequencia).not.toContain("rpc:ai_agent.dispatch_requested");
  });

  it("leva o nome do contato para batizar o card", async () => {
    await rodar({ nomeDoContato: "Marcela" });
    expect(garantirLeadDaConversa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ nomeDoContato: "Marcela", conversationId: "conversa-1" }),
    );
  });

  it("o negócio da conversa do Instagram nasce com origem Instagram, não WhatsApp", async () => {
    // Sem isto, `garantirLeadDaConversa` cai no padrão: `source = 'whatsapp'`
    // e "primeira mensagem recebida no WhatsApp" para quem escreveu no direct.
    await rodar({ canal: "instagram" });
    expect(garantirLeadDaConversa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        origem: expect.objectContaining({
          source: "instagram",
          motivo: "primeira mensagem recebida no Instagram",
        }),
      }),
    );
  });

  it("sem canal informado, a origem continua WhatsApp — o QR e o oficial não mudam", async () => {
    await rodar();
    expect(garantirLeadDaConversa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ origem: expect.objectContaining({ source: "whatsapp" }) }),
    );
  });

  it("exceção no nascimento não impede o despacho", async () => {
    garantirLeadDaConversa.mockRejectedValue(new Error("funil não configurado") as never);
    await rodar();
    expect(sequencia).toContain("rpc:ai_agent.dispatch_requested");
  });
});

/**
 * A fiação. Os casos acima provam que o passo compartido FAZ a coisa certa;
 * estes provam que os dois canais o CHAMAM — que é o defeito original.
 */
describe("os dois canais usam o mesmo passo", () => {
  const ZERNIO = readFileSync("lib/channels/zernio/ingest.ts", "utf8");
  const WAHA = readFileSync("lib/waha/ingest.ts", "utf8");
  const META = readFileSync("lib/channels/meta/ingest.ts", "utf8");

  it("o canal intermediado chama nos DOIS caminhos de inserção", () => {
    // A ingestão resolve a conversa por dois caminhos — thread conhecida e
    // âncora — e o primeiro é o mais comum. Chamar só no segundo deixaria a
    // maioria das mensagens sem nenhum dos três efeitos.
    // A terceira chamada é a retomada do reprocessamento, provada em
    // `channel-ingest-zernio.test.ts`.
    const chamadas = [...ZERNIO.matchAll(/await efeitosDaEntrada\(/g)];
    expect(chamadas.length, "faltou o passo em um dos caminhos").toBe(3);
  });

  it("o canal intermediado só aplica os efeitos na ENTRADA", () => {
    // O eco de um envio nosso não pede para sair nem abre demanda.
    expect(ZERNIO).toMatch(/if \(msg\.direction !== "inbound"\) return;/);
  });

  it("o canal por QR delega no compartilhado em vez de reimplementar", () => {
    expect(WAHA).toMatch(/await aplicarEfeitosPosEntrada\(admin, \{/);
  });

  it("o canal oficial também acorda o follow-up no mesmo passo", () => {
    expect(META).toMatch(/await aplicarEfeitosPosEntrada\(admin, \{/);
  });

  it("e não guarda mais uma cópia privada da regra de opt-out", () => {
    // Duas cópias divergem na primeira vez que alguém acrescentar um termo — e
    // a que diverge é sempre a que ninguém lembra que existe.
    expect(WAHA, "o canal por QR voltou a ter regex própria de STOP").not.toMatch(
      /STOP\|PARAR\|SAIR\|UNSUBSCRIBE/,
    );
  });

  it("acorda o follow-up do contato com a mensagem que chegou", async () => {
    await rodar();
    expect(acelerarFollowupDoInbound).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        organizationId: "org-1",
        contactId: "contato-1",
        messageId: "msg-1",
        texto: "oi, tudo bem?",
      }),
    );
  });

  it("avança o follow-up ANTES de acordar o agente", async () => {
    vi.mocked(acelerarFollowupDoInbound).mockImplementation(async () => {
      sequencia.push("acelerar-followup");
    });
    await rodar();
    const followup = sequencia.indexOf("acelerar-followup");
    const agente = sequencia.indexOf("rpc:ai_agent.dispatch_requested");
    expect(followup).toBeGreaterThanOrEqual(0);
    expect(agente).toBeGreaterThan(followup);
  });

  it("pede o turno do agente ANTES de drenar o event_log", async () => {
    // O dreno roda handlers de outros eventos (e, sem worker, de outras
    // organizações). Nenhum deles decide se o agente fala; cada um que vinha
    // antes atrasava o pedido do turno.
    vi.mocked(acelerarFollowupDoInbound).mockImplementation(async () => {
      sequencia.push("acelerar-followup");
    });
    vi.mocked(drenarEventosDoInbound).mockImplementation(async () => {
      sequencia.push("drenar-event-log");
    });
    await rodar();
    expect(sequencia.filter((p) => /acelerar|drenar|dispatch_requested/.test(p))).toEqual([
      "acelerar-followup",
      "rpc:ai_agent.dispatch_requested",
      "drenar-event-log",
    ]);
    expect(drenarEventosDoInbound).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ organizationId: "org-1", contactId: "contato-1" }),
    );
  });

  it("o vocabulário do opt-out vive num lugar só", () => {
    // O lugar mudou — de uma regex exportada daqui para o módulo de decisão
    // `lib/opt-out/deteccao.ts` — porque o runtime tinha a própria regra e a
    // divergência entre as duas era o defeito: a daqui, que grava o bloqueio,
    // era a mais grosseira das duas.
    const ingestao = readFileSync("lib/channels/pos-entrada.ts", "utf8");
    expect(ingestao).toMatch(/from "@\/lib\/opt-out\/deteccao"/);
    expect(ingestao, "a ingestão voltou a ter regra própria de opt-out").not.toMatch(
      /STOP\|PARAR\|SAIR\|UNSUBSCRIBE/,
    );
  });
});


/**
 * ─── A ORIGEM DA PÁGINA, NA CHEGADA PELO WHATSAPP (#924) ───────────────────
 *
 * Quem clica num anúncio e cai numa landing page chega ao WhatsApp com o texto
 * pré-preenchido do `wa.me`. Quem clica num anúncio que vai direto para o
 * WhatsApp chega com "Quero saber mais sobre X" -- e esse caso já tem atribuição
 * (a plataforma e o id do anúncio vêm no contexto do canal).
 *
 * A origem de SITE não tem esse transporte: o `wa.me` abre o app pelo sistema
 * operacional, sem cookie, sem referrer e sem sessão. A única coisa que
 * atravessa a fronteira é o TEXTO da primeira mensagem. Antes deste passo as
 * UTMs morriam na página, e a atribuição de quem veio do site ficava em branco.
 *
 * ─── Por que a POSIÇÃO do passo é vigiada aqui ──────────────────────────────
 *
 * O card COPIA a origem do contato no nascimento. Estampar depois do passo do
 * lead deixaria o card com a origem de sempre e o dado só no contato — que é
 * justamente onde ninguém olha. Opt-out continua em PRIMEIRO (LGPD: quem pediu
 * para sair tem de estar bloqueado antes de virar oportunidade).
 *
 * ─── O que este passo NÃO faz ────────────────────────────────────────────────
 *
 * Não sobrescreve primeiro toque (a guarda é da
 * `fn_estampar_atribuicao_de_anuncio`, no banco, e não é re-medida aqui), não
 * autoriza IA e não abre demanda. Falha para dentro, como os outros.
 */
describe("a origem da página que veio no texto", () => {
  /**
   * O contrato `[dk1:<base64url(JSON)>]` escrito AQUI de forma independente, com
   * o Buffer do Node. Se o codificador do lib divergir deste formato, este
   * arquivo continua medindo o que importa: o que a ingestão aceita.
   */
  const marcador = (utm: Record<string, string>) =>
    `[dk1:${Buffer.from(JSON.stringify(utm), "utf8").toString("base64url")}]`;

  const CODIGO = marcador({
    utm_source: "instagram",
    utm_medium: "social",
    utm_campaign: "pesquisa-preco",
    gclid: "Cj0KCQjw",
  });

  const nomesDeRpc = () => rpcChamadas.map((c) => c.nome);
  const indiceDoRpc = (nome: string) => rpcChamadas.findIndex((c) => c.nome === nome);

  it("estampa a origem no contato ANTES do card nascer", async () => {
    garantirLeadDaConversa.mockImplementationOnce(async () => {
      sequencia.push("lead:nascimento");
      return { criado: true, leadId: "lead-1" } as never;
    });

    await rodar({ texto: `oi! vi voces no site ${CODIGO}` });

    const i = indiceDoRpc("fn_estampar_atribuicao_de_anuncio");
    expect(i, "a origem da página não foi estampada no contato").toBeGreaterThanOrEqual(0);
    expect(
      sequencia.indexOf("lead:nascimento"),
      "o card nasceu antes da origem ser gravada",
    ).toBeGreaterThan(sequencia.indexOf("rpc:fn_estampar_atribuicao_de_anuncio"));
    expect(rpcChamadas[i]?.args).toMatchObject({
      p_contact: "contato-1",
      p_platform: "site",
      p_metadata: { ad_platform: "site", utm_source: "instagram", gclid: "Cj0KCQjw" },
    });
  });

  it("sem código no texto, nada é estampado", async () => {
    await rodar({ texto: "oi, tudo bem?" });
    expect(nomesDeRpc()).not.toContain("fn_estampar_atribuicao_de_anuncio");
  });

  it("marcador ilegível não estampa e não impede o card", async () => {
    await rodar({ texto: "oi [dk1:%%%%nao-e-carga%%%%]" });
    expect(nomesDeRpc()).not.toContain("fn_estampar_atribuicao_de_anuncio");
    expect(garantirLeadDaConversa).toHaveBeenCalled();
  });

  it("se o banco recusar a estampagem, os outros efeitos seguem", async () => {
    rpcErro = { message: "permission denied" };
    await rodar({ texto: `oi ${CODIGO}` });
    expect(nomesDeRpc()).toContain("fn_estampar_atribuicao_de_anuncio");
    expect(garantirLeadDaConversa).toHaveBeenCalled();
    expect(vi.mocked(acelerarFollowupDoInbound)).toHaveBeenCalled();
  });

  it("na SEGUNDA mensagem do contato o código NÃO estampa", async () => {
    // O link encaminhado adiante não é atribuição de quem o recebeu. O contato
    // já tinha uma mensagem de entrada antes desta — então esta não é a
    // primeira, e a origem não entra.
    historicoDoContato = { id: "msg-0", count: 2 };
    await rodar({ texto: `oi! vi voces no site ${CODIGO}`, messageId: "msg-1" });
    expect(nomesDeRpc()).not.toContain("fn_estampar_atribuicao_de_anuncio");
    expect(garantirLeadDaConversa).toHaveBeenCalled();
  });

  it("o histórico lido é o DESTE contato, nesta organização — cada uuid na sua coluna", async () => {
    // `ehAPrimeiraMensagemDoContato(admin, organizationId, contactId, …)`: dois
    // uuid seguidos, do mesmo tipo. Trocados no call site, a consulta procura
    // o contato na coluna da organização, não acha nada, e a origem nunca
    // estampa — sem erro, só silêncio (continuação da correção do #1213).
    await rodar({ texto: `oi ${CODIGO}` });
    expect(filtrosDeMessages).toContainEqual(["organization_id", ENTRADA.organizationId]);
    expect(filtrosDeMessages).toContainEqual(["contact_id", ENTRADA.contactId]);
  });

  it("olha o histórico ANTES de escrever no contato", async () => {
    // A ordem é a garantia: se a leitura do histórico viesse depois, uma falha
    // nela deixaria a origem gravada e sem primeiro toque confirmado.
    await rodar({ texto: `oi ${CODIGO}` });
    const leitura = sequencia.indexOf("select:messages");
    expect(leitura).toBeGreaterThanOrEqual(0);
    expect(leitura).toBeLessThan(sequencia.indexOf("rpc:fn_estampar_atribuicao_de_anuncio"));
  });

  it("reentrega estampa só quando o contato tem UMA mensagem de entrada", async () => {
    // Sem id de mensagem nova (reentrega) não dá para perguntar "é esta linha?".
    // Com mais de uma mensagem no histórico, não se grava; com exatamente uma,
    // não há dúvida de qual linha é.
    historicoDoContato = { id: "msg-1", count: 3 };
    await rodar({ texto: `oi ${CODIGO}`, messageId: null });
    expect(nomesDeRpc()).not.toContain("fn_estampar_atribuicao_de_anuncio");

    historicoDoContato = { id: "msg-1", count: 1 };
    await rodar({ texto: `oi ${CODIGO}`, messageId: null });
    expect(nomesDeRpc()).toContain("fn_estampar_atribuicao_de_anuncio");
  });

  it("falha ao ler o histórico NÃO grava origem e não derruba a ingestão", async () => {
    historicoErro = { message: "banco fora do ar" };
    await expect(rodar({ texto: `oi ${CODIGO}` })).resolves.toBeUndefined();
    expect(nomesDeRpc()).not.toContain("fn_estampar_atribuicao_de_anuncio");
    expect(garantirLeadDaConversa).toHaveBeenCalled();
    expect(vi.mocked(acelerarFollowupDoInbound)).toHaveBeenCalled();
  });
});

/**
 * O MESMO bloco de origem, pelo outro transporte: `[ref:XXXXXX]`, com as UTMs
 * guardadas no servidor quando a rota de captura recebeu o clique
 * (`app/api/v1/anuncios/meta/[org]/route.ts`).
 *
 * O que estes casos vigiam não é o casamento em si — é que o ref passa pelas
 * MESMAS guardas do `[dk1:]`, e que o clique só é CONSUMIDO quando vai virar
 * atribuição de verdade. Consumir fora da primeira mensagem queimaria o ref
 * sem estampar ninguém, e o dono do clique nunca saberia por quê.
 */
describe("o ref curto da página que veio no texto", () => {
  const REF = "[ref:K7M2P9]";
  /** O mesmo `[dk1:]` do bloco acima, escrito aqui de forma independente. */
  const DK1 = `[dk1:${Buffer.from(JSON.stringify({ utm_campaign: "dia-das-maes" }), "utf8").toString("base64url")}]`;
  const nomesDeRpc = () => rpcChamadas.map((c) => c.nome);

  it("casa o ref e estampa as UTMs guardadas no servidor", async () => {
    await rodar({ texto: `Olá! Vim pelo site. ${REF}` });

    const estampa = rpcChamadas.find((c) => c.nome === "fn_estampar_atribuicao_de_anuncio");
    expect(estampa, "a origem do ref não foi estampada").toBeDefined();
    expect(estampa?.args.p_platform).toBe("site");
    const metadata = estampa?.args.p_metadata as Record<string, unknown>;
    expect(metadata.utm_campaign).toBe("black-friday");
    expect(metadata.utm_ad).toBe("video-depoimento-v3");
  });

  it("o consumo filtra por organização e por ref ainda não usado", async () => {
    await rodar({ texto: `oi ${REF}` });

    expect(filtrosDoRef.organization_id).toBe("org-1");
    expect(filtrosDoRef.token).toBe("K7M2P9");
    expect(filtrosDoRef.matched_at).toBeNull();
  });

  it("fora da primeira mensagem o ref NÃO é consumido", async () => {
    historicoDoContato = { id: "outra-msg", count: 4 };

    await rodar({ texto: `oi ${REF}` });

    expect(sequencia).not.toContain("update:meta_ads_click_refs");
    expect(nomesDeRpc()).not.toContain("fn_estampar_atribuicao_de_anuncio");
  });

  it("ref que não casa não estampa nada e a ingestão segue", async () => {
    refCasado = null;

    await expect(rodar({ texto: `oi ${REF}` })).resolves.toBeUndefined();

    expect(nomesDeRpc()).not.toContain("fn_estampar_atribuicao_de_anuncio");
    expect(garantirLeadDaConversa).toHaveBeenCalled();
  });

  it("com `[dk1:]` no texto, o ref nem vai ao banco", async () => {
    // O `[dk1:]` se resolve sem consulta nenhuma. Ir ao banco assim mesmo
    // consumiria um clique que ninguém pediu.
    await rodar({ texto: `oi ${DK1} ${REF}` });

    expect(sequencia).not.toContain("update:meta_ads_click_refs");
    expect(nomesDeRpc()).toContain("fn_estampar_atribuicao_de_anuncio");
  });

  it("clique com `fbclid`: o `fbc` é gravado com a hora do CLIQUE, não a desta mensagem (#5190)", async () => {
    // A mensagem chega minutos depois do clique. A Meta pede no `fbc` o
    // instante em que o `fbclid` foi visto pela primeira vez — o `created_at`
    // da linha do clique, que o consumo do ref devolve junto das UTMs.
    const fbclid = "IwZXh0bgNhZW0BMABwZG9mA2FkaWQ_aem_sCQGDxQ4J562Tyyhpw7vtg";
    const cliqueEm = "2026-11-20T12:00:00.000Z";
    refCasado = { utm: { utm_source: "an", fbclid }, created_at: cliqueEm };

    await rodar({ texto: `Olá! Vim pelo site. ${REF}` });

    const estampa = rpcChamadas.find((c) => c.nome === "fn_estampar_atribuicao_de_anuncio");
    const metadata = estampa?.args.p_metadata as Record<string, unknown>;
    expect(metadata.fbclid).toBe(fbclid);
    expect(metadata.fbc).toBe(`fb.1.${Date.parse(cliqueEm)}.${fbclid}`);
    // A hora da mensagem continua sendo a da captura da origem, à parte.
    expect(Date.parse(String(metadata.origem_capturada_em))).toBeGreaterThan(Date.parse(cliqueEm));
  });

  it("clique com cookies `_fbc` e `_fbp` no `query_raw`: cookie vence o remontado e `fbp` é estampado (#5391)", async () => {
    const fbclid = "IwZXh0bgNhZW0BMABwZG9mA2FkaWQ_aem_sCQGDxQ4J562Tyyhpw7vtg";
    const cliqueEm = "2026-11-20T12:00:00.000Z";
    const cookieFbc = `fb.2.1700000000123.${fbclid}`;
    const cookieFbp = "fb.1.1700000000123.1098115397";
    refCasado = {
      utm: { utm_source: "ig", fbclid },
      created_at: cliqueEm,
      query_raw: { utm_source: "ig", fbclid, fbc: cookieFbc, fbp: cookieFbp, lixo: "ignorar" },
    };

    await rodar({ texto: `Olá! Vim pelo site. ${REF}` });

    const estampa = rpcChamadas.find((c) => c.nome === "fn_estampar_atribuicao_de_anuncio");
    const metadata = estampa?.args.p_metadata as Record<string, unknown>;
    expect(metadata.fbc).toBe(cookieFbc);
    expect(metadata.fbp).toBe(cookieFbp);
    expect(metadata).not.toHaveProperty("lixo");
  });

  it("clique só com `_fbp` no `query_raw` (sem `_fbc`): grava o `fbp` e mantém o `fbc` remontado do `fbclid` (C7)", async () => {
    const fbclid = "IwZXh0bgNhZW0BMABwZG9mA2FkaWQ_aem_sCQGDxQ4J562Tyyhpw7vtg";
    const cliqueEm = "2026-11-20T12:00:00.000Z";
    const cookieFbp = "fb.1.1700000000123.1098115397";
    refCasado = {
      utm: { utm_source: "ig", fbclid },
      created_at: cliqueEm,
      query_raw: { utm_source: "ig", fbclid, fbp: cookieFbp },
    };

    await rodar({ texto: `Olá! Vim pelo site. ${REF}` });

    const estampa = rpcChamadas.find((c) => c.nome === "fn_estampar_atribuicao_de_anuncio");
    const metadata = estampa?.args.p_metadata as Record<string, unknown>;
    expect(metadata.fbp).toBe(cookieFbp);
    expect(metadata.fbc).toBe(`fb.1.${Date.parse(cliqueEm)}.${fbclid}`);
  });
});

describe("referência Google recebida pelo webhook WAHA (#4631)", () => {
  const textoComRef = "Olá [ref:K7M2P9]";
  const clique = { gclid: "clique", query_raw: { utm_campaign: "Campanha atual" } };

  async function receber(texto = textoComRef) {
    const { dispatchWahaEvent } = await import("@/lib/waha/ingest");
    await dispatchWahaEvent(admin, { id: "sessao-1", organization_id: "org-1" } as never, {
      event: "message.any",
      session: "default",
      payload: { id: "id-sintetico", from: "5511999999999@c.us", fromMe: false, body: texto },
    }, "req-1");
  }

  it.each(["sem conversa", "pessoal", "módulo"] as const)(
    "%s: registra a origem do contato sem abrir negócio nem acionar o agente",
    async (caminho) => {
      caminhoWaha = caminho;
      refGoogleCasado = clique;
      if (caminho === "módulo") {
        vi.spyOn(desvios, "moduloQueAssumeAEntrada").mockResolvedValueOnce({ modulo: "ouvidoria", motivo: "tratado" });
      }
      await receber();
      expect(rpcChamadas.filter(({ nome }) => nome === "fn_estampar_atribuicao_de_anuncio")).toEqual([
        { nome: "fn_estampar_atribuicao_de_anuncio", args: expect.objectContaining({
          p_org: "org-1", p_contact: "contato-1", p_platform: "google_ads",
          p_metadata: expect.objectContaining({ utm_campaign: "Campanha atual" }),
        }) },
      ]);
      expect(garantirLeadDaConversa).not.toHaveBeenCalled();
      expect(sequencia).not.toContain("rpc:ai_agent.dispatch_requested");
    },
  );

  it("usa o clique uma única vez e leva a campanha da mensagem ao negócio", async () => {
    refGoogleCasado = clique;
    await receber();
    expect(sequencia.filter((passo) => passo === "update:google_ads_click_refs")).toHaveLength(1);
    expect(garantirLeadDaConversa).toHaveBeenCalledExactlyOnceWith(admin, expect.objectContaining({
      atribuicaoDaMensagem: expect.objectContaining({
        plataforma: "google_ads", metadadosDaCampanha: { utm_campaign: "Campanha atual" },
      }),
    }));
  });

  it("a entrega duplicada não consome um clique ainda livre", async () => {
    caminhoWaha = "reentrega";
    refGoogleCasado = clique;
    await receber();
    expect(sequencia).toContain("rpc:fn_upsert_wa_conversation");
    expect(sequencia).not.toContain("update:google_ads_click_refs");
    expect(garantirLeadDaConversa).not.toHaveBeenCalled();
    expect(refGoogleCasado).toEqual(clique);
  });

  it("quando o recibo é de site, consulta o Google uma vez e conserva a origem do site", async () => {
    await receber();
    expect(sequencia.filter((passo) => passo === "update:google_ads_click_refs")).toHaveLength(1);
    expect(sequencia).toContain("update:meta_ads_click_refs");
    expect(rpcChamadas).toContainEqual({
      nome: "fn_estampar_atribuicao_de_anuncio",
      args: expect.objectContaining({ p_platform: "site" }),
    });
  });

  it("sem referência, segue o atendimento sem consultar os recibos do Google", async () => {
    await receber("Bom dia");
    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(sequencia).not.toContain("update:google_ads_click_refs");
  });
});

describe("o clique Google é tratado pelo caminho comum dos canais", () => {
  it.each(["waha_webhook", "meta_cloud_webhook", "zernio_webhook"])(
    "%s leva a campanha ao nascimento, inclusive contato antigo ainda sem origem",
    async (origem) => {
      historicoDoContato = { id: "mensagem-antiga", count: 10 };
      refGoogleCasado = { gclid: "clique", query_raw: {
        utm_campaign: "Campanha atual", utm_adset: "Grupo", campaignid: "123", adgroupid: "456",
      } };
      garantirLeadDaConversa.mockImplementationOnce(async (...args: unknown[]) => {
        expect(sequencia).toContain("rpc:fn_estampar_atribuicao_de_anuncio");
        expect(args[1]).toMatchObject({ atribuicaoDaMensagem: {
          plataforma: "google_ads", metadadosDaCampanha: {
            utm_campaign: "Campanha atual", utm_adset: "Grupo", google_campaign_id: "123", google_adgroup_id: "456",
          },
        } });
        return { criado: true, leadId: "lead-1" } as never;
      });
      await rodar({ origem, texto: "Olá [ref:K7M2P9]" });
      expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
      expect(filtrosDoRefGoogle).toMatchObject({ organization_id: "org-1", token: "K7M2P9", matched_at: null });
      expect(sequencia).not.toContain("update:meta_ads_click_refs");
      expect(filtrosDeMessages).toEqual([]);
    },
  );

  it("sem ref não consulta a tabela de cliques Google", async () => {
    await rodar();
    expect(sequencia).not.toContain("update:google_ads_click_refs");
  });
  it("ref recebido em rede social não consome clique reservado ao WhatsApp", async () => {
    refGoogleCasado = { gclid: "clique", query_raw: { utm_campaign: "Real" } };
    await rodar({ canal: "instagram", texto: "Olá [ref:K7M2P9]" });
    expect(sequencia).not.toContain("update:google_ads_click_refs");
    expect(refGoogleCasado).not.toBeNull();
  });
});

describe("sem código no texto, a origem pode vir do horário do clique", () => {
  const REF = "[ref:K7M2P9]";
  const DK1 = `[dk1:${Buffer.from(JSON.stringify({ utm_campaign: "x" }), "utf8").toString("base64url")}]`;

  it("tenta a inferência com a entrada desta mensagem", async () => {
    await rodar({ texto: "oi, quero saber do produto" });

    expect(casarOrigemPorHorario).toHaveBeenCalledTimes(1);
    expect(casarOrigemPorHorario.mock.calls[0]?.[1]).toMatchObject({
      organizationId: "org-1",
      contactId: "contato-1",
      messageId: "msg-1",
      channelSessionId: "sessao-1",
    });
  });

  it("e a tenta ANTES de o card nascer", async () => {
    garantirLeadDaConversa.mockImplementationOnce(async () => {
      sequencia.push("lead:nascimento");
      return { criado: true, leadId: "lead-1" } as never;
    });
    await rodar({ texto: "oi" });

    expect(sequencia.indexOf("origem:horario")).toBeGreaterThanOrEqual(0);
    expect(sequencia.indexOf("lead:nascimento")).toBeGreaterThan(sequencia.indexOf("origem:horario"));
  });

  it("com o `[ref:]` no texto, a prova manda e a inferência nem roda", async () => {
    await rodar({ texto: `oi ${REF}` });
    expect(casarOrigemPorHorario).not.toHaveBeenCalled();
  });

  it("com o `[dk1:]` no texto, também não", async () => {
    await rodar({ texto: `oi ${DK1}` });
    expect(casarOrigemPorHorario).not.toHaveBeenCalled();
  });
});

describe("WAHA: falha real de despacho e reentrega pelo caminho de ingestao", () => {
  it("retoma somente uma vez a mensagem duravel depois da falha de emit", async () => {
    simularArquivoWaha = true;
    falharDespachoWaha = true;
    const { dispatchWahaEvent } = await import("@/lib/waha/ingest");
    const { FalhaTransitoriaDeIngestao } = await import("@/lib/waha/falha-transitoria");
    const sessao = { id: "sessao-1", organization_id: "org-1" } as never;
    const receber = (arquivo = ARQUIVO_WAHA) => dispatchWahaEvent(admin, sessao, {
      event: "message.any", session: "default",
      payload: { id: "wamid-teste", from: "5511999999999@c.us", fromMe: false, body: "Bom dia" },
    }, "req-1", arquivo);
    await expect(receber()).rejects.toBeInstanceOf(FalhaTransitoriaDeIngestao);
    expect(mensagemWahaGravada).toMatchObject({ metadata: { waha_ingress_archive_id: ARQUIVO_WAHA } });
    expect(despachoWahaGravado).toBe(false);
    caminhoWaha = "reentrega";
    falharDespachoWaha = false;
    await receber("10000000-0000-4000-8000-000000000002");
    expect(despachoWahaGravado).toBe(true);
    expect(mensagemWahaGravada).toMatchObject({ metadata: { waha_ingress_archive_id: ARQUIVO_WAHA } });
    const pedidos = () => rpcChamadas.filter(r => r.args.p_event_type === "ai_agent.dispatch_requested");
    expect(pedidos()).toHaveLength(2); // uma falha + um sucesso
    await receber();
    expect(pedidos()).toHaveLength(2); // nenhuma duplicacao
  });
});
