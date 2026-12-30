/**
 * O MENU DE ATENDIMENTO SEM IA (#4594, fatia 1) — os caminhos que a issue pede.
 *
 * ─── O que estes casos medem, e por que por aqui ────────────────────────────
 *
 * Não medem `atenderMenuSemIa` isolado com um dublê de porta: medem a INGESTÃO
 * de verdade (`aplicarEfeitosPosEntrada`), porque a promessa central da issue —
 * "sem gastar token" — não é do menu, é da LINHA que deixa de emitir
 * `ai_agent.dispatch_requested`. Um teste que só olhasse a função passaria com a
 * ingestão despachando a IA em seguida.
 *
 * As quatro portas do mundo real são dubladas no lugar certo: o envio
 * (`sendMessageHandler`, a porta de saída de todos os chamadores), a passagem
 * para humano (`triggerHandoff`, a régua do handoff) e a leitura do módulo da
 * instalação (`moduloLigadoComMemo`). O resto — configuração, estado na conversa,
 * decisão, numeração — roda o código de produção.
 *
 * Os quatro caminhos exigidos:
 *   1. a opção que passa para a FILA;
 *   2. a opção que MANDA UM ARQUIVO existente;
 *   3. a OPÇÃO INVÁLIDA: repete UMA vez e depois cai para humano (sem laço);
 *   4. a FLAG DESLIGADA: tudo como hoje, com card e com despacho da IA.
 * Mais a opção que passa para uma PESSOA, que é a terceira ação do modelo.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => {}) }));
const { moduloLigado, moduloLigadoComMemo } = vi.hoisted(() => ({
  moduloLigado: vi.fn(),
  moduloLigadoComMemo: vi.fn(),
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado, moduloLigadoComMemo }));
vi.mock("@/lib/leads/encerramento", () => ({
  encerraDemanda: vi.fn(async () => ({ lead: {}, jaEstava: false })),
}));
const { garantirLeadDaConversa } = vi.hoisted(() => ({
  garantirLeadDaConversa: vi.fn(
    async (_db: unknown, _dados: { conversationId?: string }) => ({ criado: true, leadId: "lead-1" }),
  ),
}));
vi.mock("@/lib/leads/nascimento-do-lead", () => ({ garantirLeadDaConversa }));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({
  acelerarFollowupDoInbound: vi.fn(async () => {}),
  drenarEventosDoInbound: vi.fn(async () => {}),
  acelerarPipelineDeEventos: vi.fn(async () => {}),
  kickLocalPipeline: vi.fn(async () => {}),
}));

/** O envio REAL, dublado: é a porta que a ingestão usa em produção. */
interface Enviado {
  conversationId: string;
  body: string | null;
  type: string;
  mediaUrl: string | null;
  chave: string;
}
const enviados: Enviado[] = [];
vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: vi.fn(
    async (
      _supabase: unknown,
      _ctx: unknown,
      input: {
        conversation_id: string;
        type?: string;
        body?: string;
        media_url?: string;
        metadata?: { idempotency_key?: string };
      },
    ) => {
      enviados.push({
        conversationId: input.conversation_id,
        body: input.body ?? null,
        type: input.type ?? "text",
        mediaUrl: input.media_url ?? null,
        chave: input.metadata?.idempotency_key ?? "",
      });
      return { id: `msg-enviada-${enviados.length}`, status: "sent" };
    },
  ),
}));

/** A régua da passagem para humano, dublada: o que se mede é COMO ela é chamada. */
const { triggerHandoff } = vi.hoisted(() => ({ triggerHandoff: vi.fn() }));
vi.mock("@/lib/ai/handoff/orchestrator", () => ({ triggerHandoff }));

/** O gate da IA e a passagem entre agentes: cada um tem a sua suíte; aqui se mede COMO o menu os usa. */
const { decidirElegibilidade, transferirAgenteDaConversa } = vi.hoisted(() => ({
  decidirElegibilidade: vi.fn(),
  transferirAgenteDaConversa: vi.fn(),
}));
vi.mock("@/lib/ai/elegibilidade/consulta-supabase", () => ({
  decidirElegibilidadeDaConversaViaSupabase: decidirElegibilidade,
}));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ({}) }));
vi.mock("@/lib/agent-engine/agent/transferir-agente", async (original) => ({
  ...(await original<typeof import("@/lib/agent-engine/agent/transferir-agente")>()),
  transferirAgenteDaConversa,
}));

import type { SupabaseClient } from "@supabase/supabase-js";

import { aplicarEfeitosPosEntrada, type EntradaDeMensagem } from "@/lib/channels/pos-entrada";
import { TransferenciaDeAgenteRecusada } from "@/lib/agent-engine/agent/transferir-agente";
import { logger } from "@/lib/logger";
import { FUNCAO_DO_PATCH } from "@/lib/conversations/patch-da-conversa";
import { MOTIVO_PAUSA_HUMANA, MOTIVO_PAUSA_INTEGRACAO } from "@/lib/conversations/motivos-de-pausa";
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import {
  CHAVE_NO_METADATA,
  lerEstadoDoMenu,
  type EstadoDoMenu,
} from "@/lib/atendimento/menu/decisao";
import {
  CHAVE_NO_SETTINGS,
  menuDeclarado,
  opcaoPeloNumero,
  renderizarMenu,
  validarMenu,
} from "@/lib/atendimento/menu/modelo";
import { ORG_ID, makeDb, type DbOpts } from "@/tests/helpers/stages-db-double";

const CONVERSA = "88888888-8888-4888-8888-888888888888";
const CONTATO = "99999999-9999-4999-8999-999999999999";
const SESSAO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PESSOA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
/**
 * O relógio do caminho de PRODUÇÃO — `portasDoMenu` não injeta `agora`, então
 * `atenderMenuSemIa` lê o relógio de verdade. Uma data fixa aqui fazia o estado
 * semeado nascer vencido e a suíte apodrecia 24 h depois de escrita: o menu era
 * reenviado no lugar da escolha e as três opções reprovavam sem nada ter mudado
 * no código. Quem mede VALIDADE usa datas explícitas (ver o caso da expiração).
 */
const AGORA = new Date();

const MENU = {
  ativa: true,
  boas_vindas: "Olá! Escolha o setor que pode te ajudar:",
  opcoes: [
    { tipo: "arquivo" as const, rotulo: "Tabela de preços", media_url: "https://exemplo.com/tabela.pdf" },
    { tipo: "fila" as const, rotulo: "Financeiro" },
    { tipo: "pessoa" as const, rotulo: "Falar com a Ana", user_id: PESSOA },
  ],
};

type Db = ReturnType<typeof makeDb>;

interface PedidoDePatch {
  p_organization_id: string;
  p_conversation_id: string;
  p_metadata_set: Record<string, unknown>;
  p_metadata_remove: string[];
  p_columns: Record<string, unknown>;
  p_expect: Record<string, unknown> | null;
}

const patches = (registro: Db) =>
  registro.rpcs.filter((r) => r.nome === FUNCAO_DO_PATCH).map((r) => r.args as PedidoDePatch);

function conversa(over: Record<string, unknown> = {}) {
  return {
    id: CONVERSA,
    organization_id: ORG_ID,
    channel: "whatsapp",
    status: "open",
    assigned_to_user_id: null,
    bot_silenced_until: null,
    metadata: {},
    ...over,
  };
}

