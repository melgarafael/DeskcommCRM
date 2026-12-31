import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HEADER_ASSINATURA_DE_ENTRADA } from "@/lib/webhooks/assinatura";
import {
  argumentos,
  bancoFalso,
  filtros,
  operacao,
  valorDoFiltro,
  type BancoFalso,
  type Cadeia,
  type Resposta,
} from "@/tests/helpers/banco-falso-da-cobranca";

/**
 * #3357 — O PRIMEIRO ENVIO DE UM `external_id` INÉDITO ADOTA O CARD ABERTO DO
 * CONTATO (e carimba o id nele).
 *
 * ## O defeito medido, na voz de quem o abriu
 *
 * Com a opção "Reaproveitar o card aberto do contato" ligada, o reuso existia só
 * no ramo SEM `external_id` (o portão `if (!externalId)`). O caso de quem
 * integra de verdade — o da #3101, que usa `external_id` para o 2º evento
 * atualizar o 1º (#2316) — ficava de fora:
 *
 *   1. a pessoa chega pelo WhatsApp e a IA abre o card dela no funil "Vendas";
 *   2. ela cria conta no sistema de fora; o webhook manda `external_id = <id da
 *      conta>` e o evento `trial_iniciado`. `findLeadByExternalId` não acha nada
 *      (é o 1º envio desse id) e a captação CRIA um 2º card no mesmo funil,
 *      mesmo com o contato casado e o card da conversa ABERTO;
 *   3. o evento seguinte (`trial_ativado`, mesmo id) atualiza o 2º card — o do
 *      WhatsApp fica parado. Um contato, dois cards abertos.
 *
 * ## O que este arquivo fixa
 *
 * 1. ⭐ com a opção LIGADA, o primeiro envio com id inédito ATUALIZA o card
 *    aberto do contato no funil da fonte e CARIMBA nele o `external_id` e o
 *    `webhook_source_id` — nenhum segundo card é criado;
 * 2. ⭐ o SEGUNDO envio do mesmo id casa por id (o fast-path do #2316), ACHANDO
 *    o card adotado pela leitura do carimbo — o card da conversa é
 *    `source: "whatsapp"` e a leitura de sempre (`source = "webhook"`) erra
 *    ele (#3366). O `stage` reservado é obedecido neste caminho;
 * 3. ⭐ um segundo `external_id` DISTINTO do mesmo contato cria o card do
 *    segundo id: dois ids, dois cards (#2316) — o card de um id não é adotado
 *    pelo outro, nem quando o carimbo veio de OUTRA fonte (#3366, portão 3);
 * 4. as regressões: id JÁ existente continua mandando (nem se procura card
 *    aberto), a opção (ou a coluna) desligada cria o card como hoje, e contato
 *    sem card aberto no funil da fonte cria o card como hoje;
 * 5. o carimbo é um compare-and-set: na corrida de dois primeiros envios
 *    simultâneos, o perdedor não reescreve a identidade do vencedor.
 *
 * O duplê é o `bancoFalso` das rotas vizinhas: ele grava cada cadeia do
 * PostgREST (tabela, método, argumentos), e é o que deixa o teste afirmar O QUE
 * a rota mandou ao banco — o payload do carimbo e os filtros dele —, e não só o
 * status HTTP. Neste arquivo ele filtra de verdade (#3366): um banco de mentira
 * que devolvia o card para qualquer filtro escondeu que o card adotado nunca é
 * achado pela leitura `source = "webhook"`.
 */

const h = vi.hoisted(() => ({
  registrar: vi.fn(async () => undefined),
  criarLead: vi.fn(async (..._args: unknown[]) => ({ id: "lead-novo" })),
  atualizarLead: vi.fn(async (..._args: unknown[]) => ({ id: "lead-whatsapp" })),
  moverLead: vi.fn(async (..._args: unknown[]) => ({ id: "lead-whatsapp" })),
  banco: undefined as unknown as BancoFalso,
  /** Só a fonte COM segredo cifrado chama; as demais seguem sem assinatura. */
  decrypt: vi.fn(async (..._args: unknown[]): Promise<string | null> => "segredo-da-fonte-6607"),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco.cliente }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: h.decrypt }));
vi.mock("@/lib/webhooks/captacao", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  registrarCaptacao: h.registrar,
}));
vi.mock("@/app/api/v1/leads/_handler", () => ({
  createLeadHandler: h.criarLead,
  updateLeadHandler: h.atualizarLead,
  moveLeadHandler: h.moverLead,
}));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({ kickLocalPipeline: async () => undefined }));

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";

import { POST } from "./route";

const ORG = "org-1";
const TOKEN = "token-da-fonte-0001";
const CARD_DA_CONVERSA = "lead-whatsapp";

/** A fonte com o reuso LIGADO — o estado de quem abre a issue. */
const FONTE = {
  id: "fonte-1",
  name: "Integração do produto",
  organization_id: ORG,
  // Sem segredo: a fonte entra pela rota pública (a assinatura é exigida no
  // PATCH da fonte, não na captação).
  secret_encrypted: null,
  default_pipeline_id: "pipe-1",
  default_stage_id: "stage-1",
  field_map: {},
  form_fields: [],
  redirect_to: null,
  is_active: true,
  authorize_ai_on_capture: false,
  /**
   * A opção IRMÃ (#2316) fica desligada na maioria dos casos de propósito: o
   * reenvio não pode ser confundido com a adoção que este arquivo mede.
   */
  update_existing_lead_on_capture: false,
  reuse_open_lead_on_capture: true,
};

const ETAPAS = [
  { id: "stage-1", name: "Em conversa", position: 1 },
  { id: "stage-2", name: "Teste iniciado", position: 2 },
];

/** O card que a CONVERSA abriu, na etapa de entrada do funil da fonte. */
const CARD_ABERTO = {
  id: CARD_DA_CONVERSA,
  contact_id: "contato-1",
  title: "Joana",
  custom_fields: { evento: "conversa_iniciada" },
  pipeline_id: "pipe-1",
  stage_id: "stage-1",
  /**
   * É como o card da conversa NASCE de verdade (`ORIGEM_DO_WHATSAPP`, em
   * `lib/channels/origem-do-negocio.ts`), e é isto que o review do #3366
   * cobrou medir: um card `source: "whatsapp"` não é achado pela leitura
   * `source = "webhook"` do `findLeadByExternalId` — só pelo carimbo.
   */
  source: "whatsapp",
  /** Card sem identidade de integração: é ele o adotável (#3366, portão 3). */
  external_id: null as string | null,
};

const CONTATO = { id: "contato-1", phone_number: "+5532984793302", name: "Joana" };

interface Mundo {
  fonte: Record<string, unknown>;
  /** O que `findLeadByExternalId` acha: `null` = o id é inédito. */
  porExternalId: Record<string, unknown> | null;
  /** O card aberto do contato no funil da fonte. */
  cardAberto: Record<string, unknown> | null;
  contato: Record<string, unknown> | null;
  /**
   * Um envio simultâneo grava este consentimento ENTRE a leitura e a escrita da
   * regravação (#6607): a primeira escrita não casa nenhuma linha (o
   * `updated_at` mudou) e a próxima leitura já o vê.
   */
  mudancaNoMeio?: unknown;
  /** O contato casado some antes da leitura do consentimento (#6607). */
  contatoSumiuNaLeitura?: boolean;
}

let m: Mundo;

