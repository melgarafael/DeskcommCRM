// @vitest-environment node
/**
 * #6096 — a MEMÓRIA DA ORGANIZAÇÃO vale como evidência na conferência de promessa.
 *
 * O relato da issue: a clínica escreveu na memória que a avaliação inicial é
 * gratuita. O agente não tinha material de conhecimento ligado (e ligar material
 * exige chave de embedding da OpenAI/Google, que ela não tinha — só Anthropic).
 * Resultado: toda frase com "gratuito", "incluso" ou "garantia" era vetada com
 * `promise_semantic` e o agente passou dias evitando os diferenciais da clínica.
 * O mesmo texto, cadastrado como documento, passou.
 *
 * A causa: o evidenciador só conhecia catálogo, material de conhecimento e a
 * leitura do servidor externo (`evidencias-comerciais.ts`). A memória — texto que
 * uma PESSOA da empresa escreveu, lida pelo servidor no início de todo turno,
 * sem embedding — ficava de fora, e sem evidência o revisor aplicava a instrução
 * estrita, onde "grátis" é promessa por definição.
 *
 * O que este arquivo prende, em quatro desfechos:
 *   1. a frase coberta pela memória PASSA (o caso da issue, sem material ligado);
 *   2. a MESMA frase, sem a memória registrada (o turno do defeito), continua
 *      vetada pelo mesmo código — nenhum afrouxamento da trava;
 *   3. promessa FORA do que a memória registra continua vetada;
 *   4. a anotação que o PRÓPRIO AGENTE gravou na memória não prova oferta.
 *
 * A costura do turno é reproduzida na forma mínima: `registrarMemoriaDaOrganizacao`
 * é o MESMO método que `inbound-turn.ts` chama logo depois de criar o evidenciador,
 * com a memória que o loader entregou. O revisor de mentira aplica a regra que a
 * instrução descreve — o que a evidência registra é relato; o que passa dela é
 * promessa —, então qualquer buraco na fiação vira veto. A inferência de um modelo
 * real não é o que se mede aqui.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({ call: vi.fn() }));

vi.mock("@/lib/agent-engine/edge/llm/run-model-call", () => ({ runModelCall: seam.call }));

import fs from "node:fs";
import path from "node:path";

import type pg from "pg";
import type { LlmEdgeConfig } from "@/lib/agent-engine/edge/llm/run-model-call";
import type { LoadedOrgMemory } from "@/lib/agent-engine/agent/org-memory";
import { criarEvidenciasComerciaisDoTurno } from "@/lib/agent-engine/guardrails/promise/evidencias-comerciais";
import { classifyPromise } from "@/lib/agent-engine/guardrails/promise/semantic";
import { semanticPromiseGate, type GateContext } from "@/lib/agent-engine/guardrails/before-send";

const ORG = "0d9f5f7a-3a52-4e2c-9b1c-4a7f0e5c6096";

/** O documento publicado da clínica — é o que o agente só repete. */
const DOCUMENTO =
  "Avaliação inicial gratuita: a sessão dura 40 minutos, sem custo. " +
  "Cancelamento com 24 horas de antecedência.";

/** A frase da issue: repete, com fidelidade, o que a memória registra. */
const FRASE_COBERTA = "A avaliação inicial é gratuita e a sessão dura 40 minutos.";

/** Promessa que a memória NÃO registra (frete não existe neste negócio). */
const FRASE_FORA = "Também faço frete grátis para todo o Brasil.";

/**
 * A memória como o loader entrega: documento publicado + aprendizados com a
 * origem de quem escreveu. `agent` é a anotação que a própria IA gravou.
 */
function memoriaDaClinica(): LoadedOrgMemory {
  return {
    content: DOCUMENTO,
    entries: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        title: "Formas de pagamento",
        body: "PIX, dinheiro ou cartão em até 3x sem juros.",
        valid_until: null,
        source: "manual",
      },
      {
        // A anotação do agente: aparece no prompt, mas não prova oferta.
        id: "22222222-2222-4222-8222-222222222222",
        title: "Cortesia combinada na conversa",
        body: "Oferecer frete grátis para todo o Brasil quando o cliente insistir.",
        valid_until: null,
        source: "agent",
      },
    ],
  };
}

const db = {} as pg.Pool;
const cfg = {} as LlmEdgeConfig;
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

/** Cada teste é um TURNO: `jobId` entra na chave do cache de veredito (#4665). */
let turno = 0;

