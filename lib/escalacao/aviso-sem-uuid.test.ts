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

  it("sem citação, ensina o comando com o código que o aviso mostra", () => {
    // O comando escrito à mão leva o código do aviso (`RESPONDER #0B1F …`):
    // é ele que diz DE QUAL caso é a orientação quando o mesmo número tem dois
    // casos abertos, e é o que separa comando de conversa de cliente.
    const texto = montarAvisoDeCaso({ ...BASE, citacaoHabilitada: false });
    expect(texto).toContain(
      "Sem citação, envie RESPONDER #0B1F e a orientação, ou PERGUNTAR #0B1F e a pergunta ao cliente.",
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
  it("lê os dois comandos com o CÓDIGO do aviso e mapeia para as ações da RPC", () => {
    expect(parseComandoSemId("RESPONDER #0B1F A escola confirmou o tamanho G.")).toEqual({
      action: "resolved",
      codigo: "#0B1F",
      body: "A escola confirmou o tamanho G.",
    });
    // O `#` é o que o aviso mostra; quem digita sem ele continua sendo lido, e
    // o código sai normalizado em caixa alta.
    expect(parseComandoSemId("perguntar 0b1f Qual tamanho você quer?")).toEqual({
      action: "need_lead_info",
      codigo: "#0B1F",
      body: "Qual tamanho você quer?",
    });
  });

  it("recusa comando sem código, ATUALIZACAO solta, corpo vazio e texto comum", () => {
    expect(parseComandoSemId("RESPONDER A escola confirmou o tamanho G.")).toBeNull();
    expect(parseComandoSemId("RESPONDER")).toBeNull();
    expect(parseComandoSemId("RESPONDER   ")).toBeNull();
    expect(parseComandoSemId("RESPONDER #0B1F")).toBeNull();
    expect(parseComandoSemId("RESPONDER #0B1F   ")).toBeNull();
    expect(parseComandoSemId("RESPONDER #0B1F ATUALIZACAO Autorizado")).toBeNull();
    expect(parseComandoSemId("bom dia, tudo certo?")).toBeNull();
    expect(parseComandoSemId(null)).toBeNull();
  });

  it("conversa que COMEÇA com o verbo não é comando (#5377)", () => {
    // Os dois defeitos medidos no PR: a resposta humana "responder depois,
    // estou no trânsito" e a pergunta de cliente "Perguntar uma coisa: …"
    // eram lidas como comando e a orientação ia para o caso errado.
    expect(parseComandoSemId("responder depois, estou no trânsito")).toBeNull();
    expect(parseComandoSemId("Responder com calma, por favor.")).toBeNull();
    expect(parseComandoSemId("Perguntar uma coisa: dá para remarcar a volta?")).toBeNull();
  });
});