/**
 * As colunas que o banco de mentira SABE comparar nas buscas de card por id.
 *
 * #3366: o banco de mentira anterior devolvia o card para QUALQUER filtro de
 * `external_id` e ignorava os outros — foi isso que escondeu que o card da
 * conversa (`source: "whatsapp"`) nunca é achado pela leitura
 * `source = "webhook"`. Ele agora filtra como o PostgREST filtra.
 */
const COLUNAS_FALSAS = new Set(["source", "webhook_source_id", "external_id"]);

/** A linha fake passa quando TODOS os filtros da cadeia batem. */
function casaNosFiltros(c: Cadeia, linha: Record<string, unknown> | null): boolean {
  if (!linha) return false;
  return filtros(c).every(([metodo, coluna, valor]) => {
    if (!COLUNAS_FALSAS.has(String(coluna))) return true;
    if (metodo === "eq") return linha[String(coluna)] === valor;
    if (metodo === "is") return (linha[String(coluna)] ?? null) === valor;
    return true;
  });
}

function responder(c: Cadeia): Resposta {
  if (c.tabela === "webhook_sources") return { data: m.fonte };
  if (c.tabela === "contacts") {
    // INSERT de contato novo (caminho de consentimento, #6607): o `.select("id")`
    // do insert espera a linha criada.
    if (operacao(c) === "insert") return { data: { id: "contato-novo" } };
    const escrita = operacao(c) === "update" ? (argumentos(c, "update")?.[0] as Record<string, unknown>) : null;
    if (escrita && "consent" in escrita && m.mudancaNoMeio !== undefined) {
      m.contato = { ...m.contato, consent: m.mudancaNoMeio, updated_at: "2026-12-28T12:00:01.000001+00:00" };
      m.mudancaNoMeio = undefined;
      return { data: [] };
    }
    // Duas leituras de `contacts` no caminho: a busca por grafias do telefone
    // (uma LISTA, que `escolherContatoCanonico` desempata) e o portão de titular
    // anonimizado do reenvio (uma linha).
    const colunas = String(argumentos(c, "select")?.[0] ?? "");
    if (colunas.includes("is_anonymized")) return { data: { is_anonymized: false } };
    // A leitura do consentimento atual antes de regravá-lo (#6607).
    if (colunas === "consent, updated_at" && m.contatoSumiuNaLeitura) return { data: null };
    if (colunas === "consent, updated_at")
      return {
        data: {
          consent: m.contato?.consent ?? null,
          updated_at: m.contato?.updated_at ?? "2026-12-28T12:00:00.000001+00:00",
        },
      };
    if (colunas === "consent") return { data: { consent: m.contato?.consent ?? null } };
    return { data: m.contato ? [m.contato] : [] };
  }
  if (c.tabela === "crm_stages") return { data: ETAPAS };
  if (c.tabela === "crm_leads") {
    if (operacao(c) === "update") return { data: null };
    if (operacao(c) === "insert") return { data: { id: "lead-novo" } };
    // As buscas por id (o fast-path do #2316 e a leitura 2 do carimbo) filtram
    // `external_id` — e agora também respeitam o que veio junto.
    if (valorDoFiltro(c, "eq", "external_id") !== undefined)
      return { data: casaNosFiltros(c, m.porExternalId) ? m.porExternalId : null };
    return { data: m.cardAberto };
  }
  return { data: null };
}

async function enviar(corpo: Record<string, unknown>, segredo?: string): Promise<Response> {
  const body = JSON.stringify(corpo);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (segredo) headers[HEADER_ASSINATURA_DE_ENTRADA] = createHmac("sha256", segredo).update(body).digest("hex");
  const req = new NextRequest(`http://localhost/api/v1/webhooks/in/${TOKEN}`, {
    method: "POST",
    body,
    headers,
  });
  return (await POST(req, { params: Promise.resolve({ token: TOKEN }) })) as Response;
}

/** As leituras do card aberto do contato — a pergunta do #3101. */
const leiturasDoCardAberto = () =>
  h.banco.cadeias.filter(
    (c) =>
      c.tabela === "crm_leads" &&
      operacao(c) === "select" &&
      valorDoFiltro(c, "eq", "status") === "open",
  );

/** Os UPDATE que carimbam o id do envio no card (a coluna só existe neles). */
const carimbos = () =>
  h.banco.cadeias.filter((c) => {
    if (c.tabela !== "crm_leads" || operacao(c) !== "update") return false;
    const payload = argumentos(c, "update")?.[0] as Record<string, unknown> | undefined;
    return !!payload && "external_id" in payload;
  });

function desfecho(): string | undefined {
  const chamadas = h.registrar.mock.calls as unknown as Array<[unknown, { outcome?: string }]>;
  return chamadas.at(-1)?.[1]?.outcome;
}

/** O envio de quem cria conta no sistema de fora: id inédito e evento novo. */
const ENVIO_DO_TRIAL = {
  external_id: "conta-3357",
  nome: "Joana",
  telefone: "+5532984793302",
  evento: "trial_iniciado",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.criarLead.mockResolvedValue({ id: "lead-novo" });
  h.atualizarLead.mockResolvedValue({ id: CARD_DA_CONVERSA });
  h.moverLead.mockResolvedValue({ id: CARD_DA_CONVERSA });
  m = {
    fonte: { ...FONTE },
    porExternalId: null,
    cardAberto: { ...CARD_ABERTO },
    contato: { ...CONTATO },
  };
  h.banco = bancoFalso(responder, () => ({}));
});

describe("primeiro envio com external_id inédito adota o card aberto (#3357)", () => {
  it("⭐ adota o card da conversa e carimba nele o external_id e a fonte — nenhum segundo card", async () => {
    const res = await enviar(ENVIO_DO_TRIAL);

    expect(
      h.criarLead,
      "com a opção ligada o contato ficou com DOIS cards abertos no mesmo funil — o defeito da issue",
    ).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { lead_id: CARD_DA_CONVERSA } });

    // O id do envio passa a apontar para o card que a equipe já está tocando.
    const feitos = carimbos();
    expect(feitos).toHaveLength(1);
    expect(argumentos(feitos[0]!, "update")?.[0]).toEqual({
      external_id: "conta-3357",
      webhook_source_id: "fonte-1",
    });
    expect(filtros(feitos[0]!)).toEqual([
      ["eq", "organization_id", ORG],
      ["eq", "id", CARD_DA_CONVERSA],
      ["is", "external_id", null],
    ]);

    // O evento novo entra NELE — não num card novo.
    expect(h.atualizarLead.mock.calls[0]?.[2]).toBe(CARD_DA_CONVERSA);
    expect(h.atualizarLead.mock.calls[0]?.[3]).toEqual({
      custom_fields: { evento: "trial_iniciado" },
    });
    expect(desfecho()).toBe("atualizado");
  });

  it("⭐ o SEGUNDO envio do mesmo id acha o card ADOPTADO pelo carimbo e casa por id (#3366)", async () => {
    // O card que o primeiro envio adotou É o da conversa: `source: "whatsapp"`
    // (como ele nasce) com o id e a fonte gravados pelo carimbo. A leitura de
    // sempre (`source = "webhook"`) erra este card — é o achado do review.
    m.porExternalId = {
      ...CARD_ABERTO,
      external_id: "conta-3357",
      webhook_source_id: "fonte-1",
    };
    m.fonte = { ...FONTE, update_existing_lead_on_capture: true };

    const res = await enviar({ ...ENVIO_DO_TRIAL, evento: "trial_ativado", stage: "Teste iniciado" });

    expect(h.criarLead).not.toHaveBeenCalled();
    expect(carimbos()).toHaveLength(0);
    expect(
      leiturasDoCardAberto(),
      "o envio de um id já existente foi procurar card aberto: o id é quem manda",
    ).toHaveLength(0);

    // Duas leituras por id, nesta ordem: a de sempre (`source = "webhook"`,
    // que ERRA este card) e a do carimbo (`webhook_source_id` desta fonte,
    // que ACHA). Sem a segunda, o envio voltava para a procura de card aberto.
    const buscas = h.banco.cadeias.filter(
      (c) =>
        c.tabela === "crm_leads" &&
        operacao(c) === "select" &&
        valorDoFiltro(c, "eq", "external_id") !== undefined,
    );
    expect(buscas).toHaveLength(2);
    expect(valorDoFiltro(buscas[0]!, "eq", "source")).toBe("webhook");
    expect(valorDoFiltro(buscas[1]!, "eq", "webhook_source_id")).toBe("fonte-1");

    expect(h.atualizarLead.mock.calls[0]?.[2]).toBe(CARD_DA_CONVERSA);
    expect(h.atualizarLead.mock.calls[0]?.[3]).toEqual({
      custom_fields: { evento: "trial_ativado" },
    });
    // O `stage` reservado (#2316) é obedecido neste caminho — o segundo caso
    // vermelho do review, que morria ignorado quando o card não era achado.
    expect(h.moverLead.mock.calls[0]?.[3]).toEqual({ to_stage_id: "stage-2" });
    expect(desfecho()).toBe("atualizado");
    expect(res.status).toBe(200);
  });
});

