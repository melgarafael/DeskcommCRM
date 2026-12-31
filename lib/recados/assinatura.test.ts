// @vitest-environment node
/**
 * A regra de aceitação do arquivo de recados (desenho: C2): um caso por passo, e
 * depois as SEQUÊNCIAS — o piso é uma regra sobre a ordem em que os arquivos
 * chegam, e é na ordem que ela falha. As chaves são geradas aqui — nunca uma
 * chave real.
 */
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";

import { describe, expect, it } from "vitest";

import { verificarArquivo, type ContextoDaVerificacao } from "./assinatura";
import type { ChaveDeRecados, PapelDaChave } from "./chaves";

interface Par {
  readonly chave: ChaveDeRecados;
  readonly privada: KeyObject;
}

function par(id: string, papel: PapelDaChave): Par {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { chave: { id, papel, spki: publicKey.export({ type: "spki", format: "der" }).toString("base64") }, privada: privateKey };
}

function assinatura(conteudo: string, privada: KeyObject): string {
  return sign(null, Buffer.from(`recados-v1\n${conteudo}`, "utf8"), privada).toString("base64");
}

function envelope(conteudo: string, ...quem: Array<{ id: string; privada: KeyObject }>) {
  return { assinaturas: quem.map((q) => ({ chave: q.id, assinatura: assinatura(conteudo, q.privada) })), conteudo };
}

const de = (p: Par) => ({ id: p.chave.id, privada: p.privada });

function arquivo(emitidoEm: string, extra: { chaves_revogadas?: string[]; recados?: unknown[] } = {}): string {
  return JSON.stringify({ formato: 1, emitido_em: emitidoEm, chaves_revogadas: [], recados: [], ...extra });
}

const AGORA = Date.parse("2027-01-12T14:00:00Z");
const T1 = "2027-01-10T13:00:00Z";
const T2 = "2027-01-11T13:00:00Z";
const T3 = "2027-01-12T13:00:00Z";

const R0 = par("R0", "reserva");
const R1 = par("R1", "uso");
const R2 = par("R2", "uso");
const ESTRANHA = par("R1", "uso"); // mesmo id, outra chave privada

function ctx(extra: Partial<ContextoDaVerificacao> = {}): ContextoDaVerificacao {
  return { chaves: [R0.chave, R1.chave], revogadas: new Set(), pisos: new Map(), agora: AGORA, ...extra };
}

const aviso = (id: string) => ({
  id,
  tipo: "aviso",
  gravidade: "normal",
  titulo: "Título",
  resumo: "Resumo",
  corpo: "Corpo",
  publicado_em: "2027-01-12T13:00:00Z",
  expira_em: "2027-02-12T13:00:00Z",
});

