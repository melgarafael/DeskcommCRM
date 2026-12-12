/**
 * O AVISO NO SELETOR DE EVENTO DA ETAPA — o que o #2457 pede.
 *
 * ─── O que acontecia antes ─────────────────────────────────────────────────
 *
 * `EVENTOS_DA_META` (a lista do seletor) era MAIOR que `EVENTOS_DE_ETAPA_NO_CANAL`
 * (o que o canal da conversa repassa): `QualifiedLead` e `ViewContent` estavam
 * na primeira e fora da segunda — e o `QualifiedLead` é sugestão da própria tela
 * para etapa de nome "qualificado". Numa instalação só-com-canal, sem conexão
 * direta, quem escolhia um desses salvava a regra e o evento ficava na pendência
 * `evento_fora_do_canal`: o aviso existia, nomeado, mas chegava DIAS depois, no
 * Histórico, que é onde ninguém procura a causa de um evento que não saiu.
 *
 * A tela passou a avisar no ATO da escolha, com a lista que o envio aceita.
 *
 * ─── E depois (27/10/2026) ─────────────────────────────────────────────────
 *
 * O provedor do canal passou a aceitar `QualifiedLead` e `ViewContent`, e os
 * dois entraram na lista do canal. Hoje toda opção do seletor sai pelo canal —
 * escolher "Lead qualificado" sem conexão direta não avisa mais nada. O aviso
 * continua desenhado para o nome que o canal não conhece, e é por isso que o
 * último caso de tela abaixo monta a regra com um nome fora da lista.
 *
 * ─── Por que o teste é de TELA, e não só da função ─────────────────────────
 *
 * A decisão é uma função pura (`eventoDaEtapaTemSaida`), fácil de provar sozinha.
 * O que uma função pura não pega — e este arquivo pega — é o aviso que existe no
 * módulo e NÃO é desenhado: condição trocada, prop que não chega, bloco que some.
 * Todo caso abaixo lê a tela renderizada, e não o módulo.
 *
 * Roda com: pnpm test:unit tests/unit/conversoes-aviso-do-evento-por-etapa.test.tsx
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }),
}));
const mockSalvar = vi.hoisted(() => vi.fn());
vi.mock("@/app/actions/settings/salvarRegrasDeConversaoMeta", () => ({
  salvarRegrasDeConversaoMeta: mockSalvar,
}));

import { RegrasDeConversaoMeta } from "@/app/app/settings/conversoes/_regrasMeta";
import type { EtapaAberta } from "@/app/app/settings/conversoes/_regrasGoogle";
import {
  EVENTOS_DA_META,
  EVENTOS_DE_ETAPA_NO_CANAL,
  eventoDaEtapaTemSaida,
  rotuloDoEventoDaMeta,
  type EventoDaMeta,
  type EventoDaPagina,
  type RegraDeConversaoMeta,
} from "@/lib/conversoes/regras-meta";
import { regraDeConversaoMeta } from "@/tests/helpers/regra-de-conversao";

const ETAPA: EtapaAberta = {
  id: "et1",
  nome: "Orçamento enviado",
  funil: "Comercial",
  primeira: false,
};

/**
 * Um nome que o canal NÃO conhece. Nenhuma opção do seletor é assim desde
 * 27/10/2026; a regra chega à tela com ele quando uma versão futura da tela o
 * gravou — o caso que a guarda do #2457 ainda precisa pegar.
 */
const FORA_DO_CANAL = "OrderCreated" as EventoDaMeta;
/** O evento que o canal repassa — o caso que NÃO pode avisar. */
const NO_CANAL: EventoDaMeta = "InitiateCheckout";

const ID_DO_AVISO = `aviso-evento-fora-do-canal-${ETAPA.id}`;
/** O aviso de "sem saída" do evento da PÁGINA (#5190): caixa e texto próprios. */
const ID_DO_AVISO_DA_PAGINA = `aviso-evento-pagina-fora-do-canal-${ETAPA.id}`;

const regra = (
  metaEvent: EventoDaMeta,
  enabled = true,
  metaEventDaPagina: EventoDaPagina | null = null,
): RegraDeConversaoMeta =>
  regraDeConversaoMeta({ id: "r1", stageId: ETAPA.id, metaEvent, enabled, metaEventDaPagina });

function abrir(
  metaEvent: EventoDaMeta,
  conexaoDireta: boolean,
  enabled = true,
  metaEventDaPagina: EventoDaPagina | null = null,
) {
  return render(
    <RegrasDeConversaoMeta
      etapas={[ETAPA]}
      regras={[regra(metaEvent, enabled, metaEventDaPagina)]}
      idioma="pt-BR"
      conexaoDireta={conexaoDireta}
    />,
  );
}

const aviso = () => screen.queryByTestId(ID_DO_AVISO);
const avisoDaPagina = () => screen.queryByTestId(ID_DO_AVISO_DA_PAGINA);