describe("regressões do caminho com external_id (#3357)", () => {
  it("⭐ id JÁ existente continua mandando: atualiza o card DO ID, e o card aberto do contato não é tocado", async () => {
    m.fonte = { ...FONTE, update_existing_lead_on_capture: true };
    // O card que ESTA rota criou: `source: "webhook"` com o id do envio — a
    // leitura de sempre acha ele na primeira tentativa (#3366).
    m.porExternalId = {
      ...CARD_ABERTO,
      id: "lead-do-id",
      source: "webhook",
      external_id: "conta-3357",
      webhook_source_id: "fonte-1",
    };
    // O contato TEM outro card aberto no funil — e ele não pode virar o alvo.
    m.cardAberto = { ...CARD_ABERTO, id: "lead-outro-card" };

    const res = await enviar(ENVIO_DO_TRIAL);

    expect(h.criarLead).not.toHaveBeenCalled();
    expect(leiturasDoCardAberto()).toHaveLength(0);
    expect(carimbos()).toHaveLength(0);
    expect(
      h.banco.cadeias.filter(
        (c) =>
          c.tabela === "crm_leads" &&
          operacao(c) === "select" &&
          valorDoFiltro(c, "eq", "external_id") !== undefined,
      ),
      "o card `source: \"webhook\"` foi achado na leitura de sempre: a do carimbo não roda",
    ).toHaveLength(1);
    expect(h.atualizarLead.mock.calls[0]?.[2]).toBe("lead-do-id");
    expect(desfecho()).toBe("atualizado");
    expect(res.status).toBe(200);
  });

  it("⭐ opção DESLIGADA: o primeiro envio com id inédito cria o card como hoje", async () => {
    m.fonte = { ...FONTE, reuse_open_lead_on_capture: false };

    const res = await enviar(ENVIO_DO_TRIAL);

    expect(leiturasDoCardAberto()).toHaveLength(0);
    expect(carimbos()).toHaveLength(0);
    expect(h.criarLead).toHaveBeenCalledTimes(1);
    const leadInput = h.criarLead.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(leadInput.external_id).toBe("conta-3357");
    expect(leadInput.contact_id).toBe("contato-1");
    expect(leadInput.pipeline_id).toBe("pipe-1");
    expect(leadInput.stage_id).toBe("stage-1");
    expect(desfecho()).toBe("criado");
    expect(await res.json()).toEqual({ data: { lead_id: "lead-novo" } });
  });

  it("⭐ segundo id DISTINTO do mesmo contato cria o card do segundo id — dois ids, dois cards (#3366)", async () => {
    // O estado que o primeiro envio deixou: o card do contato está ABERTO e já
    // responde pelo id A. O envio do id B chega em seguida.
    m.cardAberto = {
      ...CARD_ABERTO,
      external_id: "conta-3357",
      webhook_source_id: "fonte-1",
    };

    const res = await enviar({ ...ENVIO_DO_TRIAL, external_id: "conta-9999" });

    // O card do id A não é adotado pelo id B: cada id tem o seu card e a sua
    // idempotência (#2316). Sem este portão o envio de B atualizava o card de A
    // sem ser gravado nele, e o evento seguinte do id B ia atrás do card
    // aberto mais novo do contato.
    expect(h.criarLead).toHaveBeenCalledTimes(1);
    expect((h.criarLead.mock.calls[0]?.[2] as Record<string, unknown>).external_id).toBe("conta-9999");
    expect(
      carimbos(),
      "o carimbo tentou trocar a identidade do card que já respondia por outro id",
    ).toHaveLength(0);
    expect(desfecho()).toBe("criado");
    expect(res.status).toBe(200);
  });

  it("card aberto carimbado por OUTRA fonte também não é adotado (#3366)", async () => {
    m.cardAberto = {
      ...CARD_ABERTO,
      external_id: "conta-de-outra-fonte",
      webhook_source_id: "fonte-outra",
    };

    await enviar(ENVIO_DO_TRIAL);

    // Escrever por cima do card de outra fonte seria a fonte A reescrever o
    // card que a B identifica — a mesma pergunta do portão 2 do reenvio.
    expect(h.criarLead).toHaveBeenCalledTimes(1);
    expect(carimbos()).toHaveLength(0);
    expect(desfecho()).toBe("criado");
  });

  it("⭐ coluna AUSENTE (instalação sem a migration): também cria o card como hoje", async () => {
    const semColuna = { ...FONTE } as Record<string, unknown>;
    delete semColuna.reuse_open_lead_on_capture;
    m.fonte = semColuna;

    await enviar(ENVIO_DO_TRIAL);

    expect(leiturasDoCardAberto()).toHaveLength(0);
    expect(carimbos()).toHaveLength(0);
    expect(h.criarLead).toHaveBeenCalledTimes(1);
    expect(desfecho()).toBe("criado");
  });

  it("⭐ contato sem card aberto no funil da fonte: cria o card como hoje", async () => {
    m.cardAberto = null;

    const res = await enviar(ENVIO_DO_TRIAL);

    expect(leiturasDoCardAberto()).toHaveLength(1);
    expect(carimbos()).toHaveLength(0);
    expect(h.criarLead).toHaveBeenCalledTimes(1);
    expect(desfecho()).toBe("criado");
    expect(res.status).toBe(200);
  });

  it("o carimbo é compare-and-set: dois primeiros envios simultâneos não reescrevem o id do vencedor", async () => {
    await enviar(ENVIO_DO_TRIAL);

    const feitos = carimbos();
    expect(feitos).toHaveLength(1);
    expect(
      filtros(feitos[0]!),
      "sem o compare-and-set o segundo envio simultâneo sobrescreveria o id do vencedor — o retry do outro abriria um terceiro card",
    ).toContainEqual(["is", "external_id", null]);
  });
});