function db(
  over: {
    menu?: unknown;
    metadata?: Record<string, unknown>;
    escrita?: Record<string, unknown>;
    rpcResult?: DbOpts["rpcResult"];
    /**
     * As colunas do CONTATO (#4636): `force_human`, `ai_opt_out` e `tags` são o
     * que o menu passou a ler. Sem declarar aqui, o contato do dublê não tem as
     * marcas e o caso mediria o dublê em vez do runtime.
     */
    contato?: Record<string, unknown>;
    /** Chaves a mais no `settings` da organização — as listas de etiqueta. */
    settings?: Record<string, unknown>;
  } = {},
): Db {
  const settings: Record<string, unknown> = {
    ...(over.menu === null ? {} : { [CHAVE_NO_SETTINGS]: over.menu ?? MENU }),
    ...(over.settings ?? {}),
  };
  const registro: Db = makeDb({
    organizationSettings: settings,
    contacts: [{ id: CONTATO, organization_id: ORG_ID, ...(over.contato ?? {}) }],
    conversas: [conversa({ metadata: over.metadata ?? {}, ...(over.escrita ?? {}) })],
    rpcResult: (nome, args) => {
      const resposta = over.rpcResult?.(nome, args);
      if (resposta || nome !== FUNCAO_DO_PATCH) return resposta ?? { data: null, error: null };
      // O setor e o menu usam a mesma RPC. Não altere a cópia lida pelo menu.
      const a = args as PedidoDePatch;
      const linha = registro.tabelas.conversations.find(
        (c) => c.organization_id === a.p_organization_id && c.id === a.p_conversation_id,
      );
      if (!linha) return { data: null, error: null };
      // `is not distinct from`, como na função do banco: ausente e null são iguais.
      const casou = Object.entries(a.p_expect ?? {}).every(
        ([coluna, valor]) => (linha[coluna] ?? null) === (valor ?? null),
      );
      if (!casou) return { data: null, error: null };
      const metadata = { ...(linha.metadata as Record<string, unknown>), ...a.p_metadata_set };
      for (const chave of a.p_metadata_remove) delete metadata[chave];
      Object.assign(linha, a.p_columns, { metadata });
      return { data: { ...linha }, error: null };
    },
  });
  return registro;
}

function entrada(over: Partial<EntradaDeMensagem> = {}): EntradaDeMensagem {
  return {
    organizationId: ORG_ID,
    contactId: CONTATO,
    conversationId: CONVERSA,
    messageId: "msg-1",
    channelSessionId: SESSAO,
    texto: "bom dia",
    nomeDoContato: "Quem escreveu",
    origem: "teste",
    canal: "whatsapp",
    ...over,
  };
}

async function passar(registro: Db, over: Partial<EntradaDeMensagem> = {}) {
  await aplicarEfeitosPosEntrada(
    registro.client as unknown as SupabaseClient,
    entrada(over),
  );
}

/** O menu que o cliente efetivamente viu (o texto que contém as opções). */
function menusEnviados(): Enviado[] {
  return enviados.filter((e) => e.body !== null && e.body.includes("1 - Tabela de preços"));
}

/** O estado do menu como ele ficou gravado na conversa. */
function estadoGravado(registro: Db): EstadoDoMenu | null {
  const linha = registro.tabelas.conversations[0] as { metadata?: Record<string, unknown> };
  return lerEstadoDoMenu(linha?.metadata, AGORA);
}

/** O despacho da IA foi pedido nesta mensagem? */
function despachouIA(registro: Db): boolean {
  return despachosIA(registro).length > 0;
}

/** QUANTOS despachos da IA saíram — a corrida da #5137 mede a contagem. */
function despachosIA(registro: Db): Array<{ nome: string; args: unknown }> {
  return registro.rpcs.filter(
    (r) => r.nome === "emit_event" && (r.args as { p_event_type?: string })?.p_event_type === "ai_agent.dispatch_requested",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  enviados.length = 0;
  moduloLigado.mockResolvedValue(true);
  moduloLigadoComMemo.mockResolvedValue(true);
  triggerHandoff.mockResolvedValue({ triggered: true, reason: "requested_human" });
  decidirElegibilidade.mockResolvedValue({ permite: true, motivo: "gate_aberto" });
  transferirAgenteDaConversa.mockResolvedValue({});
});

// ---------------------------------------------------------------------------
// 1. o modelo
// ---------------------------------------------------------------------------

