import { describe, expect, it, vi } from "vitest";
import { clienteFeegow, type AgendaFeegow } from "./cliente";

const agenda: AgendaFeegow = {
  unidade_id: 0,
  local_id: 2,
  profissional_id: 7,
  especialidade_id: 8,
  procedimento_id: 9,
  valor_centavos: 12000,
  fuso: "America/Sao_Paulo",
};
const resposta = (content: unknown) => Response.json({ success: true, content });

describe("contrato Feegow", () => {
  it("filtra a grade pelo profissional e local e envia a chave só no cabeçalho", async () => {
    const requisitar = vi.fn<typeof fetch>().mockResolvedValue(
      resposta({
        profissional_id: {
          7: {
            local_id: {
              2: { "2026-12-10": ["10:30:00", "10:30:00"] },
              3: { "2026-12-10": ["09:00:00"] },
            },
          },
        },
      }),
    );
    await expect(
      clienteFeegow("teste", requisitar).vagas(agenda, "2026-12-10", "2026-12-10"),
    ).resolves.toEqual([{ data: "2026-12-10", horario: "10:30:00" }]);
    const [url, init] = requisitar.mock.calls[0]!;
    expect(String(url)).toContain("data_start=10-12-2026");
    expect(String(url)).not.toContain("teste");
    expect(init).toMatchObject({ headers: { "x-access-token": "teste" }, redirect: "error" });
  });
  it("recusa paciente de outro número e cadastro ambíguo", async () => {
    const requisitar = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        resposta([{ patient_id: 1, celular: "11999990001", nascimento: "1990-01-01" }]),
      )
      .mockResolvedValueOnce(
        resposta([
          { patient_id: 1, celular: "11999990000", nascimento: "1990-01-01" },
          { patient_id: 2, celular: "11999990000", nascimento: "01-01-1990" },
        ]),
      );
    const api = clienteFeegow("teste", requisitar);
    await expect(api.paciente("11999990000", "1990-01-01")).resolves.toBeNull();
    await expect(api.paciente("11999990000", "1990-01-01")).resolves.toBeNull();
  });
  it("retorna somente as consultas do paciente e da unidade solicitados", async () => {
    const item = { agendamento_id: 29, paciente_id: 4, unidade_id: 0, data: "10-12-2026",
      horario: "10:30:00", profissional_id: 7, status_id: 1 };
    const requisitar = vi.fn<typeof fetch>().mockResolvedValue(
      resposta([item, { ...item, paciente_id: 5 }, { ...item, unidade_id: 2 }]),
    );
    await expect(clienteFeegow("teste", requisitar).consultasDoPaciente(4, 0, "2026-12-10", "2026-12-10"))
      .resolves.toEqual({ itens: [{ agendamento_id: 29, data: "2026-12-10", horario: "10:30:00", profissional_id: 7, status_id: 1 }], truncado: false });
    expect((requisitar.mock.calls[0]?.[0] as URL).searchParams.get("paciente_id")).toBe("4");
  });
  it("lista profissionais somente quando ainda têm vagas no intervalo", async () => {
    const requisitar = vi.fn<typeof fetch>().mockResolvedValue(resposta({
      profissional_id: {
        7: { local_id: { 2: { "2026-12-10": ["10:30:00"] } } },
        8: { local_id: [ { "2026-12-10": ["08:30:00"] } ] },
        9: { local_id: { 2: { "2026-12-11": ["10:30:00"] } } },
      },
    }));
    await expect(clienteFeegow("teste", requisitar).profissionaisDisponiveis(0, 4,
      "2026-12-10", "2026-12-10", "2026-12-10 09:00:00")).resolves.toEqual([7]);
  });
  it("exige protocolo no retorno da gravação", async () => {
    const requisitar = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(resposta({}))
      .mockResolvedValueOnce(resposta({ agendamento_id: "42" }));
    const api = clienteFeegow("teste", requisitar);
    const vaga = { data: "2026-12-10", horario: "10:30:00" };
    await expect(api.marcar(agenda, 1, vaga)).rejects.toThrow();
    await expect(api.marcar(agenda, 1, vaga)).resolves.toBe(42);
    expect(requisitar.mock.calls[0]?.[1]?.method).toBe("POST");
  });
});