describe("as bordas do portão 3 (#3366)", () => {
  it("⭐ envio SEM external_id continua reusando o card aberto que já tem id — o portão é só do envio COM id (#3101)", async () => {
    // O card do contato nasceu de uma integração (tem id), e um formulário sem
    // id chega pela fonte com o reuso ligado. Antes do #3366 ele era reusado;
    // o portão de "um id não adota o card de outro" não tem id a comparar aqui.
    m.cardAberto = { ...CARD_ABERTO, external_id: "conta-3357", webhook_source_id: "fonte-1" };
    const { external_id: _semId, ...semId } = ENVIO_DO_TRIAL;

    const res = await enviar(semId);

    expect(h.criarLead, "o envio sem id abriu um segundo card ao lado do card com id").not.toHaveBeenCalled();
    expect(carimbos()).toHaveLength(0);
    expect(h.atualizarLead.mock.calls[0]?.[2]).toBe(CARD_DA_CONVERSA);
    expect(desfecho()).toBe("atualizado");
    expect(res.status).toBe(200);
  });

  it("envio SEM external_id não reusa o card de OUTRA fonte de webhook", async () => {
    m.cardAberto = { ...CARD_ABERTO, webhook_source_id: "fonte-outra" };
    const { external_id: _semId, ...semId } = ENVIO_DO_TRIAL;

    await enviar(semId);

    expect(h.criarLead).toHaveBeenCalledTimes(1);
    expect(h.atualizarLead).not.toHaveBeenCalled();
    expect(desfecho()).toBe("criado");
  });

  it("envio COM id não adota card de OUTRA fonte nem quando o card ainda não tem id", async () => {
    m.cardAberto = { ...CARD_ABERTO, webhook_source_id: "fonte-outra" };

    await enviar(ENVIO_DO_TRIAL);

    expect(h.criarLead).toHaveBeenCalledTimes(1);
    expect(carimbos()).toHaveLength(0);
    expect(desfecho()).toBe("criado");
  });

  it("⭐ card aberto que já tem ESTE id (o vencedor da corrida carimbou entre as duas leituras) é adotado, não duplicado", async () => {
    // Dois primeiros envios simultâneos do mesmo id: o perdedor leu o id como
    // inédito, e quando foi ler o card aberto o vencedor já o tinha carimbado.
    m.cardAberto = { ...CARD_ABERTO, external_id: "conta-3357", webhook_source_id: "fonte-1" };

    const res = await enviar(ENVIO_DO_TRIAL);

    expect(h.criarLead, "a corrida de dois primeiros envios abriu um segundo card").not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ data: { lead_id: CARD_DA_CONVERSA } });
  });

  it("⭐ segundo envio do mesmo id com \"Atualizar o card existente\" DESLIGADA: sucesso e card intocado (o que o fragmento afirma)", async () => {
    m.porExternalId = { ...CARD_ABERTO, external_id: "conta-3357", webhook_source_id: "fonte-1" };
    // Só "Reaproveitar" ligada — `update_existing_lead_on_capture: false` é o default da FONTE.

    const res = await enviar({ ...ENVIO_DO_TRIAL, evento: "trial_ativado" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { lead_id: CARD_DA_CONVERSA } });
    expect(h.criarLead).not.toHaveBeenCalled();
    expect(h.atualizarLead).not.toHaveBeenCalled();
    expect(h.moverLead).not.toHaveBeenCalled();
    expect(carimbos()).toHaveLength(0);
    expect(leiturasDoCardAberto()).toHaveLength(0);
    expect(desfecho()).toBe("duplicado");
  });
});

/**
 * #3508 — a captação é o caminho que NÃO recusa o valor fora da lista do funil.
 *
 * A régua da opção (`lib/leads/opcao-do-campo-no-servidor`) recusa com 422 na
 * API e no MCP, e grava o texto cru na captação. Quem escolhe entre os dois é a
 * ROTA, por esta opção — e ela tem de ir nas TRÊS chamadas do arquivo (criação,
 * reenvio e atualização do card aberto), senão um dos caminhos vira loop de
 * retry de quem integra.
 *
 * Aqui os handlers são dublês (o arquivo mede o que a ROTA manda); o efeito da
 * opção no banco é medido em `tests/unit/campo-de-selecao-na-api.test.ts`, com
 * os handlers de verdade.
 */
describe("captação passa `manterForaDaLista` nas três escritas (#3508)", () => {
  const ENVIO_COM_OPCAO = { nome: "Joana", telefone: "+553****3302", estado: "sao paulo" };

  it("criação: o valor do formulário chega ao handler, e a opção vai junto", async () => {
    m.fonte = { ...FONTE, reuse_open_lead_on_capture: false };
    m.cardAberto = null;

    await enviar(ENVIO_COM_OPCAO);

    const leadInput = h.criarLead.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(leadInput.custom_fields).toMatchObject({ estado: "sao paulo" });
    expect(
      h.criarLead.mock.calls[0]?.[3],
      "sem a opção, um formulário com valor fora da lista derrubaria a captação inteira",
    ).toEqual({ exigirCamposDaEtapa: false, exigirPadraoDoCampo: false, manterForaDaLista: true });
  });

  it("reenvio de um id já conhecido: a atualização também não recusa", async () => {
    m.porExternalId = { ...CARD_ABERTO, external_id: "conta-3357", webhook_source_id: "fonte-1" };
    m.fonte = { ...FONTE, update_existing_lead_on_capture: true };

    await enviar({ ...ENVIO_COM_OPCAO, external_id: "conta-3357" });

    expect(h.atualizarLead).toHaveBeenCalledTimes(1);
    expect(h.atualizarLead.mock.calls[0]?.[4]).toEqual({ manterForaDaLista: true });
  });

  it("card aberto adotado: a atualização do card leva a mesma opção", async () => {
    await enviar({ ...ENVIO_DO_TRIAL, external_id: "conta-3508", estado: "sao paulo" });

    expect(h.atualizarLead).toHaveBeenCalledTimes(1);
    expect(h.atualizarLead.mock.calls[0]?.[4]).toEqual({ manterForaDaLista: true });
  });
});

/**
 * #4901 — a COMPRA APROVADA do Hotmart move o card aberto do comprador.
 *
 * O aviso 2.0.0 traz o comprador em `data.buyer`, dois níveis abaixo da raiz, e
 * o mapeador genérico só olha chave de topo: até aqui a rota devolvia 400
 * `sem_campo_mapeavel` e a compra não alcançava contato nenhum. O leitor
 * dedicado (`lib/webhooks/hotmart.ts`, com teste próprio) resolve a identidade;
 * este bloco guarda o CAMINHO COMPLETO na rota — a compra casa o contato pelo
 * telefone composto (DDD do `checkout_phone_code`), adota o card aberto do
 * contato no funil (#3101) e o leva para a etapa da fonte, que é a de ganho.
 *
 * O corpo é o MESMO fixture do teste do leitor: se um dos dois mudar sozinho, o
 * outro reprova.
 */
const COMPRA_DO_HOTMART = JSON.parse(
  readFileSync("tests/fixtures/webhooks/hotmart-compra-aprovada.json", "utf8"),
) as Record<string, unknown>;

