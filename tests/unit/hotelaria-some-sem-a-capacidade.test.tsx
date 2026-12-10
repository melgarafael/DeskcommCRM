/**
 * Hotelaria desligada por padrão, na TELA de automações (T5 do plano da hotelaria).
 *
 * A organização que não é hotel (o padrão de toda instalação) não vê os sete
 * gatilhos `hotelaria.*` no seletor de gatilho nem as variáveis `{{reserva.*}}`
 * no seletor de variável. Com a capacidade `hotelaria` ligada, vê os dois. A
 * regra JÁ salva com um gatilho de hotelaria continua mostrando o gatilho.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({ capacidades: [] as string[] }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useCapacidadesLigadas: () => estado.capacidades,
}));

import { SeletorDeVariavel } from "@/components/variaveis/SeletorDeVariavel";
import { TRIGGER_LABELS, gatilhoOferecido, type TriggerEvent } from "@/app/app/webhooks/_components/labels";
import { GATILHOS_DA_HOTELARIA } from "@/lib/hotelaria/gatilhos";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { TRIGGER_EVENTS } from "@/lib/schemas/webhooks";

afterEach(cleanup);

function naTela(filho: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <IdiomaProvider locale="pt-BR">{filho}</IdiomaProvider>
    </QueryClientProvider>
  );
}

async function itensDoSeletor(): Promise<string[]> {
  const user = userEvent.setup();
  render(naTela(<SeletorDeVariavel fonte="automacao" onInserir={() => {}} />));
  await user.click(screen.getByRole("button", { name: "Inserir variável" }));
  const lista = screen.getByRole("dialog", { name: "Inserir variável" });
  return within(lista)
    .queryAllByRole("button")
    .map((b) => b.textContent ?? "");
}

describe("hotelaria some sem a capacidade", () => {
  it("o seletor de gatilho não oferece os sete sem a capacidade, e oferece com ela", () => {
    const semHotel = TRIGGER_EVENTS.filter((ev) => gatilhoOferecido(ev, []));
    for (const g of GATILHOS_DA_HOTELARIA) expect(semHotel, g).not.toContain(g);
    const comHotel = TRIGGER_EVENTS.filter((ev) => gatilhoOferecido(ev, ["hotelaria"]));
    for (const g of GATILHOS_DA_HOTELARIA) expect(comHotel, g).toContain(g);
  });

  it("a regra já salva com gatilho de hotelaria continua mostrando o gatilho", () => {
    expect(gatilhoOferecido("hotelaria.checkin" as TriggerEvent, [], "hotelaria.checkin")).toBe(true);
  });

  it("os sete têm rótulo na tela", () => {
    for (const g of GATILHOS_DA_HOTELARIA) expect(TRIGGER_LABELS[g as TriggerEvent], g).toBeTruthy();
  });

  it("sem a capacidade, o seletor de variável não mostra {{reserva.*}}", async () => {
    estado.capacidades = [];
    const itens = await itensDoSeletor();
    expect(itens.length).toBeGreaterThan(0);
    expect(itens.filter((t) => t.includes("reserva."))).toEqual([]);
  });

  it("com a capacidade, mostra as cinco no grupo Hospedagem", async () => {
    estado.capacidades = ["hotelaria"];
    const itens = await itensDoSeletor();
    expect(itens.filter((t) => t.includes("{{reserva.")).length).toBe(5);
    expect(screen.getByText("Hospedagem")).toBeTruthy();
  });
});