describe("Lead qualificado e Viu o conteúdo saem pelo canal (27/10/2026)", () => {
  it.each(["QualifiedLead", "ViewContent"] as const)(
    "⭐ %s sem conexão direta: escolhido na tela, e nenhum aviso de que não sai",
    (evento) => {
      abrir(evento, false);
      // Não vacuidade: a regra ligada está na tela com o evento escolhido.
      expect(screen.getByLabelText("Evento enviado à Meta")).toHaveValue(evento);
      expect(aviso(), `avisou que ${evento} não sai pelo canal, e ele sai`).toBeNull();
    },
  );
});

describe("o aviso do evento que não sai pelo canal (#2457)", () => {
  it("fora do vocabulário e sem conexão direta: avisa NO ATO, com a lista do envio", () => {
    abrir(FORA_DO_CANAL, false);

    // Não vacuidade: é a tela das regras de etapa que está montada, com a regra
    // ligada — sem isto, o aviso poderia estar ausente por o componente não ter
    // renderizado nada.
    expect(screen.getByTestId("regras-meta-por-etapa")).toBeInTheDocument();
    expect(screen.getByLabelText("Evento enviado à Meta")).toBeInTheDocument();

    const caixa = aviso();
    expect(caixa, "o aviso do evento fora do canal não foi desenhado").not.toBeNull();
    expect(caixa).toHaveAttribute("role", "alert");

    const texto = caixa?.textContent ?? "";
    // A frase: o evento não sai pelo canal, escolha um destes, ou configure a
    // conexão direta.
    expect(texto).toContain("não sai pelo canal da conversa");
    expect(texto).toContain("escolha um destes");
    expect(texto).toContain("conexão direta da Meta");
    // E a lista é a MESMA que o envio aceita, pelo rótulo que a tela mostra.
    for (const evento of EVENTOS_DE_ETAPA_NO_CANAL) {
      expect(texto).toContain(rotuloDoEventoDaMeta(evento));
    }
    // A compra não é opção de etapa: oferecê-la seria uma saída que não existe.
    expect(texto).not.toContain("Purchase");
  });

  it("o mesmo evento COM conexão direta configurada não avisa — o envio tem para onde sair", () => {
    abrir(FORA_DO_CANAL, true);
    expect(aviso(), "avisou de um evento que a conexão direta atende").toBeNull();
  });

  it("evento do vocabulário do canal não avisa", () => {
    abrir(NO_CANAL, false);
    expect(aviso(), "avisou de um evento que o canal repassa").toBeNull();
  });

  it("regra desligada não avisa — desligada, nada é enviado", () => {
    abrir(FORA_DO_CANAL, false, false);
    expect(aviso()).toBeNull();
  });
});

describe("a decisão é a mesma lista que o envio usa", () => {
  it("⭐ toda opção do seletor sai pelo canal, também sem conexão direta", () => {
    for (const { valor } of EVENTOS_DA_META) {
      expect(eventoDaEtapaTemSaida(valor, false), `o canal repassa ${valor}`).toBe(true);
    }
  });

  it("o nome que o canal não conhece não tem saída sem conexão direta, e tem com ela", () => {
    expect(eventoDaEtapaTemSaida(FORA_DO_CANAL, false)).toBe(false);
    expect(eventoDaEtapaTemSaida(FORA_DO_CANAL, true)).toBe(true);
    expect(eventoDaEtapaTemSaida("Lead", false)).toBe(false);
    expect(eventoDaEtapaTemSaida("Lead", true)).toBe(true);
  });
});

