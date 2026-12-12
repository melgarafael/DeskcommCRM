/**
 * O BOTÃO QUE O TEXTO DE `evento_fora_do_canal` MANDA APERTAR — prova pela tela.
 *
 * ─── Por que este arquivo existe ────────────────────────────────────────────
 *
 * O motivo `evento_fora_do_canal` (`MOTIVO_LEGIVEL`, em
 * `lib/conversoes/estado-da-conexao.ts`) diz à pessoa: "Para tentar de novo, use
 * o botão “Verificar ou tentar novamente”". A segunda auditoria do evento da
 * página (#5190) apontou que isso só estava conferido lendo o texto dos
 * arquivos: uma leitura de arquivo passa mesmo quando o botão deixa de ser
 * montado na linha, ou quando o pedido dele vai para o lugar errado.
 *
 * Aqui a prova é de COMPORTAMENTO, na tela que a pessoa usa: o Histórico de
 * envios é renderizado com um evento de etapa da Meta parado nesse motivo, a
 * linha é aberta, o botão é apertado, e o pedido que sai é conferido — rota,
 * negócio e a chave `MetaEtapa:<uuid>` do livro-razão.
 *
 * ─── O que NÃO é dublê aqui ─────────────────────────────────────────────────
 *
 * `_reprocessar` (o botão) e `_linkDoNegocio` são os de verdade. O teste
 * vizinho `conversoes-google-destino-regra-ui.test.tsx` troca os dois por nada,
 * porque olha outra coisa; aqui eles são o próprio assunto.
 *
 * ─── Rede ───────────────────────────────────────────────────────────────────
 *
 * O `fetch` responde AQUI, de mentira, antes de a tela existir. Nenhum caso
 * deste arquivo alcança a rede, nem com o código sabotado: sem o botão, o
 * vermelho vem de não achar o botão; com o botão pedindo outra coisa, vem da
 * asserção do pedido.
 *
 * Roda com: pnpm vitest run tests/unit/conversoes-historico-reprocessa-etapa-da-meta.test.tsx
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { HistoricoDeEnvios } from "@/app/app/settings/conversoes/_historico";
import { MOTIVO_LEGIVEL } from "@/lib/conversoes/estado-da-conexao";
import { lerFiltros, type LinhaDoHistorico } from "@/lib/conversoes/historico";

const mock = vi.hoisted(() => ({ atualizar: vi.fn(), sucesso: vi.fn(), erro: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mock.atualizar }) }));
vi.mock("sonner", () => ({ toast: { success: mock.sucesso, error: mock.erro } }));

// Identificadores inventados para este arquivo.
const NEGOCIO = "0d6f6f3a-58c1-4b7e-9a44-2f1c5e8b7a10";
const ETAPA = "7c1e2a94-3b5d-4f60-8e21-9a0b4c6d8e2f";
const EVENTO = `MetaEtapa:${ETAPA}`;
const BOTAO = "Verificar ou tentar novamente";

/** A linha do livro-razão de um evento de etapa da Meta parado em `evento_fora_do_canal`. */
const linhaParada: LinhaDoHistorico = {
  id: "envio-parado",
  leadId: NEGOCIO,
  tituloDoLead: "Orçamento da cozinha",
  plataforma: "meta_ads",
  evento: EVENTO,
  status: "skipped",
  motivo: "evento_fora_do_canal",
  detalhe: null,
  eventoId: `${NEGOCIO}:${EVENTO}`,
  protocolo: null,
  acaoGoogle: null,
  googleCustomerId: null,
  valorCentavos: null,
  moeda: null,
  ocorridoEm: "2026-12-01T13:00:00Z",
  tentadoEm: "2026-12-01T13:00:05Z",
};

function abrirOHistorico(linhas: LinhaDoHistorico[]) {
  render(
    <HistoricoDeEnvios
      linhas={linhas}
      total={linhas.length}
      filtros={lerFiltros({})}
      regras={[{ eventName: EVENTO, label: "Qualificado" }]}
      idioma="pt-BR"
    />,
  );
}

/** A pessoa abre a linha clicando nela; os detalhes ficam fechados até lá. */
function abrirALinha(linha: HTMLElement) {
  fireEvent.click(within(linha).getByText("Entrada na etapa Qualificado"));
  expect(within(linha).getByRole("group")).toHaveAttribute("open");
}

let pedidos: MockInstance<typeof fetch>;

beforeEach(() => {
  vi.clearAllMocks();
  // Resposta local desde o começo: a rota real devolve `{ data: { queued } }`.
  pedidos = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ data: { queued: true } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Histórico de envios: evento de etapa da Meta parado em `evento_fora_do_canal`", () => {
  it("mostra o motivo, oferece o botão que o motivo manda apertar e o clique pede a nova tentativa DESSE evento", async () => {
    abrirOHistorico([linhaParada]);
    const linha = screen.getByRole("listitem");
    abrirALinha(linha);

    // O motivo aparece inteiro, e é ele que nomeia o botão.
    const motivo = MOTIVO_LEGIVEL["evento_fora_do_canal"]!;
    expect(motivo).toContain(`use o botão “${BOTAO}”`);
    expect(within(linha).getByText(motivo)).toBeInTheDocument();

    // O botão existe NA MESMA linha, com o nome que o motivo usa.
    const botao = within(linha).getByRole("button", { name: BOTAO });
    expect(pedidos).not.toHaveBeenCalled();

    fireEvent.click(botao);

    await waitFor(() => expect(pedidos).toHaveBeenCalledTimes(1));
    // A rota é a do negócio da linha, e a chave do evento vai codificada: os
    // dois-pontos de `MetaEtapa:<uuid>` viram `%3A`. Sem `event_name` a rota
    // reprocessaria a VENDA (`Purchase`), que é outro registro.
    expect(pedidos).toHaveBeenCalledWith(
      `/api/v1/leads/${NEGOCIO}/conversion/retry?event_name=MetaEtapa%3A${ETAPA}`,
      { method: "POST" },
    );

    // O laço fecha na tela: aviso de agendado e a lista é lida de novo.
    await waitFor(() =>
      expect(mock.sucesso).toHaveBeenCalledWith(
        "Reprocessamento agendado. Acompanhe o resultado nesta tela.",
      ),
    );
    expect(mock.atualizar).toHaveBeenCalledTimes(1);
    expect(mock.erro).not.toHaveBeenCalled();
  });

  it("a linha já entregue do mesmo evento não oferece nova tentativa", () => {
    abrirOHistorico([{ ...linhaParada, id: "envio-entregue", status: "sent", motivo: null }]);
    const linha = screen.getByRole("listitem");
    abrirALinha(linha);

    expect(within(linha).queryByRole("button", { name: BOTAO })).not.toBeInTheDocument();
    expect(pedidos).not.toHaveBeenCalled();
  });
});
