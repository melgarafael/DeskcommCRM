import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { ResumoRaioX } from "@/lib/conversoes/raio-x-rastreamento";
import { RaioXDeRastreamento } from "./_raioX";

const resumoComAlerta: ResumoRaioX = {
  totais: {
    total: 3,
    verde: 1,
    amarelo: 1,
    vermelho: 1,
    semSufixoDeUrl: 1,
  },
  leads: [
    {
      id: "lead-verde",
      titulo: "Maria Oliveira",
      nomeContato: "Maria Oliveira",
      telefone: "+5511999990001",
      canal: "webhook",
      criadoEm: "2026-12-07T14:00:00Z",
      semaforo: "verde",
      motivo: "completo",
      semSufixoDeUrl: false,
      parametros: {
        gclid: "gclid-abc",
        gbraid: null,
        wbraid: null,
        fbclid: null,
        fbc: null,
        ctwaClid: null,
        utmCampaign: "campanha-abril",
        campaignId: "998877",
        googleCustomerId: "1234567890",
        utmSource: "google",
      },
    },
    {
      id: "lead-amarelo",
      titulo: "Carlos Lima",
      nomeContato: "Carlos Lima",
      telefone: "+5511999990002",
      canal: "whatsapp",
      criadoEm: "2026-12-07T13:00:00Z",
      semaforo: "amarelo",
      motivo: "sem_sufixo_de_url",
      semSufixoDeUrl: true,
      parametros: {
        gclid: "gclid-sem-sufixo",
        gbraid: null,
        wbraid: null,
        fbclid: null,
        fbc: null,
        ctwaClid: null,
        utmCampaign: null,
        campaignId: null,
        googleCustomerId: null,
        utmSource: null,
      },
    },
    {
      id: "lead-vermelho",
      titulo: "Pedro Santos",
      nomeContato: "Pedro Santos",
      telefone: null,
      canal: "whatsapp",
      criadoEm: "2026-12-07T12:00:00Z",
      semaforo: "vermelho",
      motivo: "sem_rastreamento",
      semSufixoDeUrl: false,
      parametros: {
        gclid: null,
        gbraid: null,
        wbraid: null,
        fbclid: null,
        fbc: null,
        ctwaClid: null,
        utmCampaign: null,
        campaignId: null,
        googleCustomerId: null,
        utmSource: null,
      },
    },
  ],
};

describe("RaioXDeRastreamento", () => {
  it("exibe alerta imediato quando há anúncio sem sufixo de URL e renderiza todos os parâmetros", () => {
    render(<RaioXDeRastreamento resumo={resumoComAlerta} idioma="pt-BR" />);

    expect(screen.getByTestId("alerta-sem-sufixo")).toHaveTextContent(
      "Alerta: anúncio rodando sem sufixo de URL (1)",
    );

    const linhaVerde = screen.getByRole("row", { name: /Maria Oliveira/ });
    expect(linhaVerde).toHaveAttribute("data-semaforo", "verde");
    expect(within(linhaVerde).getByText("Webhook")).toBeInTheDocument();
    expect(within(linhaVerde).getByText("gclid-abc")).toBeInTheDocument();
    expect(within(linhaVerde).getByText("campanha-abril")).toBeInTheDocument();
    expect(within(linhaVerde).getByText("998877")).toBeInTheDocument();
    expect(within(linhaVerde).getByText("1234567890")).toBeInTheDocument();

    const linhaAmarela = screen.getByRole("row", { name: /Carlos Lima/ });
    expect(linhaAmarela).toHaveAttribute("data-semaforo", "amarelo");
    expect(within(linhaAmarela).getByText("Sem sufixo de URL")).toBeInTheDocument();
    expect(within(linhaAmarela).getByText("gclid-sem-sufixo")).toBeInTheDocument();

    const linhaVermelha = screen.getByRole("row", { name: /Pedro Santos/ });
    expect(linhaVermelha).toHaveAttribute("data-semaforo", "vermelho");
    expect(within(linhaVermelha).getAllByText("Ausente")).toHaveLength(5);
  });

  it("não exibe alerta de sufixo nem tabela quando não há leads", () => {
    render(
      <RaioXDeRastreamento
        resumo={{
          leads: [],
          totais: { total: 0, verde: 0, amarelo: 0, vermelho: 0, semSufixoDeUrl: 0 },
        }}
        idioma="pt-BR"
      />,
    );

    expect(screen.queryByTestId("alerta-sem-sufixo")).not.toBeInTheDocument();
    expect(
      screen.getByText("Nenhum lead recente de WhatsApp ou Webhook encontrado."),
    ).toBeInTheDocument();
  });

  it("traduz rótulos para espanhol", () => {
    render(<RaioXDeRastreamento resumo={resumoComAlerta} idioma="es" />);

    expect(screen.getByText("Radiografía de UTMs y clics")).toBeInTheDocument();
    expect(screen.getByTestId("alerta-sem-sufixo")).toHaveTextContent(
      "Alerta: anuncio publicándose sin sufijo de URL (1)",
    );
  });
});