describe("o modelo do menu", () => {
  it("a posição no array É o número impresso — as duas coisas não podem divergir", () => {
    const validado = validarMenu(MENU);
    expect(validado.ok).toBe(true);
    if (!validado.ok) return;

    const impresso = renderizarMenu(validado.menu);
    expect(impresso).toBe(
      [
        "Olá! Escolha o setor que pode te ajudar:",
        "",
        "1 - Tabela de preços",
        "2 - Financeiro",
        "3 - Falar com a Ana",
      ].join("\n"),
    );
    // O número que o cliente digita casa com a linha que ele leu.
    expect(opcaoPeloNumero(validado.menu, "2")?.rotulo).toBe("Financeiro");
    expect(opcaoPeloNumero(validado.menu, " 3. ")?.rotulo).toBe("Falar com a Ana");
    expect(opcaoPeloNumero(validado.menu, "4")).toBeNull();
    expect(opcaoPeloNumero(validado.menu, "quero o 2")).toBeNull();
  });

  it("recusa o menu que falharia no primeiro cliente que escolhesse", () => {
    const semOpcao = validarMenu({ ativa: true, boas_vindas: "oi", opcoes: [] });
    expect(semOpcao.ok).toBe(false);

    const rotuloRepetido = validarMenu({
      ativa: true,
      boas_vindas: "oi",
      opcoes: [
        { tipo: "fila", rotulo: "Vendas" },
        { tipo: "fila", rotulo: "vendas" },
      ],
    });
    expect(rotuloRepetido.ok).toBe(false);

    const pessoaSemId = validarMenu({
      ativa: true,
      boas_vindas: "oi",
      opcoes: [{ tipo: "pessoa", rotulo: "Ana", user_id: "ana" }],
    });
    expect(pessoaSemId.ok).toBe(false);

    // PDF passa; um endereço que o envio não sabe classificar, não.
    const arquivoInvalido = validarMenu({
      ativa: true,
      boas_vindas: "oi",
      opcoes: [{ tipo: "arquivo", rotulo: "Tabela", media_url: "https://exemplo.com/planilha" }],
    });
    expect(arquivoInvalido.ok).toBe(false);
  });

  it("só o `true` EXPLÍCITO liga; ausente, texto ou lixo é desligado", () => {
    const semChave = validarMenu({ boas_vindas: "oi", opcoes: MENU.opcoes });
    expect(semChave.ok && semChave.menu.ativa).toBe(false);

    const comTexto = validarMenu({ ativa: "true", boas_vindas: "oi", opcoes: MENU.opcoes });
    expect(comTexto.ok).toBe(false);

    // E a chave que não está no `settings` da empresa é o padrão de fábrica.
    expect(menuDeclarado({})).toBeNull();
    expect(menuDeclarado({ [CHAVE_NO_SETTINGS]: { ...MENU, ativa: false } })?.ativa).toBe(false);
    expect(menuDeclarado({ [CHAVE_NO_SETTINGS]: MENU })?.ativa).toBe(true);
  });

  it("estado de mais de 24 h EXPIRA — menu velho não sequestra a conversa", () => {
    const metadata = {
      [CHAVE_NO_METADATA]: { estado: "aguardando", atualizado_em: "2026-11-12T12:00:00.000Z", repeticao: 0 },
    };
    // 25 h depois: venceu. 23 h depois: ainda vale. As duas datas são fixas para
    // o caso medir a VALIDADE, não o relógio de quem roda a suíte.
    expect(lerEstadoDoMenu(metadata, new Date("2026-11-13T13:00:00.000Z"))).toBeNull();
    expect(lerEstadoDoMenu(metadata, new Date("2026-11-13T11:00:00.000Z"))).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 2. os quatro caminhos exigidos
// ---------------------------------------------------------------------------

describe("menu de atendimento sem IA na entrada (#4594)", () => {
  it("⭐ FLAG DESLIGADA mantém o comportamento de hoje: card no funil e IA despachada", async () => {
    const registro = db({ menu: null });

    await passar(registro);

    expect(enviados).toHaveLength(0);
    expect(estadoGravado(registro)).toBeNull();
    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(despachouIA(registro)).toBe(true);
  });

  it("⭐ módulo da INSTALAÇÃO desligado não liga o menu nem despacha a IA de outro jeito", async () => {
    moduloLigadoComMemo.mockResolvedValue(false);
    const registro = db();

    await passar(registro);

    expect(enviados).toHaveLength(0);
    expect(estadoGravado(registro)).toBeNull();
    expect(despachouIA(registro)).toBe(true);
  });

  it("⭐ primeira mensagem recebe o menu, estado fica aguardando e NENHUMA IA é despachada", async () => {
    const registro = db();

    await passar(registro, { texto: "bom dia" });

    expect(menusEnviados()).toHaveLength(1);
    expect(enviados[0]?.body).toContain("2 - Financeiro");
    expect(estadoGravado(registro)?.estado).toBe("aguardando");
    // O coração da issue: o evento que acorda o modelo não existe.
    expect(despachouIA(registro)).toBe(false);
    // E o card no funil nasce igual — menu é atendimento, não desvio comercial.
    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
  });

  it("⭐ opção 2 (FILA): passa a conversa para o atendimento humano reusando o handoff", async () => {
    const registro = db({
      metadata: { [CHAVE_NO_METADATA]: { estado: "aguardando", atualizado_em: AGORA.toISOString(), repeticao: 0 } },
    });

    await passar(registro, { messageId: "msg-2", texto: "2" });

    expect(triggerHandoff).toHaveBeenCalledTimes(1);
    expect(triggerHandoff).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID,
        conversationId: CONVERSA,
        reason: "requested_human",
        origem: "runtime_nativo",
      }),
    );
    expect(enviados.at(-1)?.body).toContain("passando para um atendente");
    expect(estadoGravado(registro)).toMatchObject({ estado: "concluido", desfecho: "fila:2" });
    expect(despachouIA(registro)).toBe(false);
  });

  it("⭐ opção 1 (ARQUIVO): manda o arquivo existente pelo tipo que a régua de mídia achou", async () => {
    const registro = db({
      metadata: { [CHAVE_NO_METADATA]: { estado: "aguardando", atualizado_em: AGORA.toISOString(), repeticao: 0 } },
    });

    await passar(registro, { messageId: "msg-2", texto: "1" });

    expect(enviados).toHaveLength(1);
    expect(enviados[0]).toMatchObject({
      conversationId: CONVERSA,
      type: "document",
      mediaUrl: "https://exemplo.com/tabela.pdf",
    });
    expect(estadoGravado(registro)).toMatchObject({ estado: "concluido", desfecho: "arquivo:1" });
    expect(triggerHandoff).not.toHaveBeenCalled();
    expect(despachouIA(registro)).toBe(false);
  });

  it("⭐ opção 3 (PESSOA): atribui pela RPC que a rota de transferência usa", async () => {
    const registro = db({
      metadata: { [CHAVE_NO_METADATA]: { estado: "aguardando", atualizado_em: AGORA.toISOString(), repeticao: 0 } },
      rpcResult: (nome) =>
        nome === "fn_conversation_assign" ? { data: [{ id: CONVERSA }], error: null } : null,
    });

    await passar(registro, { messageId: "msg-2", texto: "3" });

    const atribuicao = registro.rpcs.find((r) => r.nome === "fn_conversation_assign");
    expect(atribuicao?.args).toMatchObject({
      p_organization_id: ORG_ID,
      p_conversation_id: CONVERSA,
      p_to_user_id: PESSOA,
      p_reason: "transfer",
    });
    expect(estadoGravado(registro)).toMatchObject({ estado: "concluido", desfecho: "pessoa:3" });
    expect(despachouIA(registro)).toBe(false);
  });

  it("⭐ OPÇÃO INVÁLIDA: repete UMA vez e depois cai para humano — sem laço", async () => {
    const registro = db();

    // 1ª mensagem: o menu sai.
    await passar(registro, { messageId: "msg-1", texto: "bom dia" });
    expect(menusEnviados()).toHaveLength(1);

    // 2ª: não é número. O menu é repetido — e é a ÚNICA repetição.
    await passar(registro, { messageId: "msg-2", texto: "queria falar com alguém" });
    expect(menusEnviados()).toHaveLength(2);
    expect(estadoGravado(registro)?.estado).toBe("repetiu");
    expect(patches(registro)).toEqual([
      {
        p_organization_id: ORG_ID,
        p_conversation_id: CONVERSA,
        p_metadata_set: { [CHAVE_NO_METADATA]: expect.objectContaining({ estado: "repetiu" }) },
        p_metadata_remove: [],
        p_columns: {},
        p_expect: null,
      },
    ]);
    expect(triggerHandoff).not.toHaveBeenCalled();

    // 3ª: de novo fora da lista. Agora é humano, e o menu NÃO volta.
    await passar(registro, { messageId: "msg-3", texto: "oi??" });
    expect(menusEnviados()).toHaveLength(2);
    expect(triggerHandoff).toHaveBeenCalledTimes(1);
    expect(estadoGravado(registro)).toMatchObject({ estado: "concluido", desfecho: "opcao_invalida" });
    expect(enviados.at(-1)?.body).toContain("atendente");
    expect(despachouIA(registro)).toBe(false);
  });

  it("conversa já com dono não recebe menu (o humano está atendendo)", async () => {
    const registro = db({ escrita: { assigned_to_user_id: PESSOA } });

    await passar(registro, { texto: "bom dia" });

    expect(enviados).toHaveLength(0);
    expect(despachouIA(registro)).toBe(true);
  });

  // -------------------------------------------------------------------------
  // 3. O CONTATO: "sempre humano" é trava, e o menu a respeita (#4636)
  // -------------------------------------------------------------------------

  it("⭐ contato marcado como sempre humano NÃO recebe menu e nada é gravado", async () => {
    // "Marcar como sempre humano" (`/api/v1/contacts/[id]/always-human`) grava
    // `force_human` e `ai_opt_out` no CONTATO e não silencia conversa nenhuma.
    // O gate da IA trata a marca como trava irrevogável; o menu, que nunca lia
    // `contacts`, mandava o menu assim mesmo — este caso é o vermelho de antes.
    const registro = db({ contato: { force_human: true, ai_opt_out: true } });

    await passar(registro, { texto: "bom dia" });

    expect(menusEnviados()).toHaveLength(0);
    expect(enviados).toHaveLength(0);
    // Nada é gravado na conversa: o menu não é dono desta mensagem.
    expect(registro.escritas.filter((e) => e.table === "conversations")).toHaveLength(0);
    expect(patches(registro)).toHaveLength(0);
    expect(estadoGravado(registro)).toBeNull();
    // E a ingestão segue o caminho de hoje — quem barra a IA é o gate, não o menu.
    expect(despachouIA(registro)).toBe(true);
  });

  it("⭐ contato interno da equipe NÃO recebe menu (as duas listas do gate)", async () => {
    // A lista interna (#2353) é veto de CONTATO no gate; a da equipe (#3534) é
    // o sócio que continua sendo atendido quando ESCREVE, mas não recebe
    // automação. As duas são lidas pela MESMA régua do gate, com a mesma
    // normalização (`Equipe`/`equipe` casam).
    const interna = db({
      contato: { tags: ["equipe"] },
      settings: { crm: { internal_contact_tags: ["Equipe"] } },
    });
    await passar(interna, { texto: "bom dia" });
    expect(menusEnviados()).toHaveLength(0);
    expect(interna.escritas.filter((e) => e.table === "conversations")).toHaveLength(0);
    expect(patches(interna)).toHaveLength(0);

    enviados.length = 0;
    const daEquipe = db({
      contato: { tags: ["socio"] },
      settings: { crm: { team_contact_tags: ["Socio"] } },
    });
    await passar(daEquipe, { texto: "bom dia" });
    expect(menusEnviados()).toHaveLength(0);
    expect(daEquipe.escritas.filter((e) => e.table === "conversations")).toHaveLength(0);
    expect(patches(daEquipe)).toHaveLength(0);
  });

  // -------------------------------------------------------------------------
  // 4. O CRITÉRIO: "a primeira mensagem de uma conversa sem dono" (#4636)
  // -------------------------------------------------------------------------

  it("⭐ estado vencido há 25 h, concluido, com saída anterior: NÃO recebe menu de novo", async () => {
    // Quem escolheu o arquivo e seguiu conversando recebia o menu outra vez 24 h
    // depois da escolha: o estado vencia, virava `null` e `null` virava
    // `enviar_menu`. O atendimento JÁ começou (há saída da empresa), então o
    // menu não entra — e o estado não é regravado.
    const vinteCincoHorasAtras = new Date(AGORA.getTime() - 25 * 60 * 60 * 1000).toISOString();
    const registro = db({
      escrita: { last_outbound_at: vinteCincoHorasAtras },
      metadata: {
        [CHAVE_NO_METADATA]: {
          estado: "concluido",
          atualizado_em: vinteCincoHorasAtras,
          repeticao: 0,
          desfecho: "arquivo:1",
        },
      },
    });

    await passar(registro, { messageId: "msg-9", texto: "e o prazo, como fica?" });

    expect(menusEnviados()).toHaveLength(0);
    expect(registro.escritas.filter((e) => e.table === "conversations")).toHaveLength(0);
    expect(patches(registro)).toHaveLength(0);
    // A conversa segue viva com a IA — o menu não a sequestra.
    expect(despachouIA(registro)).toBe(true);
  });

  it("⭐ primeira mensagem de verdade RECEBE o menu", async () => {
    // O estado de fábrica de uma conversa nova: sem saída e sem atendimento.
    const registro = db({ escrita: { service_started_at: null, last_outbound_at: null } });

    await passar(registro, { texto: "bom dia" });

    expect(menusEnviados()).toHaveLength(1);
    expect(estadoGravado(registro)?.estado).toBe("aguardando");

    // E o estado REAL de uma conversa nova: `fn_service_inbound` carimba
    // `service_started_at` no INSERT da PRIMEIRA mensagem do cliente
    // (`supabase/baseline.sql:19805`) e a migração de reparo carimbou todas as
    // conversas que existiam (`:20393`). Exigir o carimbo nulo nunca enviaria
    // menu nenhum; o critério é a ausência de SAÍDA da empresa.
    enviados.length = 0;
    const comCarimboDoInbound = db({
      escrita: { service_started_at: AGORA.toISOString(), last_outbound_at: null },
    });
    await passar(comCarimboDoInbound, { texto: "oi" });
    expect(menusEnviados()).toHaveLength(1);
    expect(estadoGravado(comCarimboDoInbound)?.estado).toBe("aguardando");
  });

  // -------------------------------------------------------------------------
  // 5. A CORRIDA: duas entradas AO MESMO TEMPO na mesma conversa (#5137)
  // -------------------------------------------------------------------------

  it("⭐ duas entradas SIMULTÂNEAS: no máximo UMA decide enviar o menu (#5137)", async () => {
    // A fatia 1 do menu (PR #4636) decidia em read-modify-write: lia a conversa,
    // decidia, gravava o estado e só então mandava. Como o `messageId` entra na
    // chave de idempotência (`menu-de-atendimento:<conversa>:<mensagem>:menu`),
    // duas mensagens DIFERENTES da mesma conversa tinham chaves diferentes e as
    // DUAS passavam: medido com `Promise.all` em `aplicarEfeitosPosEntrada`,
    // "oi" e "tudo bem?" mandavam dois menus. Este caso é o vermelho de antes.
    const registro = db();

    await Promise.all([
      passar(registro, { messageId: "msg-1", texto: "oi" }),
      passar(registro, { messageId: "msg-2", texto: "tudo bem?" }),
    ]);

    // A contagem é das RESPOSTAS do dublê — o que saiu para o cliente —, não do
    // log: um teste que contasse log passaria mesmo com o menu indo duas vezes.
    expect(menusEnviados()).toHaveLength(1);
    expect(estadoGravado(registro)?.estado).toBe("aguardando");

    // O perdedor NÃO sai do fluxo: cai no caminho normal da entrada, que
    // despacha a IA. Um despacho, não dois — o vencedor tem a palavra.
    expect(despachosIA(registro)).toHaveLength(1);

    // O card é da ENTRADA, não do menu: uma chamada por entrada, e as duas
    // apontam para a MESMA conversa (o mesmo lead no banco). O menu não
    // acrescenta card nenhum.
    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(2);
    expect(
      garantirLeadDaConversa.mock.calls.map(
        ([, dados]) => (dados as { conversationId?: string }).conversationId,
      ),
    ).toEqual([CONVERSA, CONVERSA]);

    // E o motivo do perdedor fica no rastro, nomeado.
    const motivos = vi
      .mocked(logger)
      .info.mock.calls.map(([, meta]) => (meta as { motivo?: string } | undefined)?.motivo);
    expect(motivos).toContain("menu_em_disputa");
  });

  it("envio do menu FALHOU: a posse é devolvida e a próxima mensagem recebe o menu (#5137)", async () => {
    const registro = db({ metadata: { outra: "chave" } });
    vi.mocked(sendMessageHandler).mockResolvedValueOnce({ status: "failed" } as Awaited<ReturnType<typeof sendMessageHandler>>);

    await passar(registro, { messageId: "msg-1", texto: "oi" });
    expect(estadoGravado(registro)).toBeNull();
    expect((registro.tabelas.conversations[0] as { metadata?: Record<string, unknown> }).metadata).toEqual({ outra: "chave" });
    expect(patches(registro)).toEqual([
      {
        p_organization_id: ORG_ID,
        p_conversation_id: CONVERSA,
        p_metadata_set: {},
        p_metadata_remove: [CHAVE_NO_METADATA],
        p_columns: {},
        p_expect: null,
      },
    ]);

    await passar(registro, { messageId: "msg-2", texto: "oi de novo" });
    expect(menusEnviados()).toHaveLength(1);
    expect(estadoGravado(registro)?.estado).toBe("aguardando");
  });
});

// ---------------------------------------------------------------------------
// 6. A CHAVE MORTA NO METADATA: a leitura diz "sem estado", a posse tem de
//    concordar (#5327)
// ---------------------------------------------------------------------------
//
// `lerEstadoDoMenu` devolve `null` para a chave torta e para a chave vencida —
// e `decidirPassoDoMenu` então pede `enviar_menu`. A posse, porém, só casava
// com a chave AUSENTE (`.is("metadata->menu_de_atendimento", null)`): com a
// chave presente (torta ou vencida), o UPDATE condicional não casava linha
// nenhuma e toda mensagem da conversa voltava `menu_em_disputa` — o menu nunca
// saía. Os casos abaixo são o vermelho de antes.

describe("a chave morta no metadata não bloqueia a posse (#5327)", () => {
  it("⭐ estado TORTO, sem carimbo: o menu sai UMA vez e a próxima mensagem já é a escolha", async () => {
    const registro = db({ metadata: { [CHAVE_NO_METADATA]: { estado: "lixo" } } });

    await passar(registro, { messageId: "msg-1", texto: "bom dia" });

    // A posse casa com a chave torta e o estado vivo toma o lugar dela.
    expect(menusEnviados()).toHaveLength(1);
    expect(estadoGravado(registro)?.estado).toBe("aguardando");
    expect(estadoGravado(registro)?.ultima_mensagem_id).toBe("msg-1");

    // E o menu está com a palavra: a segunda mensagem escolhe a opção 2 (fila),
    // em vez de voltar `menu_em_disputa` e cair no caminho da IA.
    await passar(registro, { messageId: "msg-2", texto: "2" });
    expect(triggerHandoff).toHaveBeenCalled();
    expect(estadoGravado(registro)?.estado).toBe("concluido");
    expect(despachouIA(registro)).toBe(false);
  });

  it("⭐ estado VENCIDO e sem saída carimbada: a posse casa com o estado vencido", async () => {
    // O caso em que o `atualizado_em` existe mas a janela de 24 h passou, e a
    // conversa continua sem `last_outbound_at` — o envio do menu E o
    // `liberaPosse` falharam juntos, que é o único caminho até aqui.
    const vinteCincoHorasAtras = new Date(AGORA.getTime() - 25 * 60 * 60 * 1000).toISOString();
    const registro = db({
      escrita: { last_outbound_at: null },
      metadata: {
        [CHAVE_NO_METADATA]: {
          estado: "aguardando",
          atualizado_em: vinteCincoHorasAtras,
          repeticao: 0,
          ultima_mensagem_id: "msg-0",
        },
      },
    });

    await passar(registro, { messageId: "msg-7", texto: "oi" });

    expect(menusEnviados()).toHaveLength(1);
    expect(estadoGravado(registro)?.estado).toBe("aguardando");
    expect(estadoGravado(registro)?.ultima_mensagem_id).toBe("msg-7");
  });

  it("⭐ duas entradas SIMULTÂNEAS com a chave torta: no máximo UMA manda o menu (a #5137 continua de pé)", async () => {
    const registro = db({ metadata: { [CHAVE_NO_METADATA]: { estado: "lixo" } } });

    await Promise.all([
      passar(registro, { messageId: "msg-1", texto: "oi" }),
      passar(registro, { messageId: "msg-2", texto: "tudo bem?" }),
    ]);

    expect(menusEnviados()).toHaveLength(1);
    expect(despachosIA(registro)).toHaveLength(1);
  });

  it("estado VIVO não é reenviado: a posse só casa com a chave ausente ou morta (regressão)", async () => {
    const registro = db({
      escrita: { last_outbound_at: AGORA.toISOString() },
      metadata: {
        [CHAVE_NO_METADATA]: {
          estado: "aguardando",
          atualizado_em: AGORA.toISOString(),
          repeticao: 0,
          ultima_mensagem_id: "msg-0",
        },
      },
    });

    await passar(registro, { messageId: "msg-2", texto: "bom dia" });

    // O menu NÃO é reenviado: a resposta inválida repete a lista uma vez — e a
    // repetição CITA as opções, então a régua aqui é o texto de boas-vindas.
    expect(enviados.filter((e) => e.body !== null && e.body.includes("Olá! Escolha o setor"))).toHaveLength(0);
    expect(enviados.some((e) => e.body !== null && e.body.includes("Não entendi"))).toBe(true);
    expect(estadoGravado(registro)?.estado).toBe("repetiu");
  });
});

// ---------------------------------------------------------------------------
// 7. O CLIENTE QUE VOLTA: `voltar_apos_fechamento`
// ---------------------------------------------------------------------------

const HORA = 60 * 60 * 1000;
const ha = (horas: number) => new Date(AGORA.getTime() - horas * HORA).toISOString();

/**
 * A conversa como `fn_service_inbound` a deixa ao reabrir: o atendimento anterior
 * teve menu, passagem e resposta, foi fechado há 2 h e o cliente escreveu agora.
 * O silêncio da passagem SOBREVIVE à reabertura — é o que o banco faz.
 */
const REABERTA = {
  status: "open",
  assigned_to_user_id: null,
  bot_silenced_until: "infinity",
  last_handoff_at: ha(5),
  last_outbound_at: ha(3),
  service_closed_at: ha(2),
  service_started_at: ha(0.01),
};
const ESTADO_DO_ANTERIOR = {
  [CHAVE_NO_METADATA]: {
    estado: "concluido",
    atualizado_em: ha(5),
    repeticao: 0,
    desfecho: "fila:2",
  },
};
const MENU_QUE_VOLTA = { ...MENU, voltar_apos_fechamento: true };

const linhaDaConversa = (registro: Db) => registro.tabelas.conversations[0] as Record<string, unknown>;

/** Alguma escrita tirou o silêncio da conversa? O menu nunca pode fazer isso. */
const silencioFoiTirado = (registro: Db) =>
  registro.escritas.some(
    (e) =>
      e.tipo === "update" &&
      e.table === "conversations" &&
      !Array.isArray(e.patch) &&
      "bot_silenced_until" in e.patch &&
      e.patch.bot_silenced_until === null,
  ) ||
  patches(registro).some((p) => p.p_columns.bot_silenced_until === null);

describe("o cliente que volta depois do atendimento fechado", () => {
  it("⭐ recebe o menu de novo, e a escolha dele leva à fila", async () => {
    const registro = db({ menu: MENU_QUE_VOLTA, escrita: REABERTA, metadata: ESTADO_DO_ANTERIOR });

    await passar(registro, { messageId: "msg-20", texto: "oi, voltei" });

    expect(menusEnviados()).toHaveLength(1);
    expect(estadoGravado(registro)).toMatchObject({
      estado: "aguardando",
      atendimento: REABERTA.service_started_at,
    });
    // O silêncio da passagem anterior continua de pé enquanto o menu conduz:
    // qualquer saída que não passe a conversa a ninguém a devolve calada.
    expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");

    // O envio carimba a saída, como em produção; a escolha ainda é do menu.
    linhaDaConversa(registro).last_outbound_at = new Date().toISOString();
    // Com o silêncio de pé, `triggerHandoff` recusaria por `nao_elegivel`: a
    // passagem recebe o valor herdado para ignorar, e a linha nunca fica sem ele.
    let silencioNaPassagem: unknown = "não chamado";
    triggerHandoff.mockImplementationOnce(async () => {
      silencioNaPassagem = linhaDaConversa(registro).bot_silenced_until;
      return { triggered: true, reason: "requested_human" };
    });
    await passar(registro, { messageId: "msg-21", texto: "2" });
    expect(triggerHandoff).toHaveBeenCalledTimes(1);
    expect(triggerHandoff).toHaveBeenCalledWith(
      expect.objectContaining({ silencioHerdadoDoMenu: "infinity" }),
    );
    expect(silencioNaPassagem).toBe("infinity");
    expect(silencioFoiTirado(registro)).toBe(false);
    expect(estadoGravado(registro)).toMatchObject({ estado: "concluido", desfecho: "fila:2" });
    expect(despachouIA(registro)).toBe(false);

    // E, neste mesmo atendimento, o menu não volta.
    await passar(registro, { messageId: "msg-22", texto: "obrigado" });
    expect(menusEnviados()).toHaveLength(1);
  });

  it("⭐ sem a opção ligada, nada muda: o menu não volta e o silêncio fica", async () => {
    for (const menu of [MENU, { ...MENU, voltar_apos_fechamento: false }]) {
      enviados.length = 0;
      const registro = db({ menu, escrita: REABERTA, metadata: ESTADO_DO_ANTERIOR });
      await passar(registro, { texto: "oi, voltei" });
      expect(enviados).toHaveLength(0);
      expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");
    }
  });

  it("⭐ se a empresa já escreveu NESTE atendimento, o menu não entra no meio dele", async () => {
    const registro = db({
      menu: MENU_QUE_VOLTA,
      escrita: { ...REABERTA, service_started_at: ha(1), last_outbound_at: ha(0.5) },
      metadata: ESTADO_DO_ANTERIOR,
    });
    await passar(registro, { texto: "e o prazo?" });
    expect(enviados).toHaveLength(0);
    expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");
  });

  it("conversa que nunca foi fechada segue a régua de sempre", async () => {
    const registro = db({
      menu: MENU_QUE_VOLTA,
      escrita: { service_started_at: ha(1), service_closed_at: null, last_outbound_at: ha(30) },
    });
    await passar(registro, { texto: "bom dia" });
    expect(enviados).toHaveLength(0);
  });

  it("silêncio posto NESTE atendimento é respeitado", async () => {
    const registro = db({
      menu: MENU_QUE_VOLTA,
      escrita: { ...REABERTA, service_started_at: ha(1), last_handoff_at: ha(0.5) },
      metadata: ESTADO_DO_ANTERIOR,
    });
    await passar(registro, { texto: "oi" });
    expect(enviados).toHaveLength(0);
    expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");
  });

  it("⭐ PAUSA EXPLÍCITA no atendimento anterior, depois da passagem: na volta o menu não sai", async () => {
    // A pausa (tela ou token) troca só o motivo e o valor; o `last_handoff_at`
    // continua o da passagem antiga, anterior ao início deste atendimento. O
    // carimbo sozinho a leria como silêncio da passagem, e o menu falaria por cima.
    for (const motivo of [MOTIVO_PAUSA_HUMANA, MOTIVO_PAUSA_INTEGRACAO]) {
      enviados.length = 0;
      triggerHandoff.mockClear();
      const registro = db({
        menu: MENU_QUE_VOLTA,
        escrita: { ...REABERTA, last_handoff_reason: motivo },
        metadata: ESTADO_DO_ANTERIOR,
      });
      await passar(registro, { messageId: "msg-20", texto: "oi, voltei" });

      expect(enviados, motivo).toHaveLength(0);
      expect(estadoGravado(registro)?.estado, motivo).toBe("concluido");
      expect(triggerHandoff, motivo).not.toHaveBeenCalled();
      expect(linhaDaConversa(registro).bot_silenced_until, motivo).toBe("infinity");
      expect(silencioFoiTirado(registro), motivo).toBe(false);
    }
  });

  it("conversa reaberta que ficou com quem atendeu não recebe menu", async () => {
    const registro = db({
      menu: MENU_QUE_VOLTA,
      escrita: { ...REABERTA, status: "claimed", assigned_to_user_id: PESSOA },
      metadata: ESTADO_DO_ANTERIOR,
    });
    await passar(registro, { texto: "oi" });
    expect(enviados).toHaveLength(0);
  });

  it("contato 'sempre humano' continua fora do menu na volta", async () => {
    const registro = db({
      menu: MENU_QUE_VOLTA,
      contato: { force_human: true },
      escrita: REABERTA,
      metadata: ESTADO_DO_ANTERIOR,
    });
    await passar(registro, { texto: "oi" });
    expect(enviados).toHaveLength(0);
  });

  it("⭐ duas mensagens SIMULTÂNEAS na volta: um menu só", async () => {
    const registro = db({ menu: MENU_QUE_VOLTA, escrita: REABERTA, metadata: ESTADO_DO_ANTERIOR });
    await Promise.all([
      passar(registro, { messageId: "msg-20", texto: "oi" }),
      passar(registro, { messageId: "msg-21", texto: "tudo bem?" }),
    ]);
    expect(menusEnviados()).toHaveLength(1);
  });

  it("⭐ envio do menu FALHOU na volta: o silêncio continua de pé", async () => {
    const registro = db({ menu: MENU_QUE_VOLTA, escrita: REABERTA, metadata: ESTADO_DO_ANTERIOR });
    vi.mocked(sendMessageHandler).mockResolvedValueOnce({ status: "failed" } as Awaited<ReturnType<typeof sendMessageHandler>>);

    await passar(registro, { messageId: "msg-20", texto: "oi" });
    expect(estadoGravado(registro)).toBeNull();
    expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");

    await passar(registro, { messageId: "msg-21", texto: "oi?" });
    expect(menusEnviados()).toHaveLength(1);
  });

  it("⭐ na volta, a opção de ARQUIVO deixa a conversa calada como a passagem anterior a deixou", async () => {
    const registro = db({ menu: MENU_QUE_VOLTA, escrita: REABERTA, metadata: ESTADO_DO_ANTERIOR });
    await passar(registro, { messageId: "msg-20", texto: "oi, voltei" });
    linhaDaConversa(registro).last_outbound_at = new Date().toISOString();

    await passar(registro, { messageId: "msg-21", texto: "1" });

    expect(enviados.some((e) => e.mediaUrl === "https://exemplo.com/tabela.pdf")).toBe(true);
    expect(estadoGravado(registro)).toMatchObject({ estado: "concluido", desfecho: "arquivo:1" });
    // A main mantém calada a conversa que a IA passou a um humano
    // (`fn_service_status`); o arquivo não passa a ninguém e não muda isso.
    expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");
    expect(triggerHandoff).not.toHaveBeenCalled();
  });

  it("⭐ na volta, menu SEM RESPOSTA há 25 h: a mensagem seguinte encontra a conversa calada", async () => {
    const registro = db({ menu: MENU_QUE_VOLTA, escrita: REABERTA, metadata: ESTADO_DO_ANTERIOR });
    await passar(registro, { messageId: "msg-20", texto: "oi, voltei" });
    linhaDaConversa(registro).last_outbound_at = new Date().toISOString();
    expect(menusEnviados()).toHaveLength(1);

    // O atendimento não fecha por inatividade, então o carimbo do estado ainda
    // casa com este atendimento; só a validade de 24 h venceu.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(Date.now() + 25 * HORA));
      await passar(registro, { messageId: "msg-21", texto: "alguém aí?" });
    } finally {
      vi.useRealTimers();
    }

    expect(menusEnviados()).toHaveLength(1);
    // A mensagem já não é resposta ao menu e segue para a IA: quem a barra é o
    // silêncio, que o worker lê (`silencioVigente`). Ele tem de estar de pé.
    expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");
  });

  it("⭐ na volta, FILA INDISPONÍVEL: o silêncio continua de pé", async () => {
    const registro = db({ menu: MENU_QUE_VOLTA, escrita: REABERTA, metadata: ESTADO_DO_ANTERIOR });
    await passar(registro, { messageId: "msg-20", texto: "oi, voltei" });
    linhaDaConversa(registro).last_outbound_at = new Date().toISOString();
    triggerHandoff.mockResolvedValue({ triggered: false, reason: "nao_elegivel:allowlist" });

    await passar(registro, { messageId: "msg-21", texto: "2" });

    // A opção e a queda para humano tentaram as duas, e as duas foram recusadas.
    expect(triggerHandoff).toHaveBeenCalledTimes(2);
    expect(enviados.at(-1)?.body).toContain("não consegui te encaminhar");
    expect(estadoGravado(registro)).toMatchObject({ estado: "concluido", desfecho: "fila_indisponivel" });
    expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");
    expect(silencioFoiTirado(registro)).toBe(false);
  });

  it("⭐ PAUSA POR TOKEN com o menu aguardando: o menu para e a conversa fica calada", async () => {
    const registro = db({
      menu: MENU_QUE_VOLTA,
      escrita: { ...REABERTA, last_handoff_reason: "requested_human" },
      metadata: ESTADO_DO_ANTERIOR,
    });
    await passar(registro, { messageId: "msg-20", texto: "oi, voltei" });
    linhaDaConversa(registro).last_outbound_at = new Date().toISOString();
    expect(menusEnviados()).toHaveLength(1);

    // A pausa da integração (`PATCH /conversations/:id`): grava `infinity`, o
    // MESMO valor herdado, e troca o motivo. Só a marca a distingue.
    Object.assign(linhaDaConversa(registro), {
      bot_silenced_until: "infinity",
      last_handoff_reason: "Automático pausado pela integração",
    });
    const antes = enviados.length;
    await passar(registro, { messageId: "msg-21", texto: "2" });

    expect(triggerHandoff).not.toHaveBeenCalled();
    expect(enviados).toHaveLength(antes);
    expect(estadoGravado(registro)?.estado).toBe("aguardando");
    expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");
  });

  it("relógio do canal adiantado: o estado recém-gravado não é lido como do atendimento anterior", async () => {
    // `service_started_at` pode vir do `sent_at` do provedor, alguns segundos à
    // frente do servidor. Comparar só os relógios reenviaria o menu à escolha.
    const registro = db({
      menu: MENU_QUE_VOLTA,
      escrita: { ...REABERTA, service_started_at: new Date(Date.now() + 60_000).toISOString() },
      metadata: ESTADO_DO_ANTERIOR,
    });
    await passar(registro, { messageId: "msg-20", texto: "oi" });
    await passar(registro, { messageId: "msg-21", texto: "2" });
    expect(menusEnviados()).toHaveLength(1);
    expect(triggerHandoff).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// 8. A OPÇÃO QUE LEVA À FILA DE UM SETOR
// ---------------------------------------------------------------------------

const SETOR = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OUTRO_SETOR = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const MENU_COM_SETOR = {
  ...MENU,
  opcoes: [{ tipo: "setor" as const, rotulo: "Financeiro", sector_id: SETOR }],
};
const ESPERANDO = {
  [CHAVE_NO_METADATA]: { estado: "aguardando", atualizado_em: AGORA.toISOString(), repeticao: 0 },
};

function dbComSetor(over: { setores?: string[]; escrita?: Record<string, unknown>; metadata?: Record<string, unknown> } = {}): Db {
  const registro: Db = db({
    menu: MENU_COM_SETOR,
    metadata: { ...ESPERANDO, ...(over.metadata ?? {}) },
    escrita: { sector_id: null, ...(over.escrita ?? {}) },
  });
  (registro.tabelas as unknown as Record<string, unknown[]>).attendant_sectors = (over.setores ?? [SETOR]).map((id) => ({
    id,
    organization_id: ORG_ID,
  }));
  return registro;
}

describe("a opção que leva à fila de um setor", () => {
  it("o modelo aceita `setor` com id e recusa sem", () => {
    expect(validarMenu(MENU_COM_SETOR).ok).toBe(true);
    expect(validarMenu({ ...MENU, opcoes: [{ tipo: "setor", rotulo: "Financeiro" }] }).ok).toBe(false);
  });

  it("⭐ grava o setor ANTES de passar para a fila e preserva a origem dele", async () => {
    const registro = dbComSetor();
    let setorNaPassagem: unknown;
    triggerHandoff.mockImplementationOnce(async () => {
      setorNaPassagem = linhaDaConversa(registro).sector_id;
      return { triggered: true, reason: "requested_human" };
    });

    await passar(registro, { messageId: "msg-2", texto: "1" });

    expect(setorNaPassagem).toBe(SETOR);
    expect(triggerHandoff).toHaveBeenCalledTimes(1);
    expect(estadoGravado(registro)).toMatchObject({ estado: "concluido", desfecho: "setor:1" });
    // Sem a marca, o setor passaria a valer como escolhido à mão.
    expect((linhaDaConversa(registro).metadata as Record<string, unknown>).setor_origem).toBe("automacao");
    expect(linhaDaConversa(registro).assigned_to_user_id).toBeNull();
    expect(enviados.at(-1)?.body).toContain("passando para um atendente");
    expect(despachouIA(registro)).toBe(false);
  });

  it("⭐ a escolha do cliente vale mais que o setor manual de antes", async () => {
    const registro = dbComSetor({
      setores: [SETOR, OUTRO_SETOR],
      escrita: { sector_id: OUTRO_SETOR },
      metadata: { setor_origem: "manual" },
    });
    await passar(registro, { messageId: "msg-2", texto: "1" });
    expect(linhaDaConversa(registro).sector_id).toBe(SETOR);
  });

  it("⭐ setor apagado ou módulo desligado: o cliente segue para a fila", async () => {
    const apagado = dbComSetor({ setores: [] });
    await passar(apagado, { messageId: "msg-2", texto: "1" });
    expect(triggerHandoff).toHaveBeenCalledTimes(1);
    expect(linhaDaConversa(apagado).sector_id).toBeNull();
    expect(estadoGravado(apagado)).toMatchObject({ estado: "concluido", desfecho: "fila:1" });

    triggerHandoff.mockClear();
    moduloLigado.mockImplementation(async (_db: unknown, modulo: string) => modulo !== "setores");
    const desligado = dbComSetor();
    await passar(desligado, { messageId: "msg-2", texto: "1" });
    expect(triggerHandoff).toHaveBeenCalledTimes(1);
    expect(linhaDaConversa(desligado).sector_id).toBeNull();
  });
});

describe.each(["falha", "nao_casou", "excecao"] as const)("escrita do menu: %s", (motivo) => {
  const mensagem = "escrita recusada pelo banco".padEnd(160, "!") + "fora do limite";
  const recusar: DbOpts["rpcResult"] = (nome) => {
    if (nome !== FUNCAO_DO_PATCH) return null;
    if (motivo === "excecao") throw new Error(mensagem);
    return { data: null, error: motivo === "falha" ? { message: mensagem } : null };
  };

  function conferirDetalhe(contexto: unknown) {
    if (motivo === "nao_casou") expect(contexto).not.toHaveProperty("detail");
    else expect(contexto).toHaveProperty("detail", mensagem.slice(0, 160));
  }

  it("repetição sem gravação cai para humano uma vez, mesmo se falhar ao concluir", async () => {
    const registro = db({ metadata: ESPERANDO, rpcResult: recusar });
    await passar(registro, { texto: "?" });

    expect(menusEnviados()).toHaveLength(1);
    expect(triggerHandoff).toHaveBeenCalledTimes(1);
    expect(patches(registro).map((p) => p.p_metadata_set[CHAVE_NO_METADATA])).toEqual([
      expect.objectContaining({ estado: "repetiu" }),
      expect.objectContaining({ estado: "concluido", desfecho: "estado_nao_gravado" }),
    ]);
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining("NÃO gravado"),
      expect.objectContaining({ motivo }),
    );
    for (const [, contexto] of vi.mocked(logger.error).mock.calls) conferirDetalhe(contexto);
    expect(despachouIA(registro)).toBe(false);
  });

  it("falha ao liberar a posse gera um aviso e a ingestão segue", async () => {
    const registro = db({ rpcResult: recusar });
    vi.mocked(sendMessageHandler).mockResolvedValueOnce({ status: "failed" } as Awaited<ReturnType<typeof sendMessageHandler>>);
    await passar(registro);

    expect(patches(registro)).toHaveLength(1);
    expect(estadoGravado(registro)?.estado).toBe("aguardando");
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("posse não liberada"),
      expect.objectContaining({ motivo }),
    );
    for (const [, contexto] of vi.mocked(logger.warn).mock.calls) conferirDetalhe(contexto);
    expect(triggerHandoff).not.toHaveBeenCalled();
    expect(despachouIA(registro)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// os números em que o menu não sai
// ---------------------------------------------------------------------------

describe("os números fora do menu (`canais_sem_menu`)", () => {
  const OUTRA_SESSAO = "abababab-abab-4bab-8bab-abababababab";

  it("⭐ número na lista: nenhum menu, nada gravado, e a mensagem segue o caminho de sempre", async () => {
    const registro = db({ menu: { ...MENU, canais_sem_menu: [SESSAO] } });

    await passar(registro);

    expect(enviados).toHaveLength(0);
    expect(estadoGravado(registro)).toBeNull();
    expect(triggerHandoff).not.toHaveBeenCalled();
    expect(garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(despachosIA(registro)).toHaveLength(1);
  });

  it("⭐ número FORA da lista continua recebendo o menu", async () => {
    const registro = db({ menu: { ...MENU, canais_sem_menu: [OUTRA_SESSAO] } });

    await passar(registro);

    expect(menusEnviados()).toHaveLength(1);
    expect(estadoGravado(registro)?.estado).toBe("aguardando");
    expect(despachouIA(registro)).toBe(false);
  });

  it("número posto na lista com o menu já aberto: a resposta não é lida como escolha", async () => {
    const registro = db({
      menu: { ...MENU, canais_sem_menu: [SESSAO] },
      metadata: {
        [CHAVE_NO_METADATA]: { estado: "aguardando", atualizado_em: AGORA.toISOString(), repeticao: 0 },
      },
    });

    await passar(registro, { texto: "2" });

    expect(enviados).toHaveLength(0);
    expect(triggerHandoff).not.toHaveBeenCalled();
    expect(despachosIA(registro)).toHaveLength(1);
  });

  it("id escrito em maiúsculas casa com o número", async () => {
    const registro = db({ menu: { ...MENU, canais_sem_menu: [SESSAO.toUpperCase()] } });

    await passar(registro);

    expect(enviados).toHaveLength(0);
    expect(despachosIA(registro)).toHaveLength(1);
  });

  it("o modelo: ausente é lista vazia, e id que não é uuid é recusado", () => {
    const semLista = validarMenu(MENU);
    expect(semLista.ok && semLista.menu.canais_sem_menu).toEqual([]);

    expect(validarMenu({ ...MENU, canais_sem_menu: ["Financeiro"] }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 10. A OPÇÃO QUE ENTREGA A CONVERSA A UM AGENTE DE IA
// ---------------------------------------------------------------------------

const AGENTE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const MENU_COM_AGENTE = {
  ...MENU,
  opcoes: [
    { tipo: "fila" as const, rotulo: "Financeiro" },
    { tipo: "agente" as const, rotulo: "Vendas", agent_id: AGENTE },
  ],
};

describe("a opção que entrega a conversa a um agente de IA", () => {
  it("o modelo aceita `agente` com id e recusa sem", () => {
    expect(validarMenu(MENU_COM_AGENTE).ok).toBe(true);
    expect(validarMenu({ ...MENU, opcoes: [{ tipo: "agente", rotulo: "Vendas" }] }).ok).toBe(false);
  });

  it("⭐ a IA só é acordada na ESCOLHA, já com a conversa entregue ao agente", async () => {
    const registro = db({ menu: MENU_COM_AGENTE });
    await passar(registro, { messageId: "msg-1", texto: "oi" });
    expect(despachouIA(registro)).toBe(false);

    transferirAgenteDaConversa.mockImplementationOnce(async () => {
      // A ordem é a garantia: despachar antes entregaria a escolha a outro agente.
      expect(despachouIA(registro)).toBe(false);
      return {};
    });
    await passar(registro, { messageId: "msg-2", texto: "2" });

    expect(transferirAgenteDaConversa).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        organizationId: ORG_ID,
        conversationId: CONVERSA,
        agenteDestinoId: AGENTE,
        motivo: "regra_de_automacao",
        revalidarMesmoAgente: true,
      }),
    );
    expect(despachosIA(registro)).toHaveLength(1);
    expect(estadoGravado(registro)).toMatchObject({ estado: "concluido", desfecho: "agente:2" });
    expect(triggerHandoff).not.toHaveBeenCalled();
    // Quem responde é o agente: do menu só saiu a lista.
    expect(enviados).toHaveLength(1);

    // A conversa segue com a IA, sem passar pelo menu de novo.
    await passar(registro, { messageId: "msg-3", texto: "quanto custa?" });
    expect(despachosIA(registro)).toHaveLength(2);
    expect(transferirAgenteDaConversa).toHaveBeenCalledTimes(1);
  });

  it("⭐ agente que não pode atender: a conversa vai para a fila e a IA não é acordada", async () => {
    const falhas: Array<() => void> = [
      () =>
        transferirAgenteDaConversa.mockRejectedValueOnce(
          new TransferenciaDeAgenteRecusada("agente_pausado", "pausado"),
        ),
      () => transferirAgenteDaConversa.mockRejectedValueOnce(new Error("banco fora")),
      () => decidirElegibilidade.mockResolvedValueOnce({ permite: false, motivo: "sem_autorizacao" }),
    ];
    for (const falhar of falhas) {
      triggerHandoff.mockClear();
      const registro = db({ menu: MENU_COM_AGENTE, metadata: ESPERANDO });
      falhar();
      await passar(registro, { messageId: "msg-2", texto: "2" });

      expect(triggerHandoff).toHaveBeenCalledTimes(1);
      expect(despachouIA(registro)).toBe(false);
      expect(enviados.at(-1)?.body).toContain("te passando para um atendente");
      expect(estadoGravado(registro)).toMatchObject({
        estado: "concluido",
        desfecho: "agente_indisponivel",
      });
    }
  });

  it("⭐ na volta, a escolha tira o silêncio do atendimento anterior antes de acordar a IA", async () => {
    const registro = db({
      menu: { ...MENU_COM_AGENTE, voltar_apos_fechamento: true },
      escrita: REABERTA,
      metadata: ESTADO_DO_ANTERIOR,
    });
    await passar(registro, { messageId: "msg-20", texto: "oi, voltei" });
    linhaDaConversa(registro).last_outbound_at = new Date().toISOString();
    expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");

    await passar(registro, { messageId: "msg-21", texto: "2" });

    expect(decidirElegibilidade).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ silencioIgnorado: "infinity" }),
    );
    expect(linhaDaConversa(registro).bot_silenced_until).toBeNull();
    expect(despachosIA(registro)).toHaveLength(1);
  });

  it("⭐ PAUSA no meio da escolha: a pausa fica e a IA não é acordada", async () => {
    // As duas entradas: com o silêncio herdado e sem silêncio nenhum.
    for (const volta of [true, false]) {
      const registro = db({
        menu: { ...MENU_COM_AGENTE, voltar_apos_fechamento: volta },
        ...(volta ? { escrita: REABERTA, metadata: ESTADO_DO_ANTERIOR } : {}),
      });
      await passar(registro, { messageId: "msg-20", texto: "oi" });
      linhaDaConversa(registro).last_outbound_at = new Date().toISOString();
      transferirAgenteDaConversa.mockImplementationOnce(async () => {
        Object.assign(linhaDaConversa(registro), {
          bot_silenced_until: "infinity",
          last_handoff_reason: MOTIVO_PAUSA_HUMANA,
        });
        return {};
      });

      await passar(registro, { messageId: "msg-21", texto: "2" });

      expect(linhaDaConversa(registro).bot_silenced_until).toBe("infinity");
      expect(despachouIA(registro)).toBe(false);
      expect(triggerHandoff).not.toHaveBeenCalled();
    }
  });

  it("falha ao liberar a conversa: vai para a fila, sem acordar a IA", async () => {
    const registro = db({
      menu: MENU_COM_AGENTE,
      metadata: ESPERANDO,
      rpcResult: (nome) =>
        nome === FUNCAO_DO_PATCH ? { data: null, error: { message: "banco fora" } } : undefined,
    });
    await passar(registro, { messageId: "msg-2", texto: "2" });
    expect(triggerHandoff).toHaveBeenCalledTimes(1);
    expect(despachouIA(registro)).toBe(false);
  });
});
