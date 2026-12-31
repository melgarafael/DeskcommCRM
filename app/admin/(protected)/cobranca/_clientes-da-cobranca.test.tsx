/**
 * A TABELA DE CLIENTES DE /admin/cobranca ROLA DENTRO DE SI, SEM ALARGAR O DOCUMENTO (#6522).
 *
 * Medido em 375 px no Chromium, sobre a réplica do DOM com o CSS compilado do
 * repo: o `<main>` já tinha `overflow-x-hidden`, mas o
 * `documentElement.scrollWidth` passava de 375 px porque o
 * `<span className="sr-only">` do último cabeçalho é `position: absolute` e,
 * sem um ancestral posicionado dentro do contêiner de rolagem, escapa do
 * recorte e ancora no documento. O invólucro certo junta `overflow-x-auto`
 * (a tabela rola dentro dele) com `relative` (o absolute fica contido na caixa
 * que rola).
 *
 * O jsdom não calcula layout, então esta catraca prende o CONTRATO de classes;
 * a geometria de verdade foi medida no Chromium: com o invólucro só
 * `overflow-x-auto`, `scrollWidth` do documento = 505 contra `clientWidth` 375;
 * com `relative overflow-x-auto`, 375 contra 375, e a rolagem interna continua
 * (scrollWidth 519 contra clientWidth 343 do contêiner).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/admin/cobranca",
  useSearchParams: () => new URLSearchParams("aba=clientes&pagina=1"),
}));

import { ClientesDaCobranca, type ClienteDaTela } from "./_clientes-da-cobranca";

function classes(el: Element | null): string[] {
  if (!el) throw new Error("elemento ausente — a estrutura da tabela mudou");
  return (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

const AGORA = new Date("2026-12-19T12:00:00.000Z");

const CLIENTE: ClienteDaTela = {
  id: "org-1",
  display_name: "Clínica Sorriso Ltda",
  cobranca_assinaturas: {
    plano_id: "plano-basico",
    plano_agendado_id: null,
    estado: "em_atraso",
    trial_ate: null,
    prazo_extra_ate: null,
    proximo_vencimento: "2026-12-10",
    relida_em: "2026-12-19T10:00:00.000Z",
    ultimo_erro: null,
    provedor: "asaas",
    vencida_desde: "2026-12-11",
    link_de_pagamento: "https://pay.exemplo.test/abc",
  },
};

function renderizar(pagantes: ClienteDaTela[] = [CLIENTE], totalDeClientes = 25) {
  return render(
    <ClientesDaCobranca
      pagantes={pagantes}
      totalDeClientes={totalDeClientes}
      pagina={1}
      tamanho={20}
      nomeDoPlano={new Map([["plano-basico", "Básico"]])}
      idioma="pt-BR"
      agora={AGORA}
    />,
  );
}

afterEach(cleanup);

describe("Cobrança › Clientes — a tabela rola dentro do contêiner, sem alargar o documento (#6522)", () => {
  it("a tabela tem contêiner com rolagem horizontal própria", () => {
    renderizar();
    const tabela = screen.getByRole("table");
    const involucro = tabela.parentElement;

    expect(classes(involucro)).toContain("overflow-x-auto");
    expect(involucro?.contains(tabela)).toBe(true);
    expect(classes(tabela)).toContain("w-full");
  });

  it("o contêiner é ancestral posicionado: o `sr-only` absoluto não escapa do recorte e não alarga o documento", () => {
    renderizar();
    const tabela = screen.getByRole("table");
    const involucro = tabela.parentElement;

    // O último `<th>` esconde "Abrir" num span `sr-only` (position: absolute).
    // Sem `relative` no invólucro, o span se ancora no documento, fora do
    // overflow-x-auto, e o `documentElement.scrollWidth` cresce em 375 px.
    const escondido = tabela.querySelector("thead .sr-only");
    expect(escondido).not.toBeNull();
    expect(classes(escondido)).toContain("sr-only");
    expect(classes(involucro)).toContain("relative");
    expect(involucro?.contains(escondido)).toBe(true);
  });

  it("a paginação e as contagens continuam as mesmas", () => {
    renderizar();
    expect(screen.getByTestId("paginacao-resumo")).toHaveTextContent("Mostrando 1–20 de 25");
    expect(screen.getByRole("button", { name: "Próxima página" })).toBeInTheDocument();
    expect(screen.getByText("Clínica Sorriso Ltda")).toBeInTheDocument();
    // O rodapé continua dentro do contêiner, como antes do conserto.
    const tabela = screen.getByRole("table");
    expect(screen.getByTestId("paginacao").parentElement).toBe(tabela.parentElement);
  });
});