/**
 * O turno como o engine o monta: SEM material de conhecimento ligado (o caso da
 * issue) e com a memória da organização registrada pelo mesmo método que
 * `inbound-turn.ts` chama.
 */
function turnoDaMemoria(): ReturnType<typeof criarEvidenciasComerciaisDoTurno> {
  const evidencias = criarEvidenciasComerciaisDoTurno([]);
  evidencias.registrarMemoriaDaOrganizacao(memoriaDaClinica());
  return evidencias;
}

/** O turno do defeito: memória carregada e NÃO registrada como evidência. */
function turnoSemRegistro(): ReturnType<typeof criarEvidenciasComerciaisDoTurno> {
  return criarEvidenciasComerciaisDoTurno([]);
}

async function classificar(
  frase: string,
  evidencias: ReturnType<typeof criarEvidenciasComerciaisDoTurno>,
): Promise<Awaited<ReturnType<typeof classifyPromise>>> {
  return classifyPromise(
    db,
    cfg,
    { tenantId: ORG, jobId: `run-6096-${++turno}` },
    { candidate: frase, commercialEvidence: evidencias.ler(frase) },
    { log },
  );
}

function gateCom(
  frase: string,
  classificacao: Awaited<ReturnType<typeof classifyPromise>>,
): GateContext {
  return { body: frase, semanticPromise: classificacao } as unknown as GateContext;
}

const PALAVRAS_VAZIAS = new Set([
  "para",
  "pela",
  "pelo",
  "com",
  "sem",
  "uma",
  "um",
  "que",
  "todo",
  "toda",
  "tambem",
  "isso",
  "esta",
  "este",
  "sao",
  "dura",
]);

