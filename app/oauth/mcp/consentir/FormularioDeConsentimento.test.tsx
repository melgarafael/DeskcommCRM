/**
 * `mcp:write` libera ferramentas que ENVIAM ao cliente da empresa
 * (`crm_send_whatsapp_message`, `crm_send_material`). A tela de consentimento
 * tem de dizer isso quando oferece escrita — e não dizer quando não oferece.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useT: () => (texto: string) => texto }));

import { TEXTOS_MCP_OAUTH } from "@/lib/i18n/mcp-oauth";

import { FormularioDeConsentimento } from "./FormularioDeConsentimento";

const AVISO = "E enviar mensagens de WhatsApp e materiais diretamente aos seus clientes, em nome da empresa.";

function formulario(escritaOferecida: boolean) {
  return (
    <FormularioDeConsentimento
      pedido={{
        response_type: "code",
        client_id: `dcc_${"a".repeat(32)}`,
        redirect_uri: "https://chatgpt.com/cb",
        code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        code_challenge_method: "S256",
      }}
      nomeDoAplicativo="ChatGPT"
      hostDeVolta="chatgpt.com"
      organizacoes={[{ id: "o1", nome: "Loja" }]}
      escritaOferecida={escritaOferecida}
      email="admin@loja.test"
    />
  );
}

function tela(escritaOferecida: boolean): string {
  return renderToStaticMarkup(formulario(escritaOferecida));
}

describe("consentimento: o que 'Ler e alterar' permite", () => {
  it("com escrita oferecida, diz que o aplicativo poderá enviar mensagens e materiais aos clientes", () => {
    expect(tela(true)).toContain(AVISO);
  });

  it("só leitura não fala de envio", () => {
    expect(tela(false)).not.toContain("enviar mensagens");
  });

  it("o aviso tem tradução", () => {
    expect(TEXTOS_MCP_OAUTH[AVISO].es).toContain("enviar mensajes de WhatsApp");
  });
});

/**
 * #5313, doc de decisão 442 (opção B): gravar a ficha direto e comandar o
 * atendimento é uma CAIXA À PARTE, desmarcada de fábrica. "Ler e alterar"
 * sozinho envia `escrita_direta: false`; só quem marca a caixa envia `true`.
 */
const CAIXA = "Também gravar a ficha direto e comandar o atendimento";
const DESCRICAO_DA_CAIXA =
  "Grava a ficha do cliente na hora, sem proposta para confirmar, e deixa pausar, retomar, encerrar e reabrir o atendimento das conversas.";

describe("consentimento: a caixa à parte de escrita direta (#5313)", () => {
  afterEach(() => vi.unstubAllGlobals());

  function corpoEnviadoAoPermitir(): Record<string, unknown> {
    const fetchFalso = vi.fn().mockResolvedValue({ ok: false, json: async () => null });
    vi.stubGlobal("fetch", fetchFalso);
    fireEvent.click(screen.getByRole("button", { name: "Permitir" }));
    expect(fetchFalso).toHaveBeenCalledTimes(1);
    return JSON.parse((fetchFalso.mock.calls[0]![1] as { body: string }).body) as Record<string, unknown>;
  }

  it("aparece com o texto e a descrição, e nasce DESMARCADA", () => {
    render(formulario(true));
    const caixa = screen.getByTestId("consentimento-escrita-direta");
    expect(caixa).toHaveAccessibleName(new RegExp(CAIXA));
    expect(caixa).not.toBeChecked();
    expect(caixa).toBeEnabled();
    expect(screen.getByTestId("consentimento-escrita-nos-dados")).toHaveTextContent(DESCRICAO_DA_CAIXA);
  });

  it("'Ler e alterar' sem marcar a caixa envia escrita_direta: false", () => {
    render(formulario(true));
    const corpo = corpoEnviadoAoPermitir();
    expect(corpo.acesso).toBe("leitura_e_escrita");
    expect(corpo.escrita_direta).toBe(false);
  });

  it("marcar a caixa envia escrita_direta: true", () => {
    render(formulario(true));
    fireEvent.click(screen.getByTestId("consentimento-escrita-direta"));
    const corpo = corpoEnviadoAoPermitir();
    expect(corpo.acesso).toBe("leitura_e_escrita");
    expect(corpo.escrita_direta).toBe(true);
  });

  it("voltar para 'Somente ler' desmarca e desativa a caixa", () => {
    render(formulario(true));
    const caixa = screen.getByTestId("consentimento-escrita-direta");
    fireEvent.click(caixa);
    expect(caixa).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: /Somente ler/ }));
    expect(caixa).not.toBeChecked();
    expect(caixa).toBeDisabled();
    expect(corpoEnviadoAoPermitir().escrita_direta).toBe(false);
  });

  it("sem escrita oferecida, a caixa não aparece", () => {
    expect(tela(false)).not.toContain("consentimento-escrita-direta");
  });

  it("a caixa e a descrição têm tradução", () => {
    expect(TEXTOS_MCP_OAUTH[CAIXA].es).toContain("guardar la ficha");
    expect(TEXTOS_MCP_OAUTH[DESCRICAO_DA_CAIXA].es).toContain("sin propuesta");
  });
});