describe("segunda escolha para quem veio pela página do anúncio (#5190, P9)", () => {
  afterEach(cleanup);
  beforeEach(() => {
    mockSalvar.mockReset();
    mockSalvar.mockResolvedValue({ ok: true });
  });

  it("mostra a escolha com 'O mesmo evento' e 'Lead', o aviso de volume/prazo e envia meta_event_da_pagina ao salvar", async () => {
    abrir("QualifiedLead", true);

    const selectPagina = screen.getByLabelText("Para quem veio pela página do anúncio");
    expect(selectPagina).toHaveValue("");
    const opcoes = [...selectPagina.querySelectorAll("option")].map((o) => ({
      value: o.getAttribute("value"),
      texto: o.textContent,
    }));
    expect(opcoes).toEqual([
      { value: "", texto: "O mesmo evento" },
      { value: "Lead", texto: "Lead" },
    ]);
    expect(screen.queryByTestId(`aviso-evento-pagina-${ETAPA.id}`)).toBeNull();

    fireEvent.change(selectPagina, { target: { value: "Lead" } });
    expect(selectPagina).toHaveValue("Lead");

    const avisoPagina = screen.getByTestId(`aviso-evento-pagina-${ETAPA.id}`);
    expect(avisoPagina.textContent ?? "").toMatch(/etapas mais adiante/i);
    expect(avisoPagina.textContent ?? "").toMatch(/aprende mais devagar/i);
    expect(avisoPagina.textContent ?? "").toMatch(/clique-para-WhatsApp/i);
    // Auditoria do P3 (achado 1): a tela diz QUAL origem vale — a do primeiro contato.
    expect(avisoPagina.textContent ?? "").toMatch(
      /origem do primeiro contato do cliente com o anúncio/i,
    );
    // Com conexão direta, Lead tem saída: nenhum aviso de "sem saída" aparece —
    // nem o do evento principal, nem o da página (que é o que `Lead` poderia acender).
    expect(aviso()).toBeNull();
    expect(avisoDaPagina()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Salvar regras" }));
    await waitFor(() => expect(mockSalvar).toHaveBeenCalledTimes(1));
    expect(mockSalvar.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({
        stage_id: ETAPA.id,
        meta_event: "QualifiedLead",
        meta_event_da_pagina: "Lead",
      }),
    ]);

    // Voltar para "O mesmo evento" limpa o aviso e manda null.
    fireEvent.change(selectPagina, { target: { value: "" } });
    expect(screen.queryByTestId(`aviso-evento-pagina-${ETAPA.id}`)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Salvar regras" }));
    await waitFor(() => expect(mockSalvar).toHaveBeenCalledTimes(2));
    expect(mockSalvar.mock.calls[1]?.[0]).toEqual([
      expect.objectContaining({
        stage_id: ETAPA.id,
        meta_event_da_pagina: null,
      }),
    ]);
  });

  it("sem conexão direta e com Lead escolhido, avisa NO ATO que a página não tem saída — pela mesma eventoDaEtapaTemSaida", () => {
    abrir("QualifiedLead", false);
    expect(aviso()).toBeNull();
    expect(avisoDaPagina()).toBeNull();

    const selectPagina = screen.getByLabelText("Para quem veio pela página do anúncio");
    fireEvent.change(selectPagina, { target: { value: "Lead" } });

    // O evento principal sai pelo canal: o aviso DELE não aparece. O da página sim,
    // com o próprio texto e o conserto certo (voltar ao mesmo evento ou ligar a conexão).
    expect(aviso()).toBeNull();
    const caixa = avisoDaPagina();
    expect(caixa, "o aviso de sem saída do evento da página não foi desenhado").not.toBeNull();
    expect(caixa).toHaveAttribute("role", "alert");
    const texto = caixa?.textContent ?? "";
    // Auditorias do P3: voltar ao mesmo evento só vale para os PRÓXIMOS
    // movimentos; o que já ficou parado DEPENDE da conexão direta e, com ela
    // ligada, o botão do Histórico pede uma nova tentativa. O texto inteiro:
    expect(texto).toBe(
      "O evento escolhido para quem veio pela página do anúncio não sai pelo canal da conversa. " +
        "Voltar esta escolha para “O mesmo evento” vale só para os próximos movimentos. " +
        "O que já ficou parado com este evento depende da conexão direta da Meta, configurada no formulário acima; " +
        "com ela ligada, use o botão “Verificar ou tentar novamente”, no Histórico de envios, para pedir uma nova tentativa.",
    );
    // Nunca mais a formulação reprovada: "só sai ... depois do botão" fazia do
    // botão o único gatilho e da saída uma certeza.
    expect(texto).not.toContain("só sai");
    expect(texto).not.toContain("depois do botão");

    // Voltar para "O mesmo evento" tira o aviso.
    fireEvent.change(selectPagina, { target: { value: "" } });
    expect(avisoDaPagina()).toBeNull();
  });

  it("com a conexão direta configurada, Lead tem saída e o aviso de sem saída não aparece", () => {
    abrir("QualifiedLead", true);
    fireEvent.change(screen.getByLabelText("Para quem veio pela página do anúncio"), {
      target: { value: "Lead" },
    });
    // Não vacuidade: o aviso de volume e prazo, que Lead sempre acende, está na tela.
    expect(screen.getByTestId(`aviso-evento-pagina-${ETAPA.id}`)).toBeInTheDocument();
    expect(avisoDaPagina()).toBeNull();
    expect(aviso()).toBeNull();
  });

  it("os dois avisos são independentes: principal fora do canal e Lead na página aparecem juntos", () => {
    abrir(FORA_DO_CANAL, false);
    expect(aviso()).not.toBeNull();
    expect(avisoDaPagina()).toBeNull();

    fireEvent.change(screen.getByLabelText("Para quem veio pela página do anúncio"), {
      target: { value: "Lead" },
    });
    expect(aviso()).not.toBeNull();
    expect(avisoDaPagina()).not.toBeNull();
  });

  it("a regra que chega gravada com Lead volta com a escolha e os avisos (recarregar não perde)", () => {
    abrir("QualifiedLead", false, true, "Lead");

    expect(screen.getByLabelText("Para quem veio pela página do anúncio")).toHaveValue("Lead");
    expect(screen.getByTestId(`aviso-evento-pagina-${ETAPA.id}`)).toBeInTheDocument();
    expect(avisoDaPagina()).not.toBeNull();
  });

  it("regra desligada não avisa: a etapa não envia nada e a escolha da página nem aparece", () => {
    abrir("QualifiedLead", false, false, "Lead");

    expect(screen.queryByLabelText("Para quem veio pela página do anúncio")).toBeNull();
    expect(screen.queryByTestId(`aviso-evento-pagina-${ETAPA.id}`)).toBeNull();
    expect(avisoDaPagina()).toBeNull();
  });
});
