import { describe, expect, it } from "vitest";

import { blocosNoIdioma, idiomaDoMotor } from "@/lib/agent-engine/agent/idioma-do-turno";
import { blocosDoSistemaDoTurno } from "@/lib/agent-engine/agent/inbound-turn";
import { perfilDaEmpresaNova, pistasParaGuardar } from "@/lib/auth/perfil-da-empresa-nova";
import { paisesOferecidos } from "@/lib/legal/perfil-do-pais";

describe("segurança do cadastro em turco", () => {
  it("só aproveita as pistas de idioma e fuso, sem aceitar país ou moeda dos metadados", () => {
    const metadados = {
      idioma: "tr",
      fuso: "Europe/Istanbul",
      country: "BR",
      currency: "BRL",
    };
    const pistas = pistasParaGuardar(metadados);
    expect(pistas).toEqual({ idioma: "tr", fuso: "Europe/Istanbul" });

    const perfil = perfilDaEmpresaNova(pistas);
    expect(perfil).toMatchObject({ locale: "tr", timezone: "Europe/Istanbul", currency: "TRY" });
    // A tradução não autoriza usar um perfil jurídico que o produto ainda não oferece.
    const turquia = paisesOferecidos().find((pais) => pais.codigo === "TR");
    expect(perfil.country).toBe(turquia?.codigo);
  });

  it("descarta pistas inválidas sem impor a lira a quem só escolheu o idioma", () => {
    expect(pistasParaGuardar({ idioma: "tr-TR", fuso: "Europe/Desconhecido" })).toEqual({});
    expect(perfilDaEmpresaNova({ idioma: "tr", fuso: "Europe/Desconhecido" })).toEqual({ locale: "tr" });
    expect(perfilDaEmpresaNova({ idioma: "tr", fuso: "Europe/Lisbon", acceptLanguage: "tr-TR" }))
      .toMatchObject({ locale: "tr", timezone: "Europe/Lisbon", currency: "EUR" });
  });
});

function instrucoes(toolIds: string[]) {
  const idioma = idiomaDoMotor("tr");
  const blocos = blocosDoSistemaDoTurno({
    promptDoAgente: "",
    casosLigados: false,
    toolIds,
    previewKind: null,
    idioma,
    blocoDaVoz: null,
  });
  return blocosNoIdioma(blocos, idioma).join("\n");
}

describe("segurança das instruções do agente em turco", () => {
  it("mantém a distinção entre alegação do cliente e compromisso confirmado pela empresa", () => {
    const texto = instrucoes([]);
    expect(texto).toContain('direction: "outbound"');
    expect(texto).toContain("müşteri kaynaklıdır");
    expect(texto).toContain("şirket mesajlarından veya bir araçtan doğrula");
    expect(texto).toContain("teyit etme, bu tutarı hesaplamada kullanma");
  });

  it("não oferece ferramentas de escrita a um agente que só consulta horários", () => {
    const texto = instrucoes(["crm_find_free_slots"]);
    expect(texto).toContain("crm_find_free_slots");
    expect(texto).toContain("Randevu kaydetme aracın yoktur");
    expect(texto).not.toContain("crm_book_appointment");
    expect(texto).not.toContain("crm_find_and_book_appointment");
    expect(texto).not.toContain("crm_reschedule_appointment");
  });

  it("nomeia só as ferramentas publicadas e não trata uma reserva pendente como confirmada", () => {
    const uma = instrucoes(["crm_book_appointment"]);
    expect(uma).toContain("crm_book_appointment");
    expect(uma).not.toContain("crm_find_and_book_appointment");
    const ambas = instrucoes(["crm_book_appointment", "crm_find_and_book_appointment"]);
    expect(ambas).toContain("`crm_book_appointment` veya `crm_find_and_book_appointment`");
    expect(ambas).not.toContain("crm_reschedule_appointment");
    expect(ambas).toContain("aguarda_confirmacao: true");
    expect(ambas).toContain("ekibin onayı beklenir");
    expect(ambas).toContain("Kesinleştiğini söyleme");
  });
});