describe("compra aprovada do Hotmart (#4901)", () => {
  it("⭐ casa o contato pelo telefone do bloco e move o card aberto para a etapa da fonte", async () => {
    // A fonte da loja aponta para a etapa de GANHO do funil: é para ela que a
    // compra aprovada leva o card que a conversa abriu.
    m.fonte = { ...FONTE, default_stage_id: "stage-2" };

    const res = await enviar(COMPRA_DO_HOTMART);

    expect(
      h.criarLead,
      "a compra abriu um SEGUNDO card: o comprador já tinha o card da conversa aberto no funil",
    ).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { lead_id: CARD_DA_CONVERSA } });

    // O contato foi procurado pelo telefone COMPOSTO (`checkout_phone_code` +
    // `checkout_phone`) — sem isso a compra de um comprador brasileiro não casa
    // com o contato que a conversa criou.
    const buscaPorTelefone = h.banco.cadeias.find(
      (c) =>
        c.tabela === "contacts" &&
        operacao(c) === "select" &&
        (valorDoFiltro(c, "in", "phone_number") as unknown[] | undefined)?.includes(
          "+5531999999999",
        ),
    );
    expect(
      buscaPorTelefone,
      "o telefone do bloco `data.buyer` não chegou à busca de contato",
    ).toBeDefined();

    // O dado da compra entra no card que já existe — e o TÍTULO que a equipe
    // deu ao card da conversa fica: o nome do comprador não o substitui.
    expect(h.atualizarLead.mock.calls[0]?.[2]).toBe(CARD_DA_CONVERSA);
    expect(
      (h.atualizarLead.mock.calls[0]?.[3] as Record<string, unknown>).title,
      "a compra aprovada trocou o título do card reaproveitado pelo nome do comprador",
    ).toBeUndefined();
    expect(h.atualizarLead.mock.calls[0]?.[3]).toEqual({
      custom_fields: {
        hotmart_event: "PURCHASE_APPROVED",
        hotmart_transaction: "HP00000000000001",
        hotmart_status: "APPROVED",
        hotmart_produto: "Curso de Exemplo",
        hotmart_oferta: "n82b9jqz",
        hotmart_preco: "150.6",
        hotmart_moeda: "BRL",
      },
    });

    // E o card vai para a etapa de ganho da fonte.
    expect(h.moverLead.mock.calls[0]?.[2]).toBe(CARD_DA_CONVERSA);
    expect(h.moverLead.mock.calls[0]?.[3]).toEqual({ to_stage_id: "stage-2" });
    expect(desfecho()).toBe("atualizado");
  });

  it("⭐ carga sem o bloco `buyer`: recusa limpa (`sem_campo_mapeavel`), sem card e sem erro", async () => {
    const semComprador = JSON.parse(JSON.stringify(COMPRA_DO_HOTMART)) as Record<string, unknown>;
    delete (semComprador.data as Record<string, unknown>).buyer;

    const res = await enviar(semComprador);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { message: "Nenhum campo mapeável (nome/telefone/email)." },
    });
    expect(h.criarLead).not.toHaveBeenCalled();
    expect(h.atualizarLead).not.toHaveBeenCalled();
    const chamadas = h.registrar.mock.calls as unknown as Array<[unknown, { rejectReason?: string }]>;
    expect(chamadas.at(-1)?.[1]?.rejectReason).toBe("sem_campo_mapeavel");
  });

  /** O mesmo aviso, com outro evento e o status que o Hotmart manda junto. */
  const eventoDoHotmart = (evento: string, status: string): Record<string, unknown> => {
    const corpo = JSON.parse(JSON.stringify(COMPRA_DO_HOTMART)) as Record<string, unknown>;
    corpo.event = evento;
    ((corpo.data as Record<string, unknown>).purchase as Record<string, unknown>).status = status;
    return corpo;
  };

  /** Algum INSERT em `contacts` ou `crm_leads` — o que um evento que não é venda não pode fazer. */
  const inserts = () =>
    h.banco.cadeias.filter(
      (c) => (c.tabela === "contacts" || c.tabela === "crm_leads") && operacao(c) === "insert",
    );

  it("⭐ PURCHASE_REFUNDED no card aberto: atualiza só os campos hotmart_*, a etapa não muda", async () => {
    // A fonte aponta para a etapa de ganho: se o reembolso movesse o card, ele
    // iria para `stage-2`.
    m.fonte = { ...FONTE, default_stage_id: "stage-2" };

    const res = await enviar(eventoDoHotmart("PURCHASE_REFUNDED", "REFUNDED"));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { lead_id: CARD_DA_CONVERSA } });
    expect(h.moverLead, "o reembolso moveu o card para a etapa da fonte").not.toHaveBeenCalled();
    expect(h.criarLead).not.toHaveBeenCalled();
    expect(inserts()).toHaveLength(0);
    // Nem o `external_id` da transação é carimbado: senão a compra aprovada da
    // mesma transação cairia no reenvio, que não move etapa.
    expect(carimbos()).toHaveLength(0);
    expect(h.atualizarLead).toHaveBeenCalledTimes(1);
    expect(h.atualizarLead.mock.calls[0]?.[2]).toBe(CARD_DA_CONVERSA);
    // Sem título: só os campos da compra.
    expect(h.atualizarLead.mock.calls[0]?.[3]).toEqual({
      custom_fields: {
        hotmart_event: "PURCHASE_REFUNDED",
        hotmart_transaction: "HP00000000000001",
        hotmart_status: "REFUNDED",
        hotmart_produto: "Curso de Exemplo",
        hotmart_oferta: "n82b9jqz",
        hotmart_preco: "150.6",
        hotmart_moeda: "BRL",
      },
    });
    expect(desfecho()).toBe("atualizado");
  });

  it("⭐ PURCHASE_REFUNDED da transação já carimbada (reenvio): só o status muda, a etapa não", async () => {
    m.fonte = { ...FONTE, update_existing_lead_on_capture: true, default_stage_id: "stage-1" };
    m.porExternalId = {
      id: "lead-da-compra",
      contact_id: "contato-1",
      title: "Nome Antigo",
      custom_fields: { hotmart_event: "PURCHASE_APPROVED", hotmart_status: "APPROVED" },
      pipeline_id: "pipe-1",
      stage_id: "stage-2",
      source: "webhook",
      webhook_source_id: "fonte-1",
      external_id: "hotmart:HP00000000000001",
    };

    const res = await enviar(eventoDoHotmart("PURCHASE_REFUNDED", "REFUNDED"));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { lead_id: "lead-da-compra" } });
    expect(h.moverLead).not.toHaveBeenCalled();
    expect(h.criarLead).not.toHaveBeenCalled();
    const patch = h.atualizarLead.mock.calls[0]?.[3] as Record<string, unknown>;
    expect(patch.title, "o reembolso reescreveu o título do card").toBeUndefined();
    expect(patch.custom_fields).toMatchObject({
      hotmart_event: "PURCHASE_REFUNDED",
      hotmart_status: "REFUNDED",
    });
  });

  it("⭐ PURCHASE_OUT_OF_SHOPPING_CART sem card aberto: nenhum card, nenhum contato, recusa legível com 200", async () => {
    m.cardAberto = null;
    m.contato = null;

    const res = await enviar(eventoDoHotmart("PURCHASE_OUT_OF_SHOPPING_CART", "OUT_OF_SHOPPING_CART"));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { lead_id: null } });
    expect(h.criarLead, "carrinho abandonado criou card").not.toHaveBeenCalled();
    expect(h.atualizarLead).not.toHaveBeenCalled();
    expect(h.moverLead).not.toHaveBeenCalled();
    expect(inserts(), "carrinho abandonado criou contato").toHaveLength(0);
    const chamadas = h.registrar.mock.calls as unknown as Array<
      [unknown, { outcome?: string; rejectReason?: string }]
    >;
    expect(chamadas.at(-1)?.[1]).toMatchObject({
      outcome: "recusado",
      rejectReason: "hotmart_evento_sem_card",
    });
  });

  it("⭐ PURCHASE_COMPLETE da transação já carimbada no card reaproveitado: o título que a equipe deu fica", async () => {
    m.fonte = { ...FONTE, update_existing_lead_on_capture: true, default_stage_id: "stage-1" };
    m.porExternalId = {
      id: "lead-da-compra",
      contact_id: "contato-1",
      title: "Curso da Joana",
      custom_fields: { hotmart_event: "PURCHASE_APPROVED", hotmart_status: "APPROVED" },
      pipeline_id: "pipe-1",
      stage_id: "stage-2",
      source: "webhook",
      webhook_source_id: "fonte-1",
      external_id: "hotmart:HP00000000000001",
    };

    const res = await enviar(eventoDoHotmart("PURCHASE_COMPLETE", "COMPLETE"));

    expect(res.status).toBe(200);
    const patch = h.atualizarLead.mock.calls[0]?.[3] as Record<string, unknown>;
    expect(patch.title, "o reenvio da compra trocou o título do card pelo nome do comprador").toBeUndefined();
    expect(patch.custom_fields).toMatchObject({ hotmart_event: "PURCHASE_COMPLETE" });
  });

  it("PURCHASE_COMPLETE continua movendo o card, como a compra aprovada", async () => {
    m.fonte = { ...FONTE, default_stage_id: "stage-2" };

    await enviar(eventoDoHotmart("PURCHASE_COMPLETE", "COMPLETE"));

    expect(h.moverLead.mock.calls[0]?.[3]).toEqual({ to_stage_id: "stage-2" });
  });

  it("⭐ compra aprovada SEM card aberto (Hotmart ligado direto): o card novo nasce com o nome do comprador", async () => {
    // Ligado direto, o Hotmart não assina o envio, e a fonte não reaproveita
    // card: a compra abre um card novo na etapa da fonte. O nome mora em
    // `data.buyer.name`, dois níveis abaixo da raiz — sem o leitor dedicado, o
    // card nasceria com o telefone no lugar do nome.
    m.fonte = { ...FONTE, reuse_open_lead_on_capture: false };
    m.cardAberto = null;

    const res = await enviar(COMPRA_DO_HOTMART);

    expect(res.status).toBe(200);
    expect(h.atualizarLead).not.toHaveBeenCalled();
    const leadInput = h.criarLead.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(leadInput.title, "o card novo da compra não recebeu o nome do comprador").toBe(
      "Comprador De Teste",
    );
    expect(leadInput.external_id).toBe("hotmart:HP00000000000001");
    expect(leadInput.custom_fields).toMatchObject({ hotmart_event: "PURCHASE_APPROVED" });
  });

  it("o leitor do Hotmart não rouba a carga plana do caminho genérico", async () => {
    m.fonte = { ...FONTE, reuse_open_lead_on_capture: false };
    m.cardAberto = null;

    await enviar({ nome: "Joana", telefone: "+553****3302", evento: "trial_iniciado" });

    const leadInput = h.criarLead.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(leadInput.title).toBe("Joana");
    expect(leadInput.external_id).toBeUndefined();
    expect(leadInput.custom_fields).toEqual({ evento: "trial_iniciado" });
  });
});

