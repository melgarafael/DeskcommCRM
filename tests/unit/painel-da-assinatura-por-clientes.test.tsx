/**
 * Plano vendido por CLIENTES ATENDIDOS. O painel de
 * «Plano e cobrança» mostra «x de N clientes» e a IA do plano em porcentagem —
 * nunca o custo em dólares, que é custo sem margem. Plano SEM cota segue
 * exatamente como antes (dólares), e isso também é medido aqui.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PainelDaAssinatura } from "@/components/cobranca/PainelDaAssinatura";
import type { DadosDoPainel } from "@/lib/cobranca/painel";

afterEach(cleanup);

const ASSINATURA: NonNullable<DadosDoPainel["assinatura"]> = {
  estado: "ativa", trial_ate: null, prazo_extra_ate: null, proximo_vencimento: null, vencida_desde: null,
  cancela_no_fim: false, modo: null, provedor: null, link_de_pagamento: null, assinaturas_vivas: 0, plano_agendado: null,
  periodo_pago_desde: null, troca_pagamento_url: null, troca_status: null, pagamento_inicial_pendente: false,
};
const PLANO = {
  id: "plano-empresa", nome: "Empresa · 3.000", preco_cents: 99900, moeda: "BRL", intervalo: "mes",
  max_assentos: 25, max_canais: 3, teto_ia_usd_cents: 75_000, cota_clientes_mes: 3000,
};
const DADOS: DadosDoPainel = {
  assinatura: ASSINATURA,
  plano: PLANO,
  uso: { assentos: 3, canais: 1 },
  gastoIaUsdCents: 34_500, // 46% de US$ 750
  clientesAtendidosNoMes: 1234,
  planosParaTroca: [],
  fuso: null,
  checkout: { provedor: null, documentoDoCadastro: null },
};

describe("PainelDaAssinatura — plano vendido por clientes", () => {
  it("mostra clientes atendidos contra a cota e a IA em porcentagem, sem dólares", () => {
    const { container } = render(<PainelDaAssinatura dados={DADOS} idioma="es" />);
    expect(container.querySelector('[data-uso="clientes"]')?.textContent).toBe("1.234 de 3.000");
    expect(container.querySelector('[data-uso="ia"]')?.textContent).toBe("46 % usado");
    expect(screen.getByText("Clientes atendidos en el mes")).toBeTruthy();
    expect(screen.getByText("IA del plan")).toBeTruthy();
    expect(container.textContent).not.toContain("US$");
    const barras = screen.getAllByRole("progressbar");
    expect(barras.map((b) => b.getAttribute("aria-valuenow"))).toEqual(["41", "46"]);
  });

  it("a barra passa a vermelha ao chegar ao teto, e não estoura a largura", () => {
    render(<PainelDaAssinatura dados={{ ...DADOS, gastoIaUsdCents: 90_000, clientesAtendidosNoMes: 3100 }} idioma="es" />);
    const [clientes, ia] = screen.getAllByRole("progressbar");
    expect(clientes!.getAttribute("aria-valuenow")).toBe("100");
    expect(ia!.getAttribute("aria-valuenow")).toBe("100");
    expect((ia!.firstElementChild as HTMLElement).className).toContain("bg-destructive");
  });

  it("diz até onde a IA atende, e muda a frase quando ela parou", () => {
    const { rerender } = render(<PainelDaAssinatura dados={{ ...DADOS, limiteDeClientes: 3300 }} idioma="es" />);
    expect(screen.getByTestId("limite-de-clientes").textContent).toContain("Al pasar de 3.300");
    // Entre a cota e a cortesia a IA ainda atende: a frase não pode dizer que parou.
    rerender(<PainelDaAssinatura dados={{ ...DADOS, limiteDeClientes: 3300, clientesAtendidosNoMes: 3299 }} idioma="es" />);
    expect(screen.getByTestId("limite-de-clientes").textContent).toContain("Al pasar de 3.300");
    rerender(<PainelDaAssinatura dados={{ ...DADOS, limiteDeClientes: 3300, clientesAtendidosNoMes: 3300 }} idioma="es" />);
    expect(screen.getByTestId("limite-de-clientes").textContent).toContain("La IA dejó de atender conversaciones nuevas");
    rerender(<PainelDaAssinatura dados={{ ...DADOS, limiteDeClientes: null }} idioma="es" />);
    expect(screen.queryByTestId("limite-de-clientes"), "nada corta: a frase some").toBeNull();
  });

  it("plano sem cota segue como antes: IA em dólares e sem linha de clientes", () => {
    const semCota: DadosDoPainel = { ...DADOS, plano: { ...PLANO, cota_clientes_mes: null }, clientesAtendidosNoMes: null };
    const { container } = render(<PainelDaAssinatura dados={semCota} idioma="pt-BR" />);
    expect(container.querySelector('[data-uso="clientes"]')).toBeNull();
    expect(container.querySelector('[data-uso="ia"]')?.textContent).toContain("US$");
    expect(screen.queryAllByRole("progressbar")).toEqual([]);
  });

  it("o preço do plano continua na tela", () => {
    const { container } = render(<PainelDaAssinatura dados={DADOS} idioma="pt-BR" />);
    expect(container.textContent).toContain("R$");
  });
});
