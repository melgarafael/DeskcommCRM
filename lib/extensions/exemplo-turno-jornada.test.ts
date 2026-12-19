import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { checkCompatibility, parseCatalog, parseManifest } from "./manifest";
import { ExtensionError } from "./errors";
import { aceitePendente, motivoDeRecusaDoTurno } from "./aceite-do-turno";
import { decidirDoFluxo, type EstadoDoFluxo, type FluxoDoTurno } from "./fluxo-do-turno";
import { frameMediaBody } from "@/lib/agent-engine/edge/crm/moldura-de-midia";
import { MARCADOR_NAO_LIDA } from "@/lib/messaging/media/derivable";

// Consumidor real de #3076, preservando os ramos de #3063 (@guptasp82-jpg). As jornadas
// estão em pt-BR: o turno serve só os idiomas `completo` do registro (pt-BR e es), e o
// fluxo en/hi do #3063 está guardado em `extensoes/fatias/consulta-de-laudos-en-hi.json`.
const catalogo = parseCatalog(new Uint8Array(readFileSync(join(process.cwd(), "extensoes/catalogo.json"))));
const entrada = catalogo.entries.find((item) => item.name === "consulta-de-laudos");
if (!entrada) throw new Error("Consumidor real ausente do catálogo");
const bytes = new Uint8Array(readFileSync(join(process.cwd(), "extensoes/pacotes", entrada.publisher, `${entrada.name}-${entrada.version}.json`)));
const manifest = parseManifest(bytes);
const fluxo = manifest.contributions.turn_flow as FluxoDoTurno;
const identidade = `${manifest.publisher}/${manifest.name}`;
const agora = "2026-10-26T12:00:00Z";
const decidir = (texto: string | null, estado: EstadoDoFluxo | null = null, tipo: string | null = "text") =>
  decidirDoFluxo(fluxo, identidade, estado, { texto, tipo, agora });
function jornada(textos: Array<string | null>) {
  let estado: EstadoDoFluxo | null = null;
  const bolhas: string[] = [];
  const decisoes = textos.map((texto) => {
    const decisao = decidir(texto, estado);
    if (decisao.acao === "perguntar") { estado = decisao.estado; bolhas.push(decisao.texto); }
    else {
      estado = null;
      if (decisao.acao === "passar") bolhas.push(decisao.aviso);
      if (decisao.acao === "concluir") bolhas.push(decisao.texto);
    }
    return decisao;
  });
  return { bolhas, ultimo: decisoes.at(-1)!, decisoes };
}