describe("captação carimba atribuição de anúncio no negócio criado", () => {
  it("webhook com gclid grava ad_platform e ad_source_id em source_metadata do lead", async () => {
    m.fonte = { ...FONTE, reuse_open_lead_on_capture: false };
    m.cardAberto = null;

    await enviar({
      nome: "Erick",
      telefone: "+5518999990001",
      gclid: "Cj0KCQiA_test_gclid",
      utm_source: "",
    });

    const leadInput = h.criarLead.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(leadInput.source_metadata).toMatchObject({
      ad_platform: "google_ads",
      ad_source_id: "Cj0KCQiA_test_gclid",
      webhook_source_id: "fonte-1",
    });
  });
});

/**
 * #6607 — o formulário do site, entrando pela rota genérica
 * (`/api/v1/webhooks/in/[token]`), não tinha como registrar a resposta da
 * pessoa sobre ser contatada: diferente do Respondi, o webhook genérico não
 * pergunta nada e só gravava o que o formulário mandava em `custom_fields`.
 *
 * A fonte passa a declarar QUAL campo do formulário traz a resposta
 * (`field_map.consent`, lista de nomes de campo como `name`/`phone`/`email`).
 * As duas respostas não pesam igual:
 *
 * - o "não" grava a recusa (`declined_at`) de qualquer fonte;
 * - o "sim" grava a concessão (`granted_at`) só de fonte com assinatura
 *   conferida, a régua da autorização de IA; de fonte sem assinatura, nada;
 * - no contato que já existia, só `marketing` muda, e um "sim" não desfaz uma
 *   recusa de marketing já registrada.
 *
 * Campo ausente ou `field_map.consent` não declarado continuam sem afirmar
 * NADA — a coluna `contacts.consent` fica como está.
 */
