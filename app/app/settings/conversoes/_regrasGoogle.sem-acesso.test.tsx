import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions/settings/salvarRegrasDeConversaoGoogle", () => ({
  salvarRegrasDeConversaoGoogle: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import type { RegraDeConversaoGoogle } from "@/lib/conversoes/regras-google";

import { RegrasDeConversaoGoogle } from "./_regrasGoogle";

afterEach(cleanup);

const ETAPA = { id: "etapa-1", nome: "Lead novo", funil: "Funil", primeira: true };

function regra(extra: Partial<RegraDeConversaoGoogle>): RegraDeConversaoGoogle {
  return {
    id: "regra-1",
    stageId: ETAPA.id,
    eventName: `Etapa:${ETAPA.id}`,
    label: "Novo lead",
    googleActionId: "111222333",
    googleCustomerId: null,
    googleLoginCustomerId: null,
    category: "CONTACT",
    includedInConversions: true,
    channel: "todos",
    enabled: true,
    identificadores: [],
    identificadoresExigidos: [],
    configuredAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function tela(opcoes: {
  regras: RegraDeConversaoGoogle[];
  contaPadraoId?: string | null;
  contaPadraoMcc?: string | null;
  autorizacaoDeEnvio?: { customerId: string | null; loginCustomerId: string | null } | null;
  contasSugeridas?: Array<{ customerId: string; label: string; loginCustomerId: string | null }>;
  idioma?: "pt-BR" | "es";
}) {
  return render(
    <RegrasDeConversaoGoogle
      etapas={[ETAPA]}
      regras={opcoes.regras}
      idioma={opcoes.idioma ?? "pt-BR"}
      podeCriarAcao={false}
      contaPadraoId={opcoes.contaPadraoId ?? "1234567890"}
      contaPadraoMcc={opcoes.contaPadraoMcc ?? null}
      contasSugeridas={
        opcoes.contasSugeridas ?? [
          {
            customerId: opcoes.contaPadraoId ?? "1234567890",
            label: opcoes.contaPadraoId ?? "1234567890",
            loginCustomerId: opcoes.contaPadraoMcc ?? null,
          },
        ]
      }
      autorizacaoDeEnvio={
        opcoes.autorizacaoDeEnvio === undefined
          ? {
              customerId: opcoes.contaPadraoId ?? "1234567890",
              loginCustomerId: opcoes.contaPadraoMcc ?? null,
            }
          : opcoes.autorizacaoDeEnvio
      }
    />,
  );
}

describe("a tela marca a regra que a autorização de envio não alcança (#5359)", () => {
  it("conta de OUTRA autorização não aparece como se fosse alcançada", () => {
    tela({ regras: [regra({ googleCustomerId: "9999999999" })] });
    expect(screen.getByTestId("sem-acesso-etapa-1").textContent).toMatch(/Sem acesso confirmado/);
  });

  it("a conta que está na LISTA de sugestões mas não na autorização de envio é marcada", () => {
    // O caso do #5359: a lista antiga vinha da autorização de relatórios, então a
    // conta alheia estava nas sugestões. Estar na lista não é estar alcançada — a
    // marcação não pode sair de `contasSugeridas`.
    tela({
      regras: [regra({ googleCustomerId: "9999999999" })],
      contasSugeridas: [
        { customerId: "1234567890", label: "Conta do envio", loginCustomerId: null },
        { customerId: "9999999999", label: "Conta dos relatórios", loginCustomerId: null },
      ],
    });
    expect(screen.getByTestId("sem-acesso-etapa-1").textContent).toMatch(/Sem acesso confirmado/);
  });

  it("conta da própria conexão de envio não é marcada", () => {
    tela({ regras: [regra({ googleCustomerId: "1234567890" })] });
    expect(screen.queryByTestId("sem-acesso-etapa-1")).toBeNull();
  });

  it("conta filha sob o MCC da conexão não é marcada", () => {
    tela({
      regras: [regra({ googleCustomerId: "5556667777", googleLoginCustomerId: "1234567890" })],
      contaPadraoMcc: "1234567890",
    });
    expect(screen.queryByTestId("sem-acesso-etapa-1")).toBeNull();
  });

  it("conta filha sob OUTRO MCC é marcada, com o número que a regra nomeia", () => {
    tela({
      regras: [regra({ googleCustomerId: "5556667777", googleLoginCustomerId: "4444444444" })],
      contaPadraoMcc: "1234567890",
    });
    const aviso = screen.getByTestId("sem-acesso-etapa-1");
    expect(aviso.textContent).toMatch(/Sem acesso confirmado/);
    expect(aviso.textContent).toContain("5556667777");
  });

  it("regra sem conta explícita usa a conta da conexão e não é marcada", () => {
    tela({ regras: [regra({})] });
    expect(screen.queryByTestId("sem-acesso-etapa-1")).toBeNull();
  });

  it("diz em espanhol o que falta", () => {
    tela({ regras: [regra({ googleCustomerId: "9999999999" })], idioma: "es" });
    expect(screen.getByTestId("sem-acesso-etapa-1").textContent).toMatch(/Sin acceso confirmado/);
  });

  it("sem autorização de envio conectada, diz o que falta em vez de marcar cada regra", () => {
    tela({ regras: [regra({ googleCustomerId: "9999999999" })], autorizacaoDeEnvio: null });
    expect(screen.getByTestId("sem-autorizacao-de-envio").textContent).toMatch(
      /Não há autorização de envio de conversões conectada/,
    );
    expect(screen.queryByTestId("sem-acesso-etapa-1")).toBeNull();
  });
});
