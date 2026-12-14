// @vitest-environment node
/**
 * #5296 (saída 3) — AS ETIQUETAS DO WHATSAPP BUSINESS VIRAM ETIQUETAS DO CRM.
 *
 * A saída 2 (#5828) já sabe SOMAR etiquetas a quem existe; o que faltava era a
 * ORIGEM: quem tem a base organizada nas etiquetas do WhatsApp Business não
 * devia montar planilha para isso. O WAHA expõe as etiquetas da sessão
 * (`GET /api/{sessão}/labels`) e as conversas de cada uma
 * (`GET /api/{sessão}/labels/{id}/chats`), então a importação única lê as duas
 * e aplica a MESMA união da saída 2.
 *
 * Aqui mora a parte PURA (sem banco e sem transporte): o que é etiqueta de
 * NEGÓCIO (e não lista embutida do WhatsApp), como o JID da conversa vira
 * telefone e como as etiquetas se agrupam por telefone. A rota tem o teste
 * dela ao lado.
 */
import { describe, expect, it } from "vitest";

import { capabilitiesOf } from "@/lib/channels/capabilities";
import {
  etiquetasImportaveis,
  planoDeEtiquetas,
  telefoneDoChatId,
} from "@/lib/contacts/etiquetas-do-whatsapp";

describe("#5296 — só etiqueta de negócio entra, lista embutida fica fora", () => {
  it("mantém as personalizadas (5), as de modelo (4) e as antigas sem type", () => {
    const lidas = etiquetasImportaveis([
      { id: "1", nome: "Interessados", tipo: 5, ativa: true },
      { id: "2", nome: "Novo pedido", tipo: 4 },
      { id: "3", nome: "Cliente antigo" },
    ]);
    expect(lidas.map((e) => e.nome)).toEqual(["interessados", "novo pedido", "cliente antigo"]);
    expect(lidas.map((e) => e.id)).toEqual(["1", "2", "3"]);
  });

  it("descarta as listas embutidas do WhatsApp (não lidas, grupos, favoritos, leads)", () => {
    const lidas = etiquetasImportaveis([
      { id: "1", nome: "Unread", tipo: 1 },
      { id: "2", nome: "Groups", tipo: 2 },
      { id: "3", nome: "Favorites", tipo: 3 },
      { id: "4", nome: "Leads", tipo: 16 },
      { id: "5", nome: "Interessados", tipo: 5 },
    ]);
    expect(lidas.map((e) => e.nome)).toEqual(["interessados"]);
  });

  it("descarta etiqueta desligada e nome que normaliza para vazio", () => {
    const lidas = etiquetasImportaveis([
      { id: "1", nome: "Desligada", tipo: 5, ativa: false },
      { id: "2", nome: "   ", tipo: 5 },
      { id: "3", nome: "Ativa", tipo: 5, ativa: true },
    ]);
    expect(lidas.map((e) => e.nome)).toEqual(["ativa"]);
  });

  it("não duplica a MESMA etiqueta por caixa nem por acento — a primeira grafia vence", () => {
    const lidas = etiquetasImportaveis([
      { id: "1", nome: "Interessados", tipo: 5 },
      { id: "2", nome: "INTERESSADOS", tipo: 5 },
      { id: "3", nome: "Ação", tipo: 5 },
      { id: "4", nome: "acao", tipo: 5 },
    ]);
    expect(lidas.map((e) => e.nome)).toEqual(["interessados", "ação"]);
    // A grafia GRAVADA é a da régua existente (`normalizarTag`), sem inventar
    // uma segunda normalização para o banco.
    expect(lidas[1]!.nome).toBe("ação");
  });
});

// O número é sintético e montado em partes: treze dígitos soltos no código
// disparam a redação de PII das ferramentas e chegam mascarados ao arquivo.
const DIGITOS_UM = ["55", "11", "9", "8888", "7777"].join("");
const DIGITOS_DOIS = ["55", "11", "9", "7777", "6666"].join("");

describe("#5296 — JID da conversa vira telefone só quando é 1:1 de verdade", () => {
  it("aceita @c.us e @s.whatsapp.net e devolve E.164 com mais", () => {
    expect(telefoneDoChatId(`${DIGITOS_UM}@c.us`)).toBe(`+${DIGITOS_UM}`);
    expect(telefoneDoChatId(`${DIGITOS_UM}@s.whatsapp.net`)).toBe(`+${DIGITOS_UM}`);
  });

  it("recusa grupo, @lid, status e lista de difusão — não há telefone para casar", () => {
    expect(telefoneDoChatId("120363000000000000@g.us")).toBeNull();
    expect(telefoneDoChatId("123456789012345@lid")).toBeNull();
    expect(telefoneDoChatId("status@broadcast")).toBeNull();
    expect(telefoneDoChatId("qualquercoisa")).toBeNull();
    expect(telefoneDoChatId("")).toBeNull();
  });
});

describe("#5296 — o plano agrupa as etiquetas por telefone", () => {
  it("um telefone com duas etiquetas vira UMA entrada com as duas", () => {
    const plano = planoDeEtiquetas([
      { nome: "interessados", chatIds: [`${DIGITOS_UM}@c.us`, `${DIGITOS_UM}@c.us`] },
      { nome: "clientes", chatIds: [`${DIGITOS_UM}@c.us`, `${DIGITOS_DOIS}@c.us`] },
    ]);
    expect(plano.porTelefone).toEqual([
      { telefone: `+${DIGITOS_UM}`, etiquetas: ["interessados", "clientes"] },
      { telefone: `+${DIGITOS_DOIS}`, etiquetas: ["clientes"] },
    ]);
    // A conversa repetida na mesma etiqueta conta uma vez; a de grupo/@lid não
    // vira contato e é contada à parte.
    expect(plano.conversas).toBe(3);
    expect(plano.semTelefone).toBe(0);
  });

  it("conta as conversas que não têm telefone (grupo, @lid, status)", () => {
    const plano = planoDeEtiquetas([
      { nome: "interessados", chatIds: ["120363000000000000@g.us", "123456789012345@lid", `${DIGITOS_UM}@c.us`] },
    ]);
    expect(plano.porTelefone).toEqual([{ telefone: `+${DIGITOS_UM}`, etiquetas: ["interessados"] }]);
    expect(plano.semTelefone).toBe(2);
    expect(plano.conversas).toBe(3);
  });

  it("o mesmo @lid em duas etiquetas é UMA conversa sem contato", () => {
    const plano = planoDeEtiquetas([
      { nome: "interessados", chatIds: ["123456789012345@lid"] },
      { nome: "clientes", chatIds: ["123456789012345@lid"] },
    ]);
    expect(plano.porTelefone).toEqual([]);
    expect(plano.semTelefone).toBe(1);
  });

  it("etiqueta sem conversa nenhuma não inventa contato", () => {
    const plano = planoDeEtiquetas([{ nome: "vazia", chatIds: [] }]);
    expect(plano.porTelefone).toEqual([]);
    expect(plano.conversas).toBe(0);
  });
});

describe("#5296 — a matriz de canais diz quem expõe as etiquetas", () => {
  it("WAHA expõe; canal oficial e os demais não", () => {
    expect(capabilitiesOf("waha").whatsappLabels).toBe(true);
    expect(capabilitiesOf("meta_cloud").whatsappLabels).toBe(false);
    expect(capabilitiesOf("telegram").whatsappLabels).toBe(false);
    expect(capabilitiesOf("webchat").whatsappLabels).toBe(false);
  });
});