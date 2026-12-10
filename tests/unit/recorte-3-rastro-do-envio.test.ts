/**
 * Recorte 3 do #636 — o RASTRO DO ENVIO: turno → decisão → envio, encadeado.
 *
 * ─── O que este arquivo vigia ───────────────────────────────────────────────
 *
 * 1. UMA ENTRADA POR TENTATIVA. Cada passagem pela cadeia `before_send` deixa
 *    exatamente um elo — inclusive as que vetaram e as que re-rodaram a cadeia
 *    depois de um fail-safe. Sem isso, "a mensagem saiu" e "a mensagem foi
 *    vetada três vezes antes de sair" ficam indistinguíveis no rastro.
 * 2. NADA ENVIADO = RASTRO SEM ENVIO. Um turno que nunca chamou a cadeia não
 *    inventa elo, e um elo vetado carrega `envio: null` — é a diferença entre
 *    "não tentou" e "tentou e foi barrado".
 * 3. O ENCADEAMENTO. Todo elo carrega o id do TURNO; o elo de envio carrega o
 *    id da MENSAGEM; o elo de veto carrega gate e código. É esse trio de ids
 *    que permite reconstruir a decisão depois (issue #636).
 * 4. SEM CONTEÚDO. O rastro é montado por LISTA BRANCA de campos — nunca por
 *    espalhamento do objeto que chega. Um `body` com telefone/e-mail no objeto
 *    de entrada não pode aparecer no rastro (o teste passa um de propósito).
 *
 * ─── O que ele NÃO prova ────────────────────────────────────────────────────
 *
 * Ele não prova que o turno chamou a cadeia no ponto certo (isso é o turno e as
 * cercas de `send_message`) nem que o banco recebeu a linha (`before_send_traces`
 * tem os testes dela). Aqui se mede o ELO, que é o que faltava para ler a
 * decisão de ponta a ponta.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { criarRastroDoEnvio } from "@/lib/agent-engine/agent/envio/rastro-do-envio";

const DIR = join(process.cwd(), "lib", "agent-engine", "agent");
const ler = (nome: string): string => readFileSync(join(DIR, nome), "utf8");

const TURNO = "job-0000-1111";

function cadeiaEnviada(messageId: string | null = "msg-1") {
  return { status: "sent" as const, outcome: { kind: "sent" as const, messageId } };
}

function cadeiaVetada(gate: string, code: string) {
  return { status: "vetoed" as const, gate, code, message: "erro de ensino" };
}

describe("um elo por tentativa, e só quando houve tentativa", () => {
  it("nada enviado e nada tentado = rastro vazio", () => {
    const rastro = criarRastroDoEnvio({ turnoId: TURNO });
    expect(rastro.entradas()).toEqual([]);
  });

  it("a mensagem que saiu na 1ª tentativa deixa UM elo", () => {
    const rastro = criarRastroDoEnvio({ turnoId: TURNO });
    rastro.registrarCadeia(cadeiaEnviada());
    expect(rastro.entradas()).toHaveLength(1);
    expect(rastro.entradas()[0]?.tentativa).toBe(1);
  });

  it("veto + re-execução que saiu deixam DOIS elos — o rastro não apaga o veto", () => {
    const rastro = criarRastroDoEnvio({ turnoId: TURNO });
    rastro.registrarCadeia(cadeiaVetada("case_promise", "case_promise_without_case"));
    rastro.registrarCadeia(cadeiaEnviada("msg-2"));
    const elos = rastro.entradas();
    expect(elos).toHaveLength(2);
    expect(elos.map((e) => e.decisao)).toEqual(["vetado", "enviado"]);
    expect(elos[0]?.envio).toBeNull();
    expect(elos[1]?.envio?.mensagem_id).toBe("msg-2");
  });
});

describe("o encadeamento turno → decisão → envio", () => {
  it("todo elo carrega o id do TURNO", () => {
    const rastro = criarRastroDoEnvio({ turnoId: TURNO });
    rastro.registrarCadeia(cadeiaVetada("pacing", "teto_de_respostas"));
    rastro.registrarCadeia(cadeiaEnviada());
    for (const elo of rastro.entradas()) expect(elo.turno).toBe(TURNO);
  });

  it("o elo de veto nomeia gate e código (a decisão), sem mensagem de ensino", () => {
    const rastro = criarRastroDoEnvio({ turnoId: TURNO });
    rastro.registrarCadeia(cadeiaVetada("clinical_claim", "clinical_claim"));
    const elo = rastro.entradas()[0];
    expect(elo?.gate).toBe("clinical_claim");
    expect(elo?.codigo).toBe("clinical_claim");
    expect(JSON.stringify(elo)).not.toContain("erro de ensino");
  });

  it("sem job (prévia), o elo existe com turno nulo — não é elo inventado", () => {
    const rastro = criarRastroDoEnvio({ turnoId: null });
    rastro.registrarCadeia(cadeiaEnviada());
    expect(rastro.entradas()[0]?.turno).toBeNull();
    expect(rastro.entradas()).toHaveLength(1);
  });
});

describe("nenhum conteúdo sensível no rastro", () => {
  it("telefone e e-mail no objeto de entrada NÃO aparecem no rastro", () => {
    const rastro = criarRastroDoEnvio({ turnoId: TURNO });
    // Objeto "gordo" de propósito: é o que um chamador distraído montaria
    // espalhando os argumentos da cadeia (`{...beforeSendArgs, status}`).
    rastro.registrarCadeia({
      ...cadeiaEnviada("msg-3"),
      body: "meu telefone é +55 11 98888-7777 e meu e-mail é maria@exemplo.com",
      trace: [{ gate: "x", detail: { telefone: "+55 11 98888-7777" } }],
    } as never);
    const texto = JSON.stringify(rastro.entradas());
    expect(texto).not.toContain("98888-7777");
    expect(texto).not.toContain("maria@exemplo.com");
    expect(texto).not.toContain("telefone");
  });

  it("o módulo não consulta o banco: o rastro é memória do turno", () => {
    const fonte = ler(join("envio", "rastro-do-envio.ts"));
    // Nada de I/O no caminho quente: o rastro nasce e morre com o turno.
    expect(fonte).not.toMatch(/\.query\(|\.from\(|createAdminClient|createClient\(/);
  });
});

describe("o turno usa o rastro (grep do caminho legado)", () => {
  it("inbound-turn.ts cria e registra o rastro", () => {
    const fonte = ler("inbound-turn.ts");
    expect(fonte, "inbound-turn.ts não cria o rastro do turno").toContain("criarRastroDoEnvio");
    expect(fonte, "inbound-turn.ts não registra a cadeia no rastro").toContain(
      "registrarCadeia(chain)",
    );
  });

  // A passagem pela cadeia que não vira elo deixa o rastro contando metade da
  // história: o veto comercial aparece e o aviso que saiu depois dele, não. São
  // dois caminhos até a cadeia — `runBeforeSend` direto no turno, e o aviso de
  // escalação (`avisarLeadDaEscalacao`/`avisarLeadLendoOContato`), que chama a
  // cadeia por dentro e só entrega o elo pelo gancho `aoPassarPelaCadeia`.
  // A régua vai de `const rastroDoEnvio` ao resumo: antes disso o turno ainda
  // não tem rastro (e os desvios de lá retornam sem resumo).
  it("toda passagem pela cadeia depois de o rastro nascer deixa elo — direta ou pelo aviso", () => {
    const fonte = ler("inbound-turn.ts");
    const inicio = fonte.indexOf("const rastroDoEnvio = criarRastroDoEnvio(");
    const fim = fonte.indexOf("resumoDoRastro(rastroDoEnvio)");
    expect(inicio, "o turno não cria o rastro").toBeGreaterThan(-1);
    expect(fim, "o resumo do rastro tem de vir depois da criação").toBeGreaterThan(inicio);
    const trecho = fonte.slice(inicio, fim);
    const conta = (re: RegExp): number => (trecho.match(re) ?? []).length;
    const GANCHO = /aoPassarPelaCadeia: \(chain\) => rastroDoEnvio\.registrarCadeia\(chain\)/g;

    expect(
      conta(/rastroDoEnvio\.registrarCadeia\(chain\);/g),
      "um `await runBeforeSend(` do turno ficou sem `rastroDoEnvio.registrarCadeia(chain);`",
    ).toBe(conta(/\bawait runBeforeSend\(/g));
    expect(
      conta(GANCHO),
      "um aviso de escalação depois do rastro passa pela cadeia sem o gancho `aoPassarPelaCadeia`",
    ).toBe(conta(/\bavisarLead(?:DaEscalacao|LendoOContato)\(/g));
  });

  // `passarComercialParaEquipe` é o único closure declarado ANTES do rastro que
  // avisa pela cadeia. O gancho dele lê `rastroDoEnvio` na hora em que roda — o
  // que só é seguro enquanto toda chamada vier depois da criação (senão é TDZ).
  it("o aviso do veto comercial deixa elo, e só é chamado depois de o rastro nascer", () => {
    const fonte = ler("inbound-turn.ts");
    const inicio = fonte.indexOf("const rastroDoEnvio = criarRastroDoEnvio(");
    const def = fonte.indexOf("const passarComercialParaEquipe = async");
    expect(def, "passarComercialParaEquipe sumiu: reveja esta cerca").toBeGreaterThan(-1);
    const corpo = fonte.slice(def, fonte.indexOf("\n  };\n", def));
    expect(corpo, "o aviso do veto comercial não registra no rastro").toMatch(
      /aoPassarPelaCadeia: \(chain\) => rastroDoEnvio\.registrarCadeia\(chain\)/,
    );
    const chamadas = [...fonte.matchAll(/\bpassarComercialParaEquipe\(/g)].map((m) => m.index ?? -1);
    expect(chamadas.length, "ninguém chama passarComercialParaEquipe").toBeGreaterThan(0);
    for (const pos of chamadas) {
      expect(pos, "passarComercialParaEquipe chamado antes de o rastro existir").toBeGreaterThan(inicio);
    }
  });

  it("o módulo novo não importa de volta do inbound-turn — sem ciclo", () => {
    const fonte = ler(join("envio", "rastro-do-envio.ts"));
    expect(fonte).not.toMatch(/from ["'][^"']*inbound-turn["']/);
  });
});
