import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  IDIOMAS_DO_TURNO,
  decidirDoFluxo,
  parseFluxoDoTurno,
  type FluxoDoTurno,
} from "@/lib/extensions/fluxo-do-turno";
import { REGISTRO_DE_IDIOMAS } from "@/lib/i18n/registro";

/**
 * O TURNO SÓ FALA OS IDIOMAS QUE O PRODUTO SERVE (S1a round 3, forma V5 — DES-2602).
 *
 * O defeito que esta cerca fecha é de ÂNCORA: `fluxo-do-turno.ts` tinha um 2º registro de
 * idiomas, com `en`/`hi`/`hi-Latn` que o produto não serve, e uma frase brasileira com
 * anglicismo de cortesia ("hello, o report ja ta ready?") engajava o gatilho em inglês — o
 * cliente recebia o menu em outro idioma. Tirar um token por vez não fechava a classe.
 *
 * Por isso ela afirma a PROPRIEDADE, não o idioma de cada frase:
 *  1. nenhuma frase fora de pt-BR/es engaja o fluxo (o pior caso é a IA responder);
 *  2. frase pt-BR/es que engaja, engaja no próprio idioma (nunca no outro);
 *  3. o turno não tem âncora própria: os códigos dele são EXATAMENTE os `completo` do
 *     registro — reescrever a lista à mão, com qualquer idioma a mais ou a menos, reprova;
 *  4. pacote com idioma, gatilho ou texto fora do turno é recusado no parse.
 *
 * As 50 frases são os 8 corpora medidos pelo Arquiteto (`fail2-s1a-diagnostico.md`), com o
 * idioma em que a pessoa ESCREVE. As 8 do FAIL #2 estão em `pt-BR` (anglicismo de cortesia).
 */

type Lingua = "pt-BR" | "es" | "en" | "hi-Latn";

const CORPORA: Record<string, ReadonlyArray<readonly [frase: string, lingua: Lingua]>> = {
  A_fail2_ptbr_com_anglicismo: [
    ["Hello, tudo bem? Gostaria de saber o status do report", "pt-BR"],
    ["thanks! e o status do report?", "pt-BR"],
    ["please, me fala o status do report", "pt-BR"],
    ["consegue dar um check no report pra mim? thanks", "pt-BR"],
    ["hello, ja posso fazer o download do report?", "pt-BR"],
    ["o report ja ta available?", "pt-BR"],
    ["me avisa quando o report estiver ready", "pt-BR"],
    ["oi, o report ta ready?", "pt-BR"],
  ],
  // Mistas: o espanhol com palavra do português. Qualquer engajamento tem de ser pt-BR ou es.
  B_anotacao_es: [
    ["hola, informe o estado do pedido", "es"],
    ["hola! cuando sale o informe?", "es"],
  ],
  C_en_legitimo: [
    ["is my report ready?", "en"],
    ["hello, can you check my report please", "en"],
    ["when will my report be available?", "en"],
    ["can I download the report?", "en"],
    ["my report please, thanks", "en"],
    ["the report is not ready yet", "en"],
    ["where can I get my report?", "en"],
  ],
  D_hiLatn_legitimo: [
    ["mujhe report mila", "hi-Latn"],
    ["report kab milega", "hi-Latn"],
    ["report taiyar hai?", "hi-Latn"],
    ["meri report nahi mili", "hi-Latn"],
    ["report mili kya", "hi-Latn"],
    ["mere report ka status kya hai", "hi-Latn"],
  ],
  E_es_legitimo: [
    ["quiero mi informe", "es"],
    ["hola, cuando esta listo mi informe", "es"],
    ["mi resultado del examen, por favor", "es"],
    ["donde puedo ver mi informe?", "es"],
    ["necesito mi informe del examen", "es"],
  ],
  F_ptbr_caminho_feliz: [
    ["laudo pronto?", "pt-BR"],
    ["o laudo ja saiu?", "pt-BR"],
    ["status do laudo", "pt-BR"],
    ["quando sai meu laudo", "pt-BR"],
    ["cade o laudo do exame", "pt-BR"],
    ["meu exame ja ta pronto?", "pt-BR"],
    ["o resultado do laudo saiu?", "pt-BR"],
  ],
  G_ptbr_operacao: [
    ["bom dia, quero marcar consulta", "pt-BR"],
    ["obrigado, ate amanha", "pt-BR"],
    ["quanto custa o exame de sangue", "pt-BR"],
    ["voces atendem sabado?", "pt-BR"],
    ["preciso falar com a doutora", "pt-BR"],
    ["oi, tudo bem? pode me ligar", "pt-BR"],
    ["ja mandei o comprovante", "pt-BR"],
  ],
  H_adversario: [
    ["quiero el informe o el resultado", "es"],
    ["hola, el informe o el examen?", "es"],
    ["mi informe esta listo o no?", "es"],
    ["hello, o report?", "pt-BR"],
    ["report ja?", "pt-BR"],
    ["the report o the result?", "en"],
    ["necesito el informe hoy", "es"],
    ["mujhe report chahiye ja nahi", "hi-Latn"],
  ],
};

const FRASES = Object.entries(CORPORA).flatMap(([corpus, frases]) =>
  frases.map(([frase, lingua]) => ({ corpus, frase, lingua })),
);

const RAIZ = join(__dirname, "..", "..");
const PACOTE = join(RAIZ, "extensoes", "pacotes", "deskcomm", "consulta-de-laudos-1.0.0.json");
const bruto = JSON.parse(readFileSync(PACOTE, "utf8")) as { contributions: { turn_flow: unknown } };
const fluxo = parseFluxoDoTurno(bruto.contributions.turn_flow);
const decidir = (texto: string) =>
  decidirDoFluxo(fluxo, "deskcomm/consulta-de-laudos", null, { texto, agora: "2026-12-04T12:00:00Z" });

