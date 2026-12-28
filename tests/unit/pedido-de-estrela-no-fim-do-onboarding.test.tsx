// @vitest-environment jsdom
/**
 * O pedido de estrela no fim da configuração inicial (`/onboarding/done`).
 *
 * PROVA NO NÍVEL DE COMPONENTE, e por que não pela tela: chegar a `noAr` pelo
 * navegador exige um agente PUBLICADO na organização do usuário, e nenhuma spec
 * do CI percorre o wizard até o fim (`vps-fresh-onboarding`, a que percorre,
 * fica de fora porque precisa de WAHA + Redis + Resend + Nuvemshop). O que se
 * vigia aqui é o que o pedido promete na tela: vem DEPOIS do resumo do que foi
 * montado e ANTES dos botões de ação, só com o atendente no ar, e some quando
 * a página não passa o endereço. A regra de QUEM recebe o endereço está em
 * `pedido-de-estrela.test.tsx`; a prova pela tela de Atualização, na spec e2e.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DoneClient } from "@/app/onboarding/done/_client";
import type { ItemDoResumo } from "@/lib/onboarding/passos";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/app/actions/onboarding/finishOnboarding", () => ({
  finishOnboarding: vi.fn(async () => ({ ok: true })),
}));

const ENDERECO = "https://github.com/exemplo/projeto";
const ITENS: ItemDoResumo[] = [
  { segmento: "welcome", rotulo: "welcome", feito: true, pulado: false },
  { segmento: "setup-ai", rotulo: "setup-ai", feito: true, pulado: false },
];

function tela(props: { noAr: boolean; enderecoDaEstrela?: string | null; mostrarBlueprint?: boolean }) {
  return render(<DoneClient itens={ITENS} pecas={[]} {...props} />);
}

/** `a` vem antes de `b` no documento? */
function vemAntes(a: Element, b: Element): boolean {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe("o pedido de estrela no fim da configuração inicial", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(cleanup);

  it("vem depois do resumo e do cartão opcional, e antes dos botões de ação", () => {
    tela({ noAr: true, enderecoDaEstrela: ENDERECO, mostrarBlueprint: true });

    const pedido = screen.getByTestId("pedido-de-estrela");
    const resumo = screen.getByRole("heading", { name: "O que mais tem aqui" });
    const cartaoOpcional = screen.getByRole("heading", { name: "Uma configuração pronta para o seu negócio" });
    const acoes = screen.getByTestId("onboarding-acoes");

    expect(vemAntes(resumo, pedido), "o pedido veio acima do resumo do que foi montado").toBe(true);
    expect(vemAntes(cartaoOpcional, pedido), "o pedido veio acima do cartão opcional").toBe(true);
    expect(vemAntes(pedido, acoes), "o pedido veio depois dos botões de ação").toBe(true);
  });

  it("dispensar faz sumir, e não volta num render novo", () => {
    tela({ noAr: true, enderecoDaEstrela: ENDERECO });
    fireEvent.click(screen.getByRole("button", { name: "Já dei / não mostrar de novo" }));
    expect(screen.queryByTestId("pedido-de-estrela")).toBeNull();

    cleanup();
    tela({ noAr: true, enderecoDaEstrela: ENDERECO });
    expect(screen.queryByTestId("pedido-de-estrela")).toBeNull();
  });

  it("sem endereço (a página não autorizou), não aparece", () => {
    tela({ noAr: true, enderecoDaEstrela: null });
    expect(screen.queryByTestId("pedido-de-estrela")).toBeNull();
  });

  it("atendente fora do ar: não aparece, mesmo com endereço", () => {
    tela({ noAr: false, enderecoDaEstrela: ENDERECO });
    expect(screen.queryByTestId("pedido-de-estrela")).toBeNull();
  });
});
