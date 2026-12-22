// @vitest-environment node
/**
 * A regra de aceitação do arquivo de recados (desenho: C2), um caso por passo.
 * As chaves são geradas aqui — nunca uma chave real.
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

describe("verificador: piso anti-replay por chave (passos 8 e 10)", () => {
  it("o MESMO arquivo, rebuscado, passa (≥) — sem conteúdo novo e sem piso a gravar", () => {
    const r = verificarArquivo(envelope(arquivo(T2), de(R1)), ctx({ pisos: new Map([["R1", Date.parse(T2)]]) }));
    expect(r.situacao).toBe("aceito");
    if (r.situacao !== "aceito") return;
    expect(r.conteudoNovo).toBe(false);
    expect(r.pisos.size).toBe(0);
  });

  it("arquivo mais antigo que o piso → replay", () => {
    expect(
      verificarArquivo(envelope(arquivo(T1), de(R1)), ctx({ pisos: new Map([["R1", Date.parse(T2)]]) })).situacao,
    ).toBe("replay");
  });

  it("reserva antiga reenviada por quem só tem push é barrada pelo piso DELA", () => {
    expect(
      verificarArquivo(envelope(arquivo(T1), de(R0)), ctx({ pisos: new Map([["R0", Date.parse(T2)]]) })).situacao,
    ).toBe("replay");
  });

  it("a reserva sobe o piso das chaves de uso com max — e nunca o rebaixa", () => {
    // R1 comprometida datou para T3; a reserva intervém em T2.
    const r = verificarArquivo(envelope(arquivo(T2), de(R0)), ctx({ pisos: new Map([["R1", Date.parse(T3)]]) }));
    expect(r.situacao).toBe("aceito");
    if (r.situacao !== "aceito") return;
    expect(r.pisos.get("R0")).toBe(Date.parse(T2));
    expect(r.pisos.has("R1")).toBe(false); // T3 > T2: fica onde estava

    const sobe = verificarArquivo(envelope(arquivo(T2), de(R0)), ctx({ pisos: new Map([["R1", Date.parse(T1)]]) }));
    expect(sobe.situacao === "aceito" && sobe.pisos.get("R1")).toBe(Date.parse(T2));
  });

  it("sem a reserva, o piso da outra chave de uso não se mexe", () => {
    const r = verificarArquivo(envelope(arquivo(T3), de(R1)), ctx({ chaves: [R0.chave, R1.chave, R2.chave] }));
    expect(r.situacao === "aceito" && [...r.pisos.keys()]).toEqual(["R1"]);
  });

  it("chave de uso nova herda o maior piso entre as de uso não revogadas", () => {
    const chaves = [R0.chave, R1.chave, R2.chave];
    const pisos = new Map([["R1", Date.parse(T2)]]);
    expect(verificarArquivo(envelope(arquivo(T1), de(R2)), ctx({ chaves, pisos })).situacao).toBe("replay");
    const r = verificarArquivo(envelope(arquivo(T2), de(R2)), ctx({ chaves, pisos }));
    expect(r.situacao).toBe("aceito");
    expect(r.situacao === "aceito" && r.pisos.get("R2")).toBe(Date.parse(T2));
    // O piso de uma chave REVOGADA não é herdado.
    expect(
      verificarArquivo(envelope(arquivo(T1), de(R2)), ctx({ chaves, pisos, revogadas: new Set(["R1"]) })).situacao,
    ).toBe("aceito");
  });

  it("a reserva, sem linha de piso, não herda piso nenhum", () => {
    expect(
      verificarArquivo(envelope(arquivo(T1), de(R0)), ctx({ pisos: new Map([["R1", Date.parse(T3)]]) })).situacao,
    ).toBe("aceito");
  });
});

describe("verificador: revogação (passo 9)", () => {
  it("revogação vinda de arquivo sem a reserva é ignorada", () => {
    const r = verificarArquivo(envelope(arquivo(T3, { chaves_revogadas: ["R0"] }), de(R1)), ctx());
    expect(r.situacao === "aceito" && r.novasRevogadas).toEqual([]);
  });

  it("a reserva revoga a chave de uso", () => {
    const r = verificarArquivo(envelope(arquivo(T3, { chaves_revogadas: ["R1"] }), de(R0)), ctx());
    expect(r.situacao === "aceito" && r.novasRevogadas).toEqual(["R1"]);
  });

  it("a reserva não revoga quem assinou o arquivo (nem a si mesma), nem chave fora da lista", () => {
    const r = verificarArquivo(
      envelope(arquivo(T3, { chaves_revogadas: ["R0", "R1", "R7"] }), de(R0), de(R1)),
      ctx(),
    );
    expect(r.situacao === "aceito" && r.novasRevogadas).toEqual([]);
  });

  it("revogação já registrada não volta como nova", () => {
    const r = verificarArquivo(
      envelope(arquivo(T3, { chaves_revogadas: ["R1"] }), de(R0)),
      ctx({ revogadas: new Set(["R1"]) }),
    );
    expect(r.situacao === "aceito" && r.novasRevogadas).toEqual([]);
  });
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