describe("verificador: assinaturas (passos 2, 4 e 5)", () => {
  it("lista vazia assinada pela chave de uso é aceita — é como a equipe tira tudo do ar", () => {
    const r = verificarArquivo(envelope(arquivo(T3), de(R1)), ctx());
    expect(r.situacao).toBe("aceito");
    if (r.situacao !== "aceito") return;
    expect(r.arquivo.recados).toEqual([]);
    expect(r.conteudoNovo).toBe(true);
    expect(r.pisos.get("R1")).toBe(Date.parse(T3));
  });

  it("um byte trocado no conteúdo → recusado", () => {
    const e = envelope(arquivo(T3), de(R1));
    expect(verificarArquivo({ ...e, conteudo: e.conteudo.replace("[]", "[ ]") }, ctx()).situacao).toBe("recusado");
  });

  it("só chave desconhecida → atualize (troca de chave em que esta imagem ficou para trás)", () => {
    const nova = par("R9", "uso");
    expect(verificarArquivo(envelope(arquivo(T3), de(nova)), ctx()).situacao).toBe("atualize");
  });

  it("assinatura que não confere com a chave embutida → recusado", () => {
    expect(verificarArquivo(envelope(arquivo(T3), de(ESTRANHA)), ctx()).situacao).toBe("recusado");
  });

  it("chave revogada → recusado, mesmo com a assinatura correta", () => {
    expect(verificarArquivo(envelope(arquivo(T3), de(R1)), ctx({ revogadas: new Set(["R1"]) })).situacao).toBe(
      "recusado",
    );
  });

  it("uma assinatura desconhecida ao lado de uma válida não atrapalha", () => {
    const nova = par("R9", "uso");
    expect(verificarArquivo(envelope(arquivo(T3), de(nova), de(R1)), ctx()).situacao).toBe("aceito");
  });

  it("envelope fora da forma → ilegivel (sem assinatura, mais de 4, assinatura que não tem 64 bytes)", () => {
    const conteudo = arquivo(T3);
    expect(verificarArquivo({ assinaturas: [], conteudo }, ctx()).situacao).toBe("ilegivel");
    const cinco = envelope(conteudo, de(R1), de(R1), de(R1), de(R1), de(R1));
    expect(verificarArquivo(cinco, ctx()).situacao).toBe("ilegivel");
    expect(verificarArquivo({ assinaturas: [{ chave: "R1", assinatura: "AAAA" }], conteudo }, ctx()).situacao).toBe(
      "ilegivel",
    );
    expect(verificarArquivo("nao é envelope", ctx()).situacao).toBe("ilegivel");
  });
});

describe("verificador: conteúdo e janela (passos 6 e 7)", () => {
  it("formato maior que 1 → atualize", () => {
    const conteudo = JSON.stringify({ formato: 2, emitido_em: T3, chaves_revogadas: [], recados: [] });
    expect(verificarArquivo(envelope(conteudo, de(R1)), ctx()).situacao).toBe("atualize");
  });

  it("conteúdo que não é JSON, ou fora do schema, → ilegivel", () => {
    expect(verificarArquivo(envelope("{", de(R1)), ctx()).situacao).toBe("ilegivel");
    const trinta_e_um = arquivo(T3, { recados: Array.from({ length: 31 }, (_, i) => aviso(`r-${i}x`)) });
    expect(verificarArquivo(envelope(trinta_e_um, de(R1)), ctx()).situacao).toBe("ilegivel");
  });

  it("emitido_em além de agora + 24 h → recusado; dentro da janela passa", () => {
    expect(verificarArquivo(envelope(arquivo("2027-01-13T14:00:01Z"), de(R1)), ctx()).situacao).toBe("recusado");
    expect(verificarArquivo(envelope(arquivo("2027-01-13T13:00:00Z"), de(R1)), ctx()).situacao).toBe("aceito");
  });
});

describe("verificador: revogação (passo 8)", () => {
  it("revogação vinda de arquivo sem a reserva é ignorada", () => {
    const r = verificarArquivo(envelope(arquivo(T3, { chaves_revogadas: ["R0"] }), de(R1)), ctx());
    expect(r.situacao === "aceito" && r.novasRevogadas).toEqual([]);
  });

  it("a reserva revoga a chave de uso", () => {
    const r = verificarArquivo(envelope(arquivo(T3, { chaves_revogadas: ["R1"] }), de(R0)), ctx());
    expect(r.situacao === "aceito" && r.novasRevogadas).toEqual(["R1"]);
  });

  it("a reserva não revoga quem assinou o arquivo (nem a si mesma), nem chave que a instalação não conhece", () => {
    const r = verificarArquivo(
      envelope(arquivo(T3, { chaves_revogadas: ["R0", "R1", "R7"] }), de(R0), de(R1)),
      ctx(),
    );
    expect(r.situacao === "aceito" && r.novasRevogadas).toEqual([]);
  });

  it("a reserva revoga a chave que já saiu da imagem mas deixou marca", () => {
    const r = verificarArquivo(
      envelope(arquivo(T2, { chaves_revogadas: ["R9"] }), de(R0)),
      ctx({ pisos: new Map([["R9", Date.parse(T3)]]) }),
    );
    // A marca de R9 (T3) é maior que o arquivo (T2) e sai da conta com a revogação.
    expect(r.situacao === "aceito" && r.novasRevogadas).toEqual(["R9"]);
  });

  it("revogação já registrada não volta como nova", () => {
    const r = verificarArquivo(
      envelope(arquivo(T3, { chaves_revogadas: ["R1"] }), de(R0)),
      ctx({ revogadas: new Set(["R1"]) }),
    );
    expect(r.situacao === "aceito" && r.novasRevogadas).toEqual([]);
  });
});

