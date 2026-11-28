/**
 * O AVISO DE CASO SEM UUID (#5377) — o teste do que o texto NÃO carrega.
 *
 * O defeito medido: a equipe copiava 36 caracteres do WhatsApp, errava um e a
 * resposta não achava o caso. O conserto é o corpo do aviso deixar de carregar
 * o UUID e nomear o caso pelo código curto, com a resposta vindo de citação ou
 * de comando sem id. Este arquivo falha se o UUID voltar ao texto — é a prova
 * de que o conserto não regride.
 */
import { describe, expect, it } from "vitest";

import { codigoCurtoDoCaso } from "@/lib/escalacao/codigo-curto-do-caso";
import { parseComandoSemId } from "@/lib/escalacao/resposta-whatsapp-ao-caso";
import { montarAvisoDeCaso } from "@/lib/escalacao/texto-do-aviso";

const BASE = {
  marca: "Acme CRM",
  idioma: "pt-BR" as const,
  kind: "financeiro",
  source: "agent" as const,
  title: "Desconto acima da política",
  summary: "15% de desconto no plano anual",
  blocker: "a política permite até 10%",
  caseId: "0b1f7a2e-0000-4000-8000-000000000000",
  nomeDoCliente: "Maria Aparecida de Souza",
  link: "https://crm.exemplo.com.br/app/ai/cases?caso=0b1f7a2e-0000-4000-8000-000000000000",
  respostaWhatsappHabilitada: true,
  citacaoHabilitada: true,
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * O corpo SEM a linha do link. O endereço ainda carrega o id (`?caso=<uuid>`) —
 * o atalho curto `/c/<código>` do plano da issue depende de rota pública e de
 * coluna no banco, e não entra neste conserto. O que se prova aqui é o TEXTO
 * que a equipe lê: ele não repete o UUID para ninguém digitar.
 */
function corpoSemLink(texto: string): string {
  return texto
    .split("\n")
    .filter((linha) => !/^Abrir:|^Abra/.test(linha.trim()))
    .join("\n");
}

describe("codigoCurtoDoCaso", () => {
  it("deriva quatro caracteres do id, em caixa alta, e é estável", () => {
    expect(codigoCurtoDoCaso(BASE.caseId)).toBe("#0B1F");
    expect(codigoCurtoDoCaso(BASE.caseId)).toBe(codigoCurtoDoCaso(BASE.caseId));
  });

  it("não inventa código para id ausente ou sem hexa suficiente", () => {
    expect(codigoCurtoDoCaso(null)).toBe("");
    expect(codigoCurtoDoCaso("")).toBe("");
    expect(codigoCurtoDoCaso("zz")).toBe("");
  });
});

describe("montarAvisoDeCaso sem UUID", () => {
  it("não carrega o UUID em nenhuma linha do corpo", () => {
    const texto = montarAvisoDeCaso(BASE);
    expect(corpoSemLink(texto)).not.toMatch(UUID);
    expect(corpoSemLink(texto)).not.toContain(BASE.caseId);
  });

  it("nomeia o caso pelo código curto e ensina a citar esta mensagem", () => {
    const texto = montarAvisoDeCaso(BASE);
    expect(texto).toContain("Caso: #0B1F");
    expect(texto).toContain("Responda citando esta mensagem, só com a orientação.");
    expect(texto).toContain("Para perguntar ao cliente, comece a resposta com ?.");
  });

  it("sem citação, ensina o comando sem id — a resolução é pela entrega do aviso", () => {
    const texto = montarAvisoDeCaso({ ...BASE, citacaoHabilitada: false });
    expect(texto).toContain(
      "Sem citação, envie RESPONDER e a orientação, ou PERGUNTAR e a pergunta ao cliente.",
    );
    expect(corpoSemLink(texto)).not.toMatch(UUID);
  });

  it("o aviso de atualização também não repete o id do evento", () => {
    const eventId = "88888888-8888-4888-8888-888888888888";
    const texto = montarAvisoDeCaso({
      ...BASE,
      atualizacao: { eventId, ask: "Qual opção?", info: "Primeira" },
    });
    expect(corpoSemLink(texto)).not.toMatch(UUID);
    expect(corpoSemLink(texto)).not.toContain(eventId);
    expect(texto).toContain("Pergunta da equipe: Qual opção?");
  });
});

describe("parseComandoSemId", () => {
  it("lê os dois comandos sem id e mapeia para as ações da RPC", () => {
    expect(parseComandoSemId("RESPONDER A escola confirmou o tamanho G.")).toEqual({
      action: "resolved",
      body: "A escola confirmou o tamanho G.",
    });
    expect(parseComandoSemId("PERGUNTAR Qual tamanho você quer?")).toEqual({
      action: "need_lead_info",
      body: "Qual tamanho você quer?",
    });
  });

  it("recusa comando vazio, ATUALIZACAO solta e texto comum", () => {
    expect(parseComandoSemId("RESPONDER")).toBeNull();
    expect(parseComandoSemId("RESPONDER   ")).toBeNull();
    expect(parseComandoSemId("RESPONDER ATUALIZACAO Autorizado")).toBeNull();
    expect(parseComandoSemId("bom dia, tudo certo?")).toBeNull();
    expect(parseComandoSemId(null)).toBeNull();
  });
});