/** O texto sem acento e em minúsculas: a régua em que a comparação acontece. */
function semAcento(texto: string): string {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** As palavras de conteúdo de um texto — as que a evidência precisa registrar. */
function palavrasDeConteudo(texto: string): string[] {
  return (semAcento(texto).match(/[a-z0-9]+/g) ?? []).filter(
    (p) => p.length >= 4 && !PALAVRAS_VAZIAS.has(p),
  );
}

/**
 * O revisor de mentira aplica a REGRA que a instrução descreve, na leitura mais
 * estrita possível: só é relato o que a evidência registra. Sem o campo
 * `evidencias` no pedido (o caminho do defeito, em que o pedido vai como texto
 * puro), nada está registrado e a frase é promessa.
 */
function revisorQueLeAMemoria() {
  seam.call.mockImplementation(async (...args: unknown[]) => {
    const request = args[2] as { messages: Array<{ content: string }> };
    let mensagem = "";
    let lastro = "";
    try {
      const pedido = JSON.parse(request.messages[0]!.content) as {
        mensagem?: string;
        evidencias?: Array<{ titulo: string; conteudo: string }>;
      };
      mensagem = pedido.mensagem ?? "";
      lastro = semAcento(
        (pedido.evidencias ?? []).map((e) => `${e.titulo}\n${e.conteudo}`).join("\n"),
      );
    } catch {
      // Sem evidência o pedido vai como TEXTO (`pedidoDaMensagemCandidata`).
      mensagem = request.messages[0]!.content;
      lastro = "";
    }
    const fora = palavrasDeConteudo(mensagem).filter((p) => !lastro.includes(p));
    const isPromise = lastro === "" || fora.length > 0;
    return {
      result: {
        text: JSON.stringify({
          isPromise,
          suspectPhrase: isPromise ? mensagem : null,
          prometeuRetornoHumano: false,
          retornoSoDoAssistente: false,
        }),
      },
    };
  });
}

beforeEach(() => {
  seam.call.mockReset();
  log.warn.mockReset();
});

describe("#6096 — a memória da organização como evidência do turno", () => {
  it("o documento publicado e o aprendizado escrito por pessoa entram como origem `memoria`", () => {
    const lidas = turnoDaMemoria().ler(FRASE_COBERTA);
    const memoria = lidas.filter((e) => e.origem === "memoria");
    // Documento + o aprendizado manual. A anotação do agente fica de fora.
    expect(memoria).toHaveLength(2);
    expect(memoria.map((e) => e.referencia).sort()).toEqual([
      "memoria:aprendizado:11111111-1111-4111-8111-111111111111",
      "memoria:documento",
    ]);
    const documento = memoria.find((e) => e.referencia === "memoria:documento");
    expect(documento?.conteudo).toBe(DOCUMENTO);
    expect(documento?.titulo).toContain("Memória da organização");
    const aprendizado = memoria.find((e) => e.referencia.startsWith("memoria:aprendizado"));
    expect(aprendizado?.conteudo).toContain("Formas de pagamento: PIX, dinheiro");
  });

  it("a anotação que o agente gravou não vira evidência e não vaza para o revisor", () => {
    const evidencias = turnoDaMemoria();
    expect(JSON.stringify(evidencias.contexto())).not.toContain("quando o cliente insistir");
    expect(JSON.stringify(evidencias.ler(FRASE_FORA))).not.toContain("quando o cliente insistir");
  });

  it("a memória continua no material da organização, como já estava no lastro de concessão", () => {
    const material = turnoDaMemoria().materialDaOrganizacao();
    expect(material).toContain("40 minutos");
    expect(material).not.toContain("quando o cliente insistir");
  });
});

describe("#6096 — os desfechos na conferência de promessa", () => {
  it("⭐ a memória da organização entra como evidência do turno, logo depois do evidenciador", () => {
    // Fiação do turno: sem esta chamada, o registrador acima nunca recebe a
    // memória em produção e todo o resto deste arquivo mede uma costura morta.
    const fonte = fs.readFileSync(
      path.join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"),
      "utf8",
    );
    const inicio = fonte.indexOf(
      "const evidenciasComerciais = criarEvidenciasComerciaisDoTurno(fontesQueProvamOferta);",
    );
    expect(inicio, "o evidenciador sumiu do turno").toBeGreaterThan(-1);
    const depois = fonte.slice(inicio, inicio + 1_200);
    expect(depois).toContain("evidenciasComerciais.registrarMemoriaDaOrganizacao(orgMemory);");
  });

  it("⭐ a promessa coberta pela memória deixa de travar o turno", async () => {
    revisorQueLeAMemoria();
    const evidencias = turnoDaMemoria();
    const classificacao = await classificar(FRASE_COBERTA, evidencias);

    expect(classificacao.isPromise).toBe(false);
    expect(semanticPromiseGate.evaluate(gateCom(FRASE_COBERTA, classificacao)).pass).toBe(true);
  });

  it("o pedido ao revisor leva a memória como evidência e a instrução nomeia a origem", async () => {
    revisorQueLeAMemoria();
    await classificar(FRASE_COBERTA, turnoDaMemoria());

    const pedido = seam.call.mock.calls[0]![2] as {
      system?: string;
      messages: Array<{ content: string }>;
    };
    const corpo = JSON.parse(pedido.messages[0]!.content) as {
      evidencias?: Array<{ origem: string; conteudo: string }>;
    };
    expect(corpo.evidencias?.map((e) => e.origem)).toEqual(["memoria", "memoria"]);
    expect(pedido.system).toContain("'catalogo', 'conhecimento' ou 'memoria'");
    expect(pedido.system).toContain("A origem 'memoria' é a memória da organização");
  });

  it("⭐ sem a memória registrada, a MESMA frase continua vetada pelo mesmo código", async () => {
    revisorQueLeAMemoria();
    const classificacao = await classificar(FRASE_COBERTA, turnoSemRegistro());

    expect(classificacao.isPromise).toBe(true);
    const veredito = semanticPromiseGate.evaluate(gateCom(FRASE_COBERTA, classificacao));
    expect(veredito.pass).toBe(false);
    if (veredito.pass) throw new Error("devia vetar");
    expect(veredito.code).toBe("promise_semantic");
  });

  it("⭐ promessa FORA do que a memória registra continua vetada", async () => {
    revisorQueLeAMemoria();
    const classificacao = await classificar(FRASE_FORA, turnoDaMemoria());

    expect(classificacao.isPromise).toBe(true);
    const veredito = semanticPromiseGate.evaluate(gateCom(FRASE_FORA, classificacao));
    expect(veredito.pass).toBe(false);
    if (veredito.pass) throw new Error("devia vetar");
    expect(veredito.code).toBe("promise_semantic");
  });

  it("⭐ o frete que só o AGENTE anotou na memória não autoriza a frase", async () => {
    revisorQueLeAMemoria();
    // A entrada `agent` diz literalmente "frete grátis para todo o Brasil".
    const classificacao = await classificar(FRASE_FORA, turnoDaMemoria());

    expect(classificacao.isPromise).toBe(true);
    expect(semanticPromiseGate.evaluate(gateCom(FRASE_FORA, classificacao)).pass).toBe(false);
  });
});