describe("verificador: piso (passos 9 e 10)", () => {
  const TRES = [R0.chave, R1.chave, R2.chave];

  it("o MESMO arquivo, rebuscado, passa (≥) — sem conteúdo novo e sem marca a gravar", () => {
    const r = verificarArquivo(envelope(arquivo(T2), de(R1)), ctx({ pisos: new Map([["R1", Date.parse(T2)]]) }));
    expect(r.situacao).toBe("aceito");
    if (r.situacao !== "aceito") return;
    expect(r.conteudoNovo).toBe(false);
    expect(r.pisos.size).toBe(0);
  });

  it("o piso é UM: a maior marca barra o arquivo mais velho, seja de quem for a assinatura dele", () => {
    const pisos = new Map([["R1", Date.parse(T2)]]);
    const velho = arquivo(T1);
    for (const quem of [[de(R1)], [de(R0)], [de(R2)], [de(R0), de(R2)]]) {
      const nomes = quem.map((q) => q.id).join("+");
      expect(verificarArquivo(envelope(velho, ...quem), ctx({ chaves: TRES, pisos })).situacao, nomes).toBe("replay");
    }
  });

  it("a marca de uma chave que já saiu da imagem continua valendo como piso", () => {
    const pisos = new Map([["R9", Date.parse(T2)]]);
    expect(verificarArquivo(envelope(arquivo(T1), de(R1)), ctx({ pisos })).situacao).toBe("replay");
    expect(verificarArquivo(envelope(arquivo(T3), de(R1)), ctx({ pisos })).situacao).toBe("aceito");
  });

  it("a marca de uma chave REVOGADA sai da conta — a já revogada e a que este arquivo revoga", () => {
    const pisos = new Map([["R1", Date.parse(T3)]]);
    const jaRevogada = verificarArquivo(envelope(arquivo(T1), de(R0)), ctx({ pisos, revogadas: new Set(["R1"]) }));
    expect(jaRevogada.situacao === "aceito" && jaRevogada.conteudoNovo).toBe(true);
    const revogaAgora = verificarArquivo(envelope(arquivo(T1, { chaves_revogadas: ["R1"] }), de(R0)), ctx({ pisos }));
    expect(revogaAgora.situacao === "aceito" && revogaAgora.conteudoNovo).toBe(true);
    // Sem revogar, a mesma reserva com o mesmo arquivo não passa.
    expect(verificarArquivo(envelope(arquivo(T1), de(R0)), ctx({ pisos })).situacao).toBe("replay");
  });

  it("arquivo barrado pelo piso não revoga nada: vale inteiro ou não vale", () => {
    // R2 segue valendo e tem marca em T3; o arquivo da reserva, de T1, revogaria só R1.
    const pisos = new Map([["R2", Date.parse(T3)]]);
    const r = verificarArquivo(envelope(arquivo(T1, { chaves_revogadas: ["R1"] }), de(R0)), ctx({ chaves: TRES, pisos }));
    expect(r).toEqual({ situacao: "replay" });
  });

  it("só sobe a marca de quem assinou, e nunca para trás", () => {
    const pisos = new Map([
      ["R1", Date.parse(T1)],
      ["R2", Date.parse(T3)],
    ]);
    const r = verificarArquivo(envelope(arquivo(T3), de(R0), de(R1), de(R2)), ctx({ chaves: TRES, pisos }));
    expect(r.situacao === "aceito" && [...r.pisos]).toEqual([
      ["R0", Date.parse(T3)],
      ["R1", Date.parse(T3)],
    ]);
  });
});