const servidos = new Set<string>(IDIOMAS_DO_TURNO);

/**
 * Os códigos que o turno NÃO serve, derivados do registro (os não-`completo`) mais os do
 * #3063 que nem existem nele. Promover um idioma no registro o tira daqui sozinho.
 */
const FORA_DO_TURNO = [
  ...REGISTRO_DE_IDIOMAS.map((idioma) => idioma.codigo),
  "hi",
  "hi-Latn",
].filter((codigo) => !servidos.has(codigo));

describe("a propriedade nas 50 frases dos 8 corpora", () => {
  it("o corpo tem as 50 frases medidas", () => {
    expect(FRASES).toHaveLength(50);
  });

  it.each(FRASES.filter((f) => !servidos.has(f.lingua)))(
    "$corpus — fora de pt-BR/es não engaja: $frase",
    ({ frase }) => {
      expect(decidir(frase)).toMatchObject({ acao: "devolver" });
    },
  );

  it.each(FRASES.filter((f) => servidos.has(f.lingua)))(
    "$corpus — pt-BR/es só engaja no próprio idioma: $frase",
    ({ frase, lingua, corpus }) => {
      const decisao = decidir(frase);
      if (decisao.acao === "devolver") return;
      // B é misto (espanhol com português): engajar em qualquer dos dois é o idioma de quem escreve.
      const aceitos = corpus === "B_anotacao_es" ? ["pt-BR", "es"] : [lingua];
      expect(aceitos).toContain(decisao.estado.idioma);
    },
  );

  // O ganho que a V5 não pode custar (foi assim que a V3 caiu): o espanhol legítimo que
  // engajava antes continua engajando, e o caminho feliz pt-BR também.
  it.each([
    "hola, cuando esta listo mi informe",
    "donde puedo ver mi informe?",
    "mi informe esta listo o no?",
    "hola! cuando sale o informe?",
  ])("es legítimo continua engajando em es: %s", (frase) => {
    expect(decidir(frase)).toMatchObject({ acao: "perguntar", estado: { idioma: "es" } });
  });

  it.each(["laudo pronto?", "o laudo ja saiu?", "status do laudo", "quando sai meu laudo", "o resultado do laudo saiu?"])(
    "pt-BR continua engajando em pt-BR: %s",
    (frase) => {
      expect(decidir(frase)).toMatchObject({ acao: "perguntar", estado: { idioma: "pt-BR" } });
    },
  );
});

describe("o turno não tem âncora própria de idioma", () => {
  const completos = REGISTRO_DE_IDIOMAS.filter((idioma) => idioma.nivel === "completo").map((idioma) => idioma.codigo);

  it("todo código do turno é `completo` no REGISTRO_DE_IDIOMAS", () => {
    for (const codigo of IDIOMAS_DO_TURNO) {
      const registrado = REGISTRO_DE_IDIOMAS.find((idioma) => idioma.codigo === codigo);
      expect(registrado, `${codigo} não existe no registro`).toBeDefined();
      expect(registrado!.nivel, `${codigo} está no turno sem ser completo`).toBe("completo");
    }
  });

  it("e todo `completo` do registro está no turno, na ordem do registro", () => {
    expect([...IDIOMAS_DO_TURNO]).toEqual(completos);
  });
});

describe("pacote fora dos idiomas do turno é recusado no parse", () => {
  const base = () => structuredClone(bruto.contributions.turn_flow) as FluxoDoTurno & Record<string, unknown>;

  it("o pacote real declara só idiomas do turno", () => {
    expect(fluxo.idiomas.every((idioma) => servidos.has(idioma))).toBe(true);
    expect(fluxo.gatilhos.every((gatilho) => servidos.has(gatilho.idioma))).toBe(true);
  });

  it("há código fora do turno para provar a recusa", () => {
    expect(FORA_DO_TURNO.length).toBeGreaterThan(0);
  });

  it.each(FORA_DO_TURNO)("reintroduzir %s no enum do pacote reprova", (codigo) => {
    const declarado = base();
    (declarado.idiomas as string[]).push(codigo);
    expect(() => parseFluxoDoTurno(declarado)).toThrow();
  });

  it.each(FORA_DO_TURNO)("gatilho em %s reprova", (codigo) => {
    const declarado = base();
    (declarado.gatilhos as Array<{ idioma: string; texto: string }>).push({ idioma: codigo, texto: "report" });
    expect(() => parseFluxoDoTurno(declarado)).toThrow();
  });

  it.each(FORA_DO_TURNO)("texto em %s reprova, mesmo sem declarar o idioma", (codigo) => {
    const declarado = base();
    (declarado.perguntas[0]!.texto as Record<string, string>)[codigo] = "Which service?";
    expect(() => parseFluxoDoTurno(declarado)).toThrow();
  });

  it("nenhum pacote do catálogo declara turno fora dos idiomas servidos", () => {
    const dir = join(RAIZ, "extensoes", "pacotes");
    const arquivos = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((nome) => nome.endsWith(".json"));
    expect(arquivos.length).toBeGreaterThan(0);
    for (const nome of arquivos) {
      const pacote = JSON.parse(readFileSync(join(dir, nome), "utf8")) as { contributions?: { turn_flow?: unknown } };
      if (pacote.contributions?.turn_flow === undefined) continue;
      expect(() => parseFluxoDoTurno(pacote.contributions!.turn_flow), nome).not.toThrow();
    }
  });
});
