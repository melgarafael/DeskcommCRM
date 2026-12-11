/**
 * EXPORTAÇÃO LGPD — as reservas do módulo `hotelaria` entram na cópia do
 * titular pelo mesmo caminho de amigo: com o módulo instalado, a chave
 * `hotelaria_reservas`; sem ele, o export é idêntico ao de antes e a tabela nem
 * é consultada.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const estado = vi.hoisted(() => ({ instalados: [] as string[], falha: false, lidas: [] as string[], filtros: [] as [string, unknown][], filtrosAmostra: [] as [string, unknown][] }));
const AMOSTRA_DELE = { id: "propriedade-a", nome: "Pousada Sintética", amostra_em: "2026-12-04T10:00:00Z", amostra: { guest: { email: "PESSOA@sintetica.test" } } };
const AMOSTRA_EM_LOTE = {
  id: "propriedade-c", nome: "Resort Sintético", amostra_em: "2026-12-04T12:00:00Z", mapeamento: { lista: "reservas" },
  amostra: { reservas: [{ hospede: { email: "outra@pessoa.test" } }, { hospede: { email: "pessoa@sintetica.test" }, quarto: "9" }] },
};
const AMOSTRA_DE_OUTRO = { id: "propriedade-b", nome: "Hotel Sintético", amostra_em: "2026-12-04T11:00:00Z", amostra: { guest: { email: "outra@pessoa.test", phone: "+5531988887777" } } };
const RESERVA = {
  propriedade_id: "propriedade-a", external_id: "R-1", status: "confirmada", chegada: "2026-12-20", saida: "2026-12-23",
  quarto: "214", tipo_de_quarto: "Duplo", adultos: 2, criancas: 0, valor_total_cents: 120000, valor_em_aberto_cents: -5000,
  currency: "BRL", canal: "Booking", observacoes: "berço no quarto",
};
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://synthetic.test" } }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ valor: "" }) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  from: (tabela: string) => {
    estado.lidas.push(tabela);
    let modulo: string | null = null;
    const linhas = tabela === "hotelaria_reservas" ? [RESERVA] : tabela === "hotelaria_propriedades" ? [AMOSTRA_DELE, AMOSTRA_DE_OUTRO, AMOSTRA_EM_LOTE] : [];
    const error = tabela === "hotelaria_reservas" && estado.falha ? { code: "42P01", message: "tabela faltou" } : null;
    const q: unknown = new Proxy({}, { get: (_, prop) => {
      if (prop === "then") return (ok: (v: unknown) => unknown, falha: (e: unknown) => unknown) => Promise.resolve({ data: error ? null : linhas, error, count: 0 }).then(ok, falha);
      if (prop === "maybeSingle" || prop === "single") return async () => ({
        data: tabela === "organizations" ? { legal_name: "Empresa Sintética", country: "BR", timezone: "America/Sao_Paulo" }
          : tabela === "contacts" ? { id: "contato-a", name: "Pessoa Sintética", email: "pessoa@sintetica.test", custom_fields: {}, tags: [], source_metadata: {} }
          : tabela === "modulos_instalados" && modulo && estado.instalados.includes(modulo) ? { modulo } : null,
        error: null,
      });
      if (prop === "eq") return (coluna: string, valor: unknown) => {
        if (coluna === "modulo") modulo = String(valor);
        if (tabela === "hotelaria_reservas") estado.filtros.push([coluna, valor]);
        if (tabela === "hotelaria_propriedades") estado.filtrosAmostra.push([coluna, valor]);
        return q;
      };
      return () => q;
    } });
    return q;
  }, rpc: async () => ({ data: null, error: null }),
}) }));
import { collectExportData } from "@/lib/lgpd/export-collector";
import { O_QUE_FICA } from "@/lib/lgpd/copia-do-titular";
const args = { organizationId: "org-sintetica", requestId: "pedido-sintetico", contactId: "contato-a", externalCustomerId: null };
beforeEach(() => { estado.instalados = []; estado.falha = false; estado.lidas = []; estado.filtros = []; estado.filtrosAmostra = []; });
describe("export LGPD do módulo hotelaria", () => {
  it("sem o módulo, o export continua idêntico: nenhuma chave nova e a tabela nem é lida", async () => {
    const sem = await collectExportData(args);
    expect(sem).not.toHaveProperty("hotelaria_reservas");
    expect(estado.lidas).not.toContain("hotelaria_reservas");
    expect(estado.lidas).not.toContain("hotelaria_propriedades");
    // Controle: o mesmo export com o módulo instalado só difere pela chave nova.
    estado.instalados = ["hotelaria"];
    const com = await collectExportData(args);
    const { hotelaria_reservas: _reservas, hotelaria_amostras: _amostras, generated_at: _a, ...resto } = com;
    const { generated_at: _b, ...antes } = sem;
    expect(resto).toEqual(antes);
  });
  it("com o módulo instalado, o export traz as reservas do titular, filtradas pela organização e pelo contato", async () => {
    estado.instalados = ["hotelaria"];
    const data = await collectExportData(args);
    expect(data.hotelaria_reservas).toEqual([RESERVA]);
    expect(estado.filtros).toEqual(expect.arrayContaining([["organization_id", "org-sintetica"], ["contact_id", "contato-a"]]));
  });
  it("a amostra do PMS entra só quando menciona o titular, e só a da própria organização é lida", async () => {
    estado.instalados = ["hotelaria"];
    const data = await collectExportData(args);
    expect(data.hotelaria_amostras).toEqual([
      { propriedade_id: "propriedade-a", nome: "Pousada Sintética", amostra_em: "2026-12-04T10:00:00Z", amostra: AMOSTRA_DELE.amostra },
      // Entrega com várias reservas: só a dele, pela lista do tradutor.
      { propriedade_id: "propriedade-c", nome: "Resort Sintético", amostra_em: "2026-12-04T12:00:00Z", amostra: [{ hospede: { email: "pessoa@sintetica.test" }, quarto: "9" }] },
    ]);
    expect(JSON.stringify(data.hotelaria_amostras)).not.toContain("outra@pessoa.test");
    expect(estado.filtrosAmostra).toContainEqual(["organization_id", "org-sintetica"]);
  });
  it("módulo instalado com falha de leitura aborta a coleta, nunca exporta pela metade", async () => {
    estado.instalados = ["hotelaria"]; estado.falha = true;
    await expect(collectExportData(args)).rejects.toThrow("hotelaria_export_load_failed");
  });
  it("a cópia do titular diz em português o que a seção é", () => {
    expect(O_QUE_FICA.hotelaria_reservas).toBe("as reservas dele nos hotéis da empresa (datas, quarto, valores e observações)");
    expect(O_QUE_FICA.hotelaria_amostras).toMatch(/quando ele aparece nela/);
  });
});