describe("o artefato publicado é o consumidor, sem trocar permissões da identidade antiga", () => {
  it("catálogo aponta para os bytes exatos e explicita a leitura opcional", () => {
    expect(entrada!.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(entrada!.byte_length).toBe(bytes.byteLength);
    expect(entrada!.permissions).toEqual(["turn.send", "turn.handoff", "turn.context"]);
    expect(checkCompatibility(manifest)).toEqual({ compatible: true, reason: null });
  });

  it("sem aceite não age; envio/passagem não concedem leitura por consequência", () => {
    expect(motivoDeRecusaDoTurno({ declaradas: manifest.permissions, aceitas: [], fluxo })).toBe("sem_aceite");
    const entrada = { declaradas: manifest.permissions, aceitas: ["turn.send", "turn.handoff"] as const, fluxo };
    expect(motivoDeRecusaDoTurno(entrada)).toBeNull();
    expect(aceitePendente(entrada)).toEqual([]);
    expect(() => parseManifest(new TextEncoder().encode(JSON.stringify({ ...manifest,
      permissions: ["turn.send", "turn.handoff"],
    })))).toThrow();
  });

  it("preserva a fonte linear arquivada, sem aceitar turno anunciado como API2", () => {
    const fonte = readFileSync(join(process.cwd(), "tests/fixtures/extensoes/laudo-linear-fonte3474.json"));
    // Nunca publicado: é a proveniência da contribuição, não um contrato API2 válido.
    const antigo = JSON.parse(fonte.toString("utf8")) as {
      permissions: string[]; name: string; contributions: { turn_flow: { perguntas: unknown[] } };
    };
    expect(() => parseManifest(fonte)).toThrow(ExtensionError);
    expect(antigo.permissions).toEqual(["turn.send", "turn.handoff"]);
    expect(antigo.name).not.toBe(manifest.name);
    expect(antigo.contributions.turn_flow!.perguntas).toHaveLength(4);
  });
});

describe("ramos do laudo: patologia entrega; biópsia e radiologia coletam só pendências", () => {
  it("patologia passa imediatamente, sem perguntar nome, data ou médico", () => {
    expect(decidir("Meu laudo de sangue está pronto?")).toMatchObject({ acao: "passar", campos: { categoria: "patologia" } });
  });

  it("biópsia coleta nome, data de cirurgia e médico, uma pergunta por vez", () => {
    const { bolhas, ultimo } = jornada(["Onde está o laudo da biópsia?", "Pessoa Sintética", "12/10/2026", "Dr. Sen"]);
    expect(bolhas.slice(0, 3)).toEqual([
      "Qual é o nome do paciente, como no registro?", "Qual é a data da cirurgia?", "Qual é o nome do médico ou hospital?",
    ]);
    expect(ultimo).toMatchObject({ acao: "passar", campos: {
      categoria: "biopsia", nome: "Pessoa Sintética", "data-cirurgia": "12/10/2026", medico: "Dr. Sen",
    } });
    if (ultimo.acao !== "passar") throw new Error("passagem esperada");
    expect(ultimo.campos).not.toHaveProperty("data-exame");
    expect(ultimo.campos).not.toHaveProperty("exame");
  });

  it("data e médico informados na entrada não são perguntados outra vez", () => {
    const { bolhas, ultimo } = jornada(["O laudo da biópsia está pronto? 12/10/2026 Dr. Sen", "Pessoa Sintética"]);
    expect(bolhas).toHaveLength(2); // nome + aviso da passagem; sem repetir data ou médico.
    expect(ultimo).toMatchObject({ acao: "passar", campos: {
      categoria: "biopsia", nome: "Pessoa Sintética", "data-cirurgia": "12/10/2026", medico: "Dr. Sen",
    } });
  });

  it("radiologia reaproveita os dados explícitos juntos e não pede médico", () => {
    const { bolhas, ultimo } = jornada(["Onde está o laudo da radiologia?", "Pessoa Sintética, 12/10/2026, exame: ECG"]);
    expect(bolhas).toHaveLength(2);
    expect(ultimo).toMatchObject({ acao: "passar", campos: {
      categoria: "radiologia", nome: "Pessoa Sintética", "data-exame": "12/10/2026", exame: "ECG",
    } });
    if (ultimo.acao !== "passar") throw new Error("passagem esperada");
    expect(ultimo.campos).not.toHaveProperty("medico");
    expect(ultimo.campos).not.toHaveProperty("data-cirurgia");
  });

  it("sem categoria confiável pergunta a opção e a escolha 1 passa sem coleta pessoal", () => {
    const { bolhas, ultimo } = jornada(["Onde está o meu laudo?", "1"]);
    expect(bolhas).toHaveLength(2);
    expect(ultimo).toMatchObject({ acao: "passar", campos: { categoria: "patologia" } });
  });
});

describe("idiomas, intenção e saídas sem prender a conversa", () => {
  it.each([
    ["Meu laudo está pronto?", "De qual serviço é o laudo?"],
    ["¿Mi informe está listo?", "¿De qué servicio es el informe?"],
  ])("%s usa o idioma declarado", (texto, inicio) => {
    const d = decidir(texto);
    expect(d.acao).toBe("perguntar");
    if (d.acao === "perguntar") expect(d.texto.startsWith(inicio)).toBe(true);
  });

  // O que o #3063 pedia em inglês e híndi não engaja mais: o turno não serve esses idiomas
  // (fatia guardada), e o pior caso é a IA responder — nunca um menu no idioma errado.
  it.each(["मेरा रिपोर्ट कहाँ है", "mera report kab milegi", "report milegi", "mujhe report mila", "Is my blood report ready?"])(
    "%s vai para a IA",
    (texto) => {
      expect(decidir(texto)).toMatchObject({ acao: "devolver" });
    },
  );

  it("menção sem pedido de status, pergunta de preço e texto português com report seguem para IA", () => {
    // "report mila" é custo aceito: "mila" saiu do hi-Latn porque é nome próprio corrente no Brasil.
    for (const texto of ["Please share my report", "What is the price?", "qual o status do meu report?", "report mila"]) {
      expect(decidir(texto)).toMatchObject({ acao: "devolver" });
    }
    const aberta = decidir("Onde está o laudo da biópsia?");
    if (aberta.acao !== "perguntar") throw new Error("coleta esperada");
    expect(decidir("Quanto custa?", aberta.estado)).toEqual({ acao: "devolver", porque: "fora_do_fluxo" });
  });

  it("saudação de confirmação não vira nome de paciente", () => {
    const aberta = decidir("Onde está o laudo da biópsia?");
    if (aberta.acao !== "perguntar") throw new Error("coleta esperada");
    expect(decidir("hello", aberta.estado)).toEqual({ acao: "devolver", porque: "fora_do_fluxo" });
    expect(decidir("obrigado", aberta.estado)).toEqual({ acao: "devolver", porque: "fora_do_fluxo" });
  });

  it("turno sem mensagem pinada (texto nulo) conta como sem progresso; três levam à equipe", () => {
    const { ultimo } = jornada(["Onde está o laudo da biópsia?", null, null, null]);
    expect(ultimo).toMatchObject({ acao: "passar", porque: "teto", campos: { categoria: "biopsia" } });
    expect(decidir(null)).toEqual({ acao: "devolver", porque: "mensagem_vazia" });
  });
});

// #3063/#3076 — o critério de @guptasp82-jpg: mídia se decide pelo TIPO da mensagem, nunca pela
// forma do corpo. Os corpos abaixo são os que o host compõe de verdade (`corpoDaMensagem`):
// `[image]` sem derivação, a moldura com a descrição, a moldura com `MARCADOR_NAO_LIDA`.
describe("mídia no meio da coleta: repete a pergunta, preserva o estado e não vira valor", () => {
  const aberta = () => {
    const d = decidir("Onde está o laudo da biópsia?");
    if (d.acao !== "perguntar") throw new Error("coleta esperada");
    return d.estado;
  };

  it.each([
    ["image", "[image]"],
    ["image", frameMediaBody("image", null, "Pessoa Sintética")],
    ["audio", frameMediaBody("audio", null, "Pessoa Sintética")],
    ["document", frameMediaBody("document", null, MARCADOR_NAO_LIDA)],
    ["image", "Pessoa Sintética"],
  ])("%s com corpo %j", (tipo, corpo) => {
    const estado = aberta();
    const d = decidir(corpo, estado, tipo);
    expect(d).toMatchObject({ acao: "perguntar", porque: "repetiu", texto: "Qual é o nome do paciente, como no registro?" });
    if (d.acao !== "perguntar") throw new Error("pergunta esperada");
    expect(d.estado.campos).toEqual(estado.campos);
    expect(d.estado.sem_progresso).toBe(estado.sem_progresso + 1);
  });

  it("controle: o mesmo nome como TEXTO avança", () => {
    const d = decidir("Pessoa Sintética", aberta(), "text");
    expect(d).toMatchObject({ acao: "perguntar", porque: "avancou" });
    if (d.acao === "perguntar") expect(d.estado.campos).toMatchObject({ nome: "Pessoa Sintética" });
  });

  it("mídia repetida chega ao teto e passa para a equipe com o que já foi coletado", () => {
    let estado: EstadoDoFluxo = aberta();
    let d = decidir("[image]", estado, "image");
    for (let i = 0; i < 5 && d.acao === "perguntar"; i += 1) {
      estado = d.estado;
      d = decidir("[image]", estado, "image");
    }
    expect(d).toMatchObject({ acao: "passar", porque: "teto", campos: { categoria: "biopsia" } });
    if (d.acao === "passar") expect(Object.values(d.campos)).not.toContain("[image]");
  });

  it("mídia nunca começa um fluxo, nem com legenda que casaria o gatilho", () => {
    expect(decidir("Onde está o laudo da biópsia?", null, "image")).toEqual({ acao: "devolver", porque: "mensagem_vazia" });
  });
});
