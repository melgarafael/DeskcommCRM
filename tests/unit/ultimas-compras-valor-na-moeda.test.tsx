/**
 * O dinheiro de "Últimas compras" segue a MOEDA, não o idioma do painel (doc 597).
 *
 * A regra é a de `lib/money.ts` ("Por que a moeda escolhe o formato"): o painel em
 * espanhol é `es` sem país, e escrever pelo idioma daria `1234,56 BRL` a quem vende
 * em real. O valor único e a mensalidade da mesma linha saem iguais, em qualquer
 * idioma do painel — na 1.180.0 o valor único seguia o idioma e a mensalidade, a
 * moeda, e a linha escrevia o mesmo dinheiro de dois jeitos.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { UltimasCompras } from "@/components/contacts/UltimasCompras";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { montarCompras } from "@/lib/leads/compras-do-contato";

function compraEm(currency: string) {
  return montarCompras([
    {
      id: "l-1",
      pipeline_id: "p-1",
      title: "Pacote Miami",
      status: "won",
      value_cents: 123_456,
      recurring_value_cents: 123_456,
      recurring_period: "monthly",
      currency,
      closed_at: "2026-05-10T12:00:00Z",
      custom_fields: {},
      crm_pipelines: { settings: { fields: [] } },
    },
  ]);
}

/** O `Intl` separa símbolo e número com espaço inquebrável; a régua é o texto lido. */
const texto = (el: HTMLElement) => (el.textContent ?? "").replace(/\s/g, " ");

describe("Últimas compras escreve o dinheiro no formato da moeda", () => {
  it.each([
    { locale: "pt-BR", currency: "USD", valor: "$1,234.56" },
    { locale: "en", currency: "USD", valor: "$1,234.56" },
    { locale: "es", currency: "USD", valor: "$1,234.56" },
    { locale: "pt-BR", currency: "BRL", valor: "R$ 1.234,56" },
    { locale: "en", currency: "BRL", valor: "R$ 1.234,56" },
    { locale: "es", currency: "BRL", valor: "R$ 1.234,56" },
  ])("$currency no painel em $locale: valor e mensalidade saem $valor", async ({ locale, currency, valor }) => {
    render(
      <IdiomaProvider locale={locale}>
        <UltimasCompras compras={compraEm(currency)} />
      </IdiomaProvider>,
    );
    const linha = await screen.findByTestId("compra-valor");
    const mensalidade = screen.getByTestId("compra-recorrente");
    expect(texto(linha).startsWith(valor)).toBe(true);
    expect(texto(mensalidade)).toContain(valor);
    // Controle: o mesmo número escrito do outro jeito não pode aparecer na linha.
    expect(texto(linha)).not.toMatch(currency === "USD" ? /US\$|1\.234,56/ : /1,234\.56|BRL/);
  });

  it("sem valor, a linha mostra — (e não R$ 0,00)", async () => {
    const [compra] = compraEm("USD");
    render(
      <IdiomaProvider locale="pt-BR">
        <UltimasCompras compras={[{ ...compra!, value_cents: null, recurring_value_cents: null }]} />
      </IdiomaProvider>,
    );
    expect(texto(await screen.findByTestId("compra-valor"))).toBe("—");
  });
});