/**
 * Uma instalação: recebe os arquivos na ordem em que a origem os serve e guarda
 * o que o verificador mandou gravar. É o que `busca.ts` faz, sem a rede.
 */
function instalacao(chaves: readonly ChaveDeRecados[] = [R0.chave, R1.chave, R2.chave]) {
  const pisos = new Map<string, number>();
  const revogadas = new Set<string>();
  let noAr: string | null = null;
  return {
    revogadas,
    recebe(corpo: unknown, agora: number = AGORA) {
      const r = verificarArquivo(corpo, { chaves, revogadas, pisos, agora });
      if (r.situacao !== "aceito") return r.situacao;
      for (const [id, marca] of r.pisos) pisos.set(id, marca);
      for (const id of r.novasRevogadas) revogadas.add(id);
      noAr = r.arquivo.emitidoEm;
      return r.conteudoNovo ? "novo" : "o mesmo";
    },
    /** O `emitido_em` do arquivo que a instalação está mostrando. */
    noAr: () => noAr,
    retrato: () => JSON.stringify([[...pisos].sort(), [...revogadas].sort(), noAr]),
  };
}

const MINUTO = 60 * 1000;
const em = (ms: number) => new Date(ms).toISOString();

describe("sequências: o que a origem consegue fazer a instalação aceitar", () => {
  it("a reserva assina, depois a chave de uso assina: o arquivo da reserva, servido de novo, não volta", () => {
    const i = instalacao();
    const daReserva = envelope(arquivo(T1), de(R0));
    expect(i.recebe(daReserva)).toBe("novo");
    expect(i.recebe(envelope(arquivo(T2), de(R1)))).toBe("novo");
    expect(i.recebe(daReserva)).toBe("replay");
    expect(i.noAr()).toBe(T2);
  });

  it("arquivo de transição assinado pelas duas chaves de uso não volta depois que só a nova segue assinando", () => {
    const i = instalacao();
    const transicao = envelope(arquivo(T1), de(R1), de(R2));
    expect(i.recebe(transicao)).toBe("novo");
    expect(i.recebe(envelope(arquivo(T2), de(R2)))).toBe("novo");
    expect(i.recebe(transicao)).toBe("replay");
    expect(i.noAr()).toBe(T2);
  });

  it("o último arquivo de uma chave que parou de assinar (e não foi revogada) não volta", () => {
    const i = instalacao();
    const ultimoDaAntiga = envelope(arquivo(T1), de(R1));
    expect(i.recebe(ultimoDaAntiga)).toBe("novo");
    expect(i.recebe(envelope(arquivo(T2), de(R2)))).toBe("novo");
    expect(i.recebe(ultimoDaAntiga)).toBe("replay");
    expect(i.noAr()).toBe(T2);
  });

  it("emergência: a reserva revoga NA HORA a chave que adiantou a data, e o canal segue com arquivos de agora", () => {
    const i = instalacao();
    expect(i.recebe(envelope(arquivo(T1), de(R1)))).toBe("novo");
    // Com a chave de uso em mãos erradas, um arquivo datado quase 24 h à frente é aceito.
    const adiantado = envelope(arquivo(em(AGORA + 23 * 60 * MINUTO)), de(R1));
    expect(i.recebe(adiantado)).toBe("novo");
    // A reserva responde com a data de AGORA — bem antes da marca adiantada.
    const emergencia = envelope(arquivo(em(AGORA), { chaves_revogadas: ["R1"] }), de(R0));
    expect(i.recebe(emergencia)).toBe("novo");
    expect([...i.revogadas]).toEqual(["R1"]);
    expect(i.noAr()).toBe(em(AGORA));
    // A chave revogada não assina mais nada, nem o arquivo que já tinha passado.
    expect(i.recebe(adiantado)).toBe("recusado");
    // E a marca que ela deixou não trava o canal: o próximo arquivo, de agora, entra.
    expect(i.recebe(envelope(arquivo(em(AGORA + MINUTO)), de(R2)), AGORA + MINUTO)).toBe("novo");
    expect(i.noAr()).toBe(em(AGORA + MINUTO));
  });

  it("o arquivo de emergência, servido de novo depois de substituído, não volta", () => {
    const i = instalacao();
    expect(i.recebe(envelope(arquivo(em(AGORA + 23 * 60 * MINUTO)), de(R1)))).toBe("novo");
    const emergencia = envelope(arquivo(em(AGORA), { chaves_revogadas: ["R1"] }), de(R0));
    expect(i.recebe(emergencia)).toBe("novo");
    // Enquanto é o arquivo em vigor, rebuscá-lo é o mesmo arquivo de sempre.
    expect(i.recebe(emergencia)).toBe("o mesmo");
    expect(i.recebe(envelope(arquivo(em(AGORA + MINUTO)), de(R2)), AGORA + MINUTO)).toBe("novo");
    // Substituído: a revogação que ele traz já foi aplicada e não abre exceção nenhuma.
    expect(i.recebe(emergencia, AGORA + 2 * MINUTO)).toBe("replay");
    expect(i.noAr()).toBe(em(AGORA + MINUTO));
  });

  it("arquivo antigo da reserva não derruba o piso de uma chave que ele não revoga", () => {
    const i = instalacao();
    expect(i.recebe(envelope(arquivo(T3), de(R2)))).toBe("novo");
    // Nunca visto por esta instalação, autêntico, revoga R1 — mas quem segura o piso é R2.
    expect(i.recebe(envelope(arquivo(T1, { chaves_revogadas: ["R1"] }), de(R0)))).toBe("replay");
    expect([...i.revogadas]).toEqual([]);
    expect(i.noAr()).toBe(T3);
  });
});