describe("consentimento do formulário na entrada genérica (#6607)", () => {
  const SEGREDO = "segredo-da-fonte-6607";
  const ENVIO_COM_RESPOSTA = {
    nome: "Joana",
    telefone: "11998765432",
    autorizacao: true,
  };
  const FONTE_COM_CONSENTIMENTO = {
    ...FONTE,
    field_map: { consent: ["autorizacao"] },
    reuse_open_lead_on_capture: false,
  };
  /** A mesma fonte, com segredo: o envio chega assinado. */
  const FONTE_ASSINADA = { ...FONTE_COM_CONSENTIMENTO, secret_encrypted: "cifrado" };

  /** As escritas em `contacts` do caso (o INSERT do contato novo ou o UPDATE). */
  const escritasDoContato = () =>
    h.banco.cadeias.filter((c) => c.tabela === "contacts" && operacao(c) !== "select");
  const payloadDaEscrita = (c: Cadeia) =>
    argumentos(c, operacao(c))?.[0] as Record<string, unknown> | undefined;
  /** Os UPDATE de `contacts` que regravam o consentimento. */
  const regravacoes = () =>
    escritasDoContato().filter(
      (c) => operacao(c) === "update" && !!payloadDaEscrita(c) && "consent" in payloadDaEscrita(c)!,
    );

  /** Mundo de contato inédito: o caminho em que o contato NASCE neste envio. */
  function contatoInedito(fonte: Record<string, unknown> = FONTE_ASSINADA) {
    m.fonte = { ...fonte };
    m.contato = null;
    m.cardAberto = null;
  }

  interface ConsentGravado {
    marketing?: { granted_at?: unknown; declined_at?: unknown; source?: unknown; version?: unknown };
    [finalidade: string]: unknown;
  }

  it("⭐ campo indicado verdadeiro, de fonte assinada, grava a concessão no contato novo", async () => {
    contatoInedito();

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    const escritas = escritasDoContato();
    expect(escritas).toHaveLength(1);
    expect(operacao(escritas[0]!)).toBe("insert");
    const consent = payloadDaEscrita(escritas[0]!)?.consent as ConsentGravado | undefined;
    expect(consent?.marketing?.source).toBe("webhook:inbound");
    expect(consent?.marketing?.version).toBeNull();
    expect(typeof consent?.marketing?.granted_at).toBe("string");
    expect(Number.isNaN(Date.parse(String(consent?.marketing?.granted_at)))).toBe(false);
    expect(consent?.marketing?.declined_at).toBeUndefined();
  });

  it("⭐ campo indicado verdadeiro, de fonte SEM assinatura, não grava a concessão", async () => {
    contatoInedito(FONTE_COM_CONSENTIMENTO);

    const res = await enviar(ENVIO_COM_RESPOSTA);

    expect(res.status).toBe(200);
    const escritas = escritasDoContato();
    expect(escritas).toHaveLength(1);
    expect(payloadDaEscrita(escritas[0]!)).not.toHaveProperty("consent");
  });

  it.each([
    ["false booleano", false],
    ['"não"', "Não"],
    ['"nao aceito"', "nao aceito"],
    ['"0"', "0"],
  ])("⭐ campo indicado negativo (%s) grava a recusa, mesmo de fonte sem assinatura", async (_rotulo, valor) => {
    contatoInedito(FONTE_COM_CONSENTIMENTO);

    const res = await enviar({ ...ENVIO_COM_RESPOSTA, autorizacao: valor });

    expect(res.status).toBe(200);
    const escritas = escritasDoContato();
    expect(escritas).toHaveLength(1);
    const consent = payloadDaEscrita(escritas[0]!)?.consent as ConsentGravado | undefined;
    expect(consent?.marketing?.granted_at).toBeNull();
    expect(typeof consent?.marketing?.declined_at).toBe("string");
    expect(consent?.marketing?.source).toBe("webhook:inbound");
  });

  it("⭐ campo indicado ausente não afirma nada", async () => {
    contatoInedito();
    const { autorizacao: _semResposta, ...semCampo } = ENVIO_COM_RESPOSTA;

    const res = await enviar(semCampo, SEGREDO);

    expect(res.status).toBe(200);
    const escritas = escritasDoContato();
    expect(escritas).toHaveLength(1);
    expect(payloadDaEscrita(escritas[0]!)).not.toHaveProperty("consent");
  });

  it("⭐ sem field_map.consent o comportamento de hoje não muda", async () => {
    contatoInedito({ ...FONTE_ASSINADA, field_map: {} });

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    const escritas = escritasDoContato();
    expect(escritas).toHaveLength(1);
    expect(payloadDaEscrita(escritas[0]!)).not.toHaveProperty("consent");
  });

  it("⭐ contato que já existia recebe a concessão, e só `marketing` muda", async () => {
    m.fonte = { ...FONTE_ASSINADA };
    m.contato = {
      ...CONTATO,
      consent: {
        marketing: { granted_at: null, source: null, version: null },
        profiling: { granted: false },
        legitimate_interest: { ref: "lia-1" },
      },
    };

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(1);
    const consent = payloadDaEscrita(regravacoes()[0]!)?.consent as ConsentGravado | undefined;
    expect(consent?.marketing?.source).toBe("webhook:inbound");
    expect(typeof consent?.marketing?.granted_at).toBe("string");
    expect(consent?.profiling).toEqual({ granted: false });
    expect(consent?.legitimate_interest).toEqual({ ref: "lia-1" });
    expect(consent).not.toHaveProperty("transactional");
  });

  it.each([
    ["declined_at", { granted_at: null, declined_at: "2026-12-01T12:00:00Z", source: "webhook:inbound" }],
    ["granted: false (a ficha)", { granted: false }],
  ])("⭐ um \"sim\" assinado não desfaz a recusa de marketing já registrada (%s)", async (_rotulo, recusa) => {
    m.fonte = { ...FONTE_ASSINADA };
    m.contato = { ...CONTATO, consent: { marketing: recusa } };

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(0);
  });

  it("⭐ um \"não\" depois de um \"sim\" passa o contato que já existia a recusado", async () => {
    m.fonte = { ...FONTE_COM_CONSENTIMENTO };
    m.contato = {
      ...CONTATO,
      consent: { marketing: { granted_at: "2026-12-01T12:00:00Z", source: "webhook:inbound", version: null } },
    };

    const res = await enviar({ ...ENVIO_COM_RESPOSTA, autorizacao: "não" });

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(1);
    const consent = payloadDaEscrita(regravacoes()[0]!)?.consent as ConsentGravado | undefined;
    expect(consent?.marketing?.granted_at).toBeNull();
    expect(typeof consent?.marketing?.declined_at).toBe("string");
  });

  it("⭐ contato que já existia, com \"sim\" de fonte SEM assinatura, não regrava nada", async () => {
    m.fonte = { ...FONTE_COM_CONSENTIMENTO };
    m.contato = { ...CONTATO, consent: { marketing: { granted_at: null, source: null, version: null } } };

    const res = await enviar(ENVIO_COM_RESPOSTA);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(0);
  });

  it("⭐ a regravação só passa se o contato não mudou desde a leitura (`updated_at`)", async () => {
    m.fonte = { ...FONTE_ASSINADA };
    m.contato = {
      ...CONTATO,
      consent: { marketing: { granted_at: null, source: null, version: null } },
      updated_at: "2026-12-28T12:00:00.000001+00:00",
    };

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(1);
    expect(valorDoFiltro(regravacoes()[0]!, "eq", "updated_at")).toBe("2026-12-28T12:00:00.000001+00:00");
  });

  it("⭐ recusa gravada por um envio simultâneo, entre a leitura e a escrita, não é sobrescrita pelo \"sim\"", async () => {
    m.fonte = { ...FONTE_ASSINADA };
    m.contato = { ...CONTATO, consent: { marketing: { granted_at: null, source: null, version: null } } };
    m.mudancaNoMeio = { marketing: { granted_at: null, declined_at: "2026-12-28T12:00:01Z", source: "webhook:inbound" } };

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    // A única tentativa de escrita não casou linha; relida, a recusa manda.
    expect(regravacoes()).toHaveLength(1);
    expect(
      vi.mocked(audit).mock.calls.filter(([entrada]) => entrada.action === "lgpd.consent_changed"),
    ).toHaveLength(0);
  });

  it("⭐ outra chave gravada no meio por um envio simultâneo é relida e mantida na regravação", async () => {
    m.fonte = { ...FONTE_ASSINADA };
    m.contato = { ...CONTATO, consent: { marketing: { granted_at: null, source: null, version: null } } };
    m.mudancaNoMeio = {
      marketing: { granted_at: null, source: null, version: null },
      automated_service: { declined_at: "2026-12-28T12:00:01Z", source: "formulario:teste" },
    };

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(2);
    const consent = payloadDaEscrita(regravacoes()[1]!)?.consent as ConsentGravado | undefined;
    expect(typeof consent?.marketing?.granted_at).toBe("string");
    expect(consent?.automated_service).toEqual({ declined_at: "2026-12-28T12:00:01Z", source: "formulario:teste" });
    expect(valorDoFiltro(regravacoes()[1]!, "eq", "updated_at")).toBe("2026-12-28T12:00:01.000001+00:00");
  });

  it("⭐ contato que some antes da leitura não é regravado, e o aviso diz que ele não foi encontrado", async () => {
    m.fonte = { ...FONTE_ASSINADA };
    m.contato = { ...CONTATO, consent: { marketing: { granted_at: null, source: null, version: null } } };
    m.contatoSumiuNaLeitura = true;
    const aviso = vi.spyOn(logger, "warn");

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(0);
    const mensagens = aviso.mock.calls.map(([mensagem]) => String(mensagem));
    expect(mensagens.some((t) => t.includes("não foi encontrado"))).toBe(true);
    expect(mensagens.some((t) => t.includes("mudou a cada tentativa"))).toBe(false);
    aviso.mockRestore();
  });

  /** As linhas `lgpd.consent_changed` que a rota mandou para a auditoria. */
  const auditoriasDeConsentimento = () =>
    vi
      .mocked(audit)
      .mock.calls.map(([entrada]) => entrada)
      .filter((entrada) => entrada.action === "lgpd.consent_changed");

  it("⭐ a recusa gravada no contato novo fica na auditoria, sem dado pessoal", async () => {
    contatoInedito(FONTE_COM_CONSENTIMENTO);

    const res = await enviar({ ...ENVIO_COM_RESPOSTA, autorizacao: "não" });

    expect(res.status).toBe(200);
    const linhas = auditoriasDeConsentimento();
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      organizationId: ORG,
      resourceType: "contact",
      resourceId: "contato-novo",
      bypassedRls: true,
      metadata: {
        contact_id: "contato-novo",
        finalidade: "marketing",
        consentimento: "recusado",
        origem: "webhook:inbound",
        webhook_source_id: FONTE.id,
        contato_novo: true,
      },
    });
    expect(JSON.stringify(linhas[0])).not.toContain(ENVIO_COM_RESPOSTA.telefone);
    expect(JSON.stringify(linhas[0])).not.toContain(ENVIO_COM_RESPOSTA.nome);
  });

  it("⭐ a concessão regravada no contato que já existia fica na auditoria", async () => {
    m.fonte = { ...FONTE_ASSINADA };
    m.contato = { ...CONTATO, consent: { marketing: { granted_at: null, source: null, version: null } } };

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(1);
    const linhas = auditoriasDeConsentimento();
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.resourceId).toBe(CONTATO.id);
    expect(linhas[0]?.metadata).toMatchObject({ consentimento: "concedido", contato_novo: false });
  });

  it("⭐ envio que não grava consentimento não deixa linha de auditoria", async () => {
    m.fonte = { ...FONTE_ASSINADA };
    m.contato = { ...CONTATO, consent: { marketing: { granted: false } } };

    const res = await enviar(ENVIO_COM_RESPOSTA, SEGREDO);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(0);
    expect(auditoriasDeConsentimento()).toHaveLength(0);
  });

  it("⭐ a recusa da entrada genérica deixa a atividade consent_declined no negócio", async () => {
    contatoInedito(FONTE_COM_CONSENTIMENTO);

    const res = await enviar({ ...ENVIO_COM_RESPOSTA, autorizacao: false });

    expect(res.status).toBe(200);
    const atividades = h.banco.cadeias
      .filter((c) => c.tabela === "crm_lead_activities" && operacao(c) === "insert")
      .map((c) => argumentos(c, "insert")?.[0] as Record<string, unknown> | undefined);
    expect(atividades.filter((linha) => linha?.type === "consent_declined")).toHaveLength(1);
  });
});

