/**
 * O MODO SIMPLES DO EDITOR NUNCA LIGA ESCRITA (#5431, doc 434).
 *
 * No simples a lista de ferramentas do servidor do agente nasce aberta e o
 * clique na caixa é a escolha de LEITURA — sem o seletor Leitura/Escrita. O
 * risco é o simples marcar o que pode alterar dados no sistema do cliente sem
 * que a pessoa tenha visto essa escolha. Cada caso cobra uma volta disso:
 *
 *  1. ferramenta que o servidor DECLARA leitura se marca, e grava `leitura`;
 *  2. ferramenta SEM declaração não se marca no simples (`somenteLeitura`
 *     ausente não é leitura — era `!== false`, e passava);
 *  3. o simples nunca grava `escrita`, e não oferece o seletor nem o nome à mão;
 *  4. o contador do cartão conta o que está marcado.
 *
 * As actions são a fronteira mockada: a permissão e a listagem de verdade têm
 * teste próprio.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const acoes = vi.hoisted(() => ({
  listarServidores: vi.fn(),
  listarFerramentas: vi.fn(),
}));

vi.mock("@/app/actions/agents/servidoresMcpDoAgente", () => ({
  listarServidoresMcpDoAgente: acoes.listarServidores,
  listarFerramentasDoServidorMcpDoAgente: acoes.listarFerramentas,
  descobrirOauthDoServidor: vi.fn(),
  removerServidorMcpDoAgente: vi.fn(),
  salvarServidorMcpDoAgente: vi.fn(),
}));
// `t` devolve a chave: o texto lido aqui é o português que a tela mostra.
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ServidoresMcpDoAgente } from "@/app/app/ai/agents/[id]/_components/ServidoresMcpDoAgente";

const AGENTE = "44444444-4444-4444-8444-444444444444";
const SERVIDOR = "55555555-5555-4555-8555-555555555555";

const NO_AR = {
  id: SERVIDOR,
  slug: "erp",
  nome: "ERP da loja",
  ativo: true,
  modo: "oauth_por_contato",
  hosts: ["erp.example.com"],
  escritaDelegada: false,
  redirectUri: "https://crm.example.com/cb",
};

const FERRAMENTAS = [
  { name: "buscar_pedido", description: "Consulta um pedido.", somenteLeitura: true },
  { name: "cancelar_pedido", description: "Cancela um pedido.", somenteLeitura: false },
  { name: "sem_declaracao", description: "O servidor não disse." },
];

/** Controlado como no AgentForm: a segunda marcação parte da primeira. */
function Bancada({ inicial = [] as string[], simples = true }) {
  const [toolIds, setToolIds] = useState<string[]>(inicial);
  return (
    <>
      <ServidoresMcpDoAgente
        agentId={AGENTE}
        toolIds={toolIds}
        onChangeToolIds={setToolIds}
        simples={simples}
      />
      <output data-testid="tool-ids">{JSON.stringify(toolIds)}</output>
    </>
  );
}

const toolIds = () => JSON.parse(screen.getByTestId("tool-ids").textContent ?? "[]") as string[];
const caixa = (nome: string) => screen.getByRole("checkbox", { name: nome });

beforeEach(() => {
  acoes.listarServidores.mockResolvedValue({ ok: true, data: [NO_AR] });
  acoes.listarFerramentas.mockResolvedValue({
    ok: true,
    data: { origem: "servidor", ferramentas: FERRAMENTAS },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ferramentas do servidor do agente no modo simples", () => {
  it("ferramenta DECLARADA leitura se marca e grava `leitura`", async () => {
    render(<Bancada />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "buscar_pedido" }));
    expect(toolIds()).toEqual([`mcp_externo:${SERVIDOR}:leitura:buscar_pedido`]);
  });

  it("ferramenta SEM declaração e a declarada escrita não se marcam, e dizem onde marcar", async () => {
    render(<Bancada />);
    await screen.findByRole("checkbox", { name: "buscar_pedido" });
    expect(caixa("sem_declaracao")).toBeDisabled();
    expect(caixa("cancelar_pedido")).toBeDisabled();
    fireEvent.click(caixa("sem_declaracao"));
    expect(toolIds()).toEqual([]);
    expect(screen.getAllByText("Pode alterar dados: marque pelas configurações avançadas.")).toHaveLength(2);
  });

  it("nunca grava escrita: sem seletor de marca e sem nome digitado à mão", async () => {
    render(<Bancada />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "buscar_pedido" }));
    expect(toolIds().some((id) => id.includes(":escrita:"))).toBe(false);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Nome da ferramenta")).not.toBeInTheDocument();
  });

  it("uma escrita JÁ salva continua desmarcável no simples", async () => {
    render(<Bancada inicial={[`mcp_externo:${SERVIDOR}:escrita:cancelar_pedido`]} />);
    const marcada = await screen.findByRole("checkbox", { name: "cancelar_pedido" });
    expect(marcada).toBeChecked();
    expect(marcada).toBeEnabled();
    fireEvent.click(marcada);
    expect(toolIds()).toEqual([]);
  });

  it("o contador conta o que está marcado", async () => {
    render(<Bancada />);
    await waitFor(() => expect(screen.getByText(/0 ferramentas marcadas/)).toBeInTheDocument());
    fireEvent.click(await screen.findByRole("checkbox", { name: "buscar_pedido" }));
    expect(screen.getByText(/1 ferramentas marcadas/)).toBeInTheDocument();
  });

  it("no AVANÇADO a marca nasce escrita e o seletor aparece, como antes", async () => {
    render(<Bancada simples={false} />);
    fireEvent.click(await screen.findByTestId("ferramentas-servidor-erp"));
    fireEvent.click(await screen.findByRole("checkbox", { name: "sem_declaracao" }));
    expect(toolIds()).toEqual([`mcp_externo:${SERVIDOR}:escrita:sem_declaracao`]);
    expect(screen.getByLabelText("Marca desta ferramenta: sem_declaracao")).toBeInTheDocument();
  });

  it("`resposta pronta` é escolha do administrador, só para o que não altera dados", async () => {
    render(<Bancada simples={false} inicial={[
      `mcp_externo:${SERVIDOR}:leitura:buscar_pedido`,
      `mcp_externo:${SERVIDOR}:escrita:cancelar_pedido`,
    ]} />);
    fireEvent.click(await screen.findByTestId("ferramentas-servidor-erp"));
    const marca = await screen.findByLabelText("Marca desta ferramenta: buscar_pedido");
    const escrita = screen.getByLabelText("Marca desta ferramenta: cancelar_pedido");
    await waitFor(() => expect(escrita.querySelector('option[value="leitura"]')).toBeNull());
    expect(escrita.querySelector('option[value="resposta_pronta"]')).toBeNull();
    fireEvent.change(marca, { target: { value: "resposta_pronta" } });
    expect(toolIds()).toContain(`mcp_externo:${SERVIDOR}:resposta_pronta:buscar_pedido`);
    expect(screen.getByText(/saem como o sistema enviou/)).toBeInTheDocument();
  });
});