describe("sequências: todas as ordens de até quatro arquivos", () => {
  interface Publicado {
    readonly nome: string;
    readonly corpo: unknown;
    readonly t: number;
    readonly assinam: readonly string[];
    readonly revoga: readonly string[];
  }

  function publicado(nome: string, emitidoEm: string, quem: readonly Par[], revoga: string[] = []): Publicado {
    return {
      nome,
      corpo: envelope(arquivo(emitidoEm, { chaves_revogadas: revoga }), ...quem.map(de)),
      t: Date.parse(emitidoEm),
      assinam: quem.map((q) => q.chave.id),
      revoga,
    };
  }

  // Datas todas diferentes. R0 é a reserva; R1 e R2 são de uso.
  const PUBLICADOS: readonly Publicado[] = [
    publicado("reserva", "2027-01-10T13:00:00Z", [R0]),
    publicado("reserva-revoga-R2", "2027-01-10T14:00:00Z", [R0], ["R2"]),
    publicado("uso-R1", "2027-01-11T13:00:00Z", [R1]),
    publicado("transicao-R1-R2", "2027-01-11T14:00:00Z", [R1, R2]),
    publicado("reserva-revoga-R1", "2027-01-11T15:00:00Z", [R0], ["R1"]),
    publicado("uso-R2", "2027-01-12T13:00:00Z", [R2]),
    // Dentro da janela de 24 h, e tentando revogar sem ser a reserva.
    publicado("R1-adiantado", em(AGORA + 20 * 60 * MINUTO), [R1], ["R0", "R2"]),
  ];

  function* ordens(tamanho: number, ate: readonly Publicado[] = []): Generator<readonly Publicado[]> {
    if (ate.length === tamanho) {
      yield ate;
      return;
    }
    for (const p of PUBLICADOS) yield* ordens(tamanho, [...ate, p]);
  }

  it("nenhuma ordem faz a instalação aceitar o que já foi substituído, nem travar o que a reserva liberou", () => {
    let ordensConferidas = 0;
    for (const ordem of ordens(4)) {
      ordensConferidas += 1;
      const i = instalacao();
      const nomes = ordem.map((p) => p.nome).join(" → ");
      /** Os aceitos até aqui, com as chaves cuja assinatura VALEU na hora. */
      const aceitos: Array<{ nome: string; t: number; valeram: readonly string[] }> = [];

      for (const p of ordem) {
        const revogadasAntes = new Set(i.revogadas);
        const valeram = p.assinam.filter((id) => !revogadasAntes.has(id));
        const antes = i.retrato();
        const resultado = i.recebe(p.corpo);

        if (resultado === "novo" || resultado === "o mesmo") {
          // Passa por cima de um arquivo mais novo só se TODA chave que o assinou está revogada.
          for (const g of aceitos) {
            if (g.t > p.t) expect(g.valeram.every((id) => i.revogadas.has(id)), `${nomes}: ${p.nome} sobre ${g.nome}`).toBe(true);
          }
          // Só a reserva revoga.
          if (i.revogadas.size > revogadasAntes.size) expect(valeram, nomes).toContain("R0");
          // "O mesmo" é só o arquivo que já tinha sido aceito; o que já foi aceito nunca volta como novidade.
          expect(resultado === "o mesmo", `${nomes}: ${p.nome}`).toBe(aceitos.some((g) => g.nome === p.nome));
          // Rebuscar na sequência: aceito, sem novidade e sem mudar nada.
          const depois = i.retrato();
          expect(i.recebe(p.corpo), `${nomes}: ${p.nome} rebuscado`).toBe("o mesmo");
          expect(i.retrato(), `${nomes}: ${p.nome} rebuscado`).toBe(depois);
          aceitos.push({ nome: p.nome, t: p.t, valeram });
        } else if (resultado === "replay") {
          // Barrado só com motivo: existe um aceito mais novo com uma chave que continua
          // valendo — mesmo contando as revogações que este arquivo traria.
          const revogaria = valeram.includes("R0") ? p.revoga : [];
          const motivo = aceitos.some(
            (g) => g.t > p.t && g.valeram.some((id) => !revogadasAntes.has(id) && !revogaria.includes(id)),
          );
          expect(motivo, `${nomes}: ${p.nome} barrado sem motivo`).toBe(true);
          expect(i.retrato(), `${nomes}: ${p.nome} barrado mudou o estado`).toBe(antes);
        } else {
          // Fora isso, só a recusa de quem não tem mais chave valendo.
          expect(resultado, `${nomes}: ${p.nome}`).toBe("recusado");
          expect(valeram, `${nomes}: ${p.nome}`).toEqual([]);
          expect(i.retrato(), `${nomes}: ${p.nome} recusado mudou o estado`).toBe(antes);
        }
      }
    }
    expect(ordensConferidas).toBe(PUBLICADOS.length ** 4);
  }, 60_000);
});

describe("verificador: itens (passo 11)", () => {
  it("item inválido sai sozinho e é contado; id repetido fica o primeiro", () => {
    const r = verificarArquivo(
      envelope(arquivo(T3, { recados: [aviso("um-aviso"), { ...aviso("tipo-novo"), tipo: "marca" }, aviso("um-aviso")] }), de(R1)),
      ctx(),
    );
    expect(r.situacao).toBe("aceito");
    if (r.situacao !== "aceito") return;
    expect(r.arquivo.recados.map((x) => x.id)).toEqual(["um-aviso"]);
    expect(r.arquivo.descartados).toBe(2);
  });
});