/**
 * #6607 — o envelope no formato Respondi chega pela MESMA entrada genérica e
 * segue a mesma régua: a recusa grava de qualquer fonte, a concessão só de
 * fonte com assinatura, e um "sim" não desfaz uma recusa de marketing já
 * registrada.
 */
describe("consentimento do envelope Respondi na entrada genérica (#6607)", () => {
  const SEGREDO = "segredo-da-fonte-6607";
  const ENVELOPE_RESPONDI = JSON.parse(
    readFileSync("tests/fixtures/webhooks/respondi-imobiliario.json", "utf8"),
  ) as Record<string, unknown>;
  const FONTE_RESPONDI = { ...FONTE, reuse_open_lead_on_capture: false };
  const FONTE_RESPONDI_ASSINADA = { ...FONTE_RESPONDI, secret_encrypted: "cifrado" };
  const RECUSA_DE_MARKETING = {
    marketing: { granted_at: null, declined_at: "2026-12-01T12:00:00Z", source: "webhook:respondi", version: null },
  };

  const escritasDoContato = () =>
    h.banco.cadeias.filter((c) => c.tabela === "contacts" && operacao(c) !== "select");
  const payloadDaEscrita = (c: Cadeia) =>
    argumentos(c, operacao(c))?.[0] as Record<string, unknown> | undefined;
  const regravacoes = () =>
    escritasDoContato().filter(
      (c) => operacao(c) === "update" && !!payloadDaEscrita(c) && "consent" in payloadDaEscrita(c)!,
    );

  it("⭐ \"sim\" de fonte SEM assinatura não grava a concessão no contato novo", async () => {
    m.fonte = { ...FONTE_RESPONDI };
    m.contato = null;
    m.cardAberto = null;

    const res = await enviar(ENVELOPE_RESPONDI);

    expect(res.status).toBe(200);
    const escritas = escritasDoContato();
    expect(escritas.filter((c) => operacao(c) === "insert")).toHaveLength(1);
    // Nenhuma escrita em `contacts` (o INSERT e o que mais o envelope grava no
    // contato) leva `consent`.
    for (const escrita of escritas) expect(payloadDaEscrita(escrita)).not.toHaveProperty("consent");
  });

  it("⭐ \"sim\" de fonte SEM assinatura não regrava o contato que já existia, nem apaga a recusa dele", async () => {
    m.fonte = { ...FONTE_RESPONDI };
    m.contato = { ...CONTATO, consent: RECUSA_DE_MARKETING };

    const res = await enviar(ENVELOPE_RESPONDI);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(0);
  });

  it("⭐ \"sim\" de fonte assinada não desfaz a recusa de marketing já registrada", async () => {
    m.fonte = { ...FONTE_RESPONDI_ASSINADA };
    m.contato = { ...CONTATO, consent: RECUSA_DE_MARKETING };

    const res = await enviar(ENVELOPE_RESPONDI, SEGREDO);

    expect(res.status).toBe(200);
    expect(regravacoes()).toHaveLength(0);
  });

  /** Os UPDATE de `contacts` que autorizam o contato para a IA. */
  const autorizacoesDeIA = () =>
    escritasDoContato().filter(
      (c) => operacao(c) === "update" && !!payloadDaEscrita(c) && "ai_authorized_at" in payloadDaEscrita(c)!,
    );

  it("⭐ envelope de fonte SEM assinatura não autoriza o contato para a IA", async () => {
    m.fonte = { ...FONTE_RESPONDI };

    const res = await enviar(ENVELOPE_RESPONDI);

    expect(res.status).toBe(200);
    expect(autorizacoesDeIA()).toHaveLength(0);
  });

  it("CONTROLE: envelope de fonte assinada autoriza o contato para a IA", async () => {
    m.fonte = { ...FONTE_RESPONDI_ASSINADA };

    const res = await enviar(ENVELOPE_RESPONDI, SEGREDO);

    expect(res.status).toBe(200);
    expect(autorizacoesDeIA()).toHaveLength(1);
  });

  it("⭐ envelope assinado não autoriza para a IA quem recusou o atendimento automatizado", async () => {
    m.fonte = { ...FONTE_RESPONDI_ASSINADA };
    m.contato = {
      ...CONTATO,
      consent: { automated_service: { declined_at: "2026-12-01T12:00:00Z", source: "formulario:teste" } },
    };

    const res = await enviar(ENVELOPE_RESPONDI, SEGREDO);

    expect(res.status).toBe(200);
    expect(autorizacoesDeIA()).toHaveLength(0);
  });

  it("CONTROLE: \"sim\" de fonte assinada grava a concessão no contato novo", async () => {
    m.fonte = { ...FONTE_RESPONDI_ASSINADA };
    m.contato = null;
    m.cardAberto = null;

    const res = await enviar(ENVELOPE_RESPONDI, SEGREDO);

    expect(res.status).toBe(200);
    const insert = escritasDoContato().find((c) => operacao(c) === "insert");
    const consent = payloadDaEscrita(insert!)?.consent as
      | { marketing?: { granted_at?: unknown; source?: unknown } }
      | undefined;
    expect(typeof consent?.marketing?.granted_at).toBe("string");
    expect(consent?.marketing?.source).toBe("webhook:respondi");
  });
});
