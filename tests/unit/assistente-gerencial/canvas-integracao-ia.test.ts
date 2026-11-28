// Contratos estruturais independentes de formatação; a prova de comportamento está nos testes de componente.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (arquivo: string) => readFileSync(arquivo, "utf8").replace(/\s+/g, "");
const chat = ler("components/assistente-gerencial/AssistenteChat.tsx");
const sessao = ler("components/assistente-gerencial/mapa/MapaSessao.tsx");
const rota = ler("app/api/v1/assistente-gerencial/conversa/route.ts");
const automacao = ler(
  "app/app/webhooks/automacoes/[id]/_components/CanvasDaAutomacao.tsx",
);

describe("integração com a conversa atual e espaços salvos", () => {
  it("usa a rota gerencial existente e só envia o mapa na página do Assistente", () => {
    expect(chat).toContain('pathname.startsWith("/app/assistente/")');
    expect(chat).toContain("/api/v1/assistente-gerencial/conversa");
    expect(chat).toContain("mapa?.aplicarEdicaoIa(base,json.data.edicao.grafo,revisaoBase)");
    expect(rota).toContain("tools:{editar_mapa:");
    expect(rota).toContain("planoMapaSchema.safeParse");
  });
  it("rejeita resposta atrasada e inclui mudanças da IA no desfazer", () => {
    expect(sessao).toContain(
      "JSON.stringify(projetarMapa(estado.atual))!==JSON.stringify(acao.base)",
    );
    expect(sessao).toContain("returnincluirHistorico(estado,{...reconstruido,edges})");
    expect(chat).toContain("Apropostanãofoiaplicada");
  });
  it("não acessa as rotas do follow-up nem novos sistemas de salvamento", () => {
    expect(rota).not.toContain("/api/v1/assistente-gerencial/fluxo");
    expect(sessao).not.toMatch(/\blocalStorage\s*\./);
    expect(sessao).not.toMatch(/\bcreateClient\s*\(/);
  });
  it("o canvas de automação não depende da sessão exclusiva do Studio", () => {
    expect(automacao).not.toContain("useMapaSessao(");
    expect(automacao).toContain(
      'janelaAssistente.aberta&&janelaAssistente.lado==="direita"',
    );
  });
});
