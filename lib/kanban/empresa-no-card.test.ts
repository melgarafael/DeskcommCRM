import { describe, expect, it } from "vitest";

import type { Lead } from "@/lib/types/leads";

import {
  anexarEmpresaDoContato,
  nomeDaEmpresa,
  type ContatoComEmpresa,
  type EmpresaDoQuadro,
  type VinculoDaPessoa,
} from "./empresa-no-card";

const lead = (id: string, contact_id: string | null): Lead => ({ id, contact_id }) as Lead;
const contato = (id: string, resto: Partial<ContatoComEmpresa> = {}): ContatoComEmpresa => ({
  id,
  person_id: null,
  company_id: null,
  is_anonymized: false,
  ...resto,
});
const empresa = (id: string, trade_name: string | null, legal_name: string | null = null): EmpresaDoQuadro => ({
  id,
  trade_name,
  legal_name,
});
const vinculo = (id: string, person_id: string, company_id: string, resto: Partial<VinculoDaPessoa> = {}): VinculoDaPessoa => ({
  id,
  person_id,
  company_id,
  is_primary: false,
  created_at: "2026-01-01T00:00:00Z",
  ...resto,
});

const nomeDe = (leads: Lead[]) => leads[0]!.contact_company_name;

describe("anexarEmpresaDoContato — a empresa que o card mostra", () => {
  it("⭐ `contacts.company_id` (ligação direta) vence a empresa da pessoa", () => {
    const r = anexarEmpresaDoContato(
      [lead("l1", "c1")],
      [contato("c1", { company_id: "e-direta", person_id: "p1" })],
      [vinculo("v1", "p1", "e-pessoa", { is_primary: true })],
      [empresa("e-direta", "Direta"), empresa("e-pessoa", "Da Pessoa")],
    );
    expect(nomeDe(r)).toBe("Direta");
  });

  it("pela pessoa: o vínculo principal (`is_primary`) vence o mais antigo", () => {
    const r = anexarEmpresaDoContato(
      [lead("l1", "c1")],
      [contato("c1", { person_id: "p1" })],
      [
        vinculo("v1", "p1", "e-antiga", { created_at: "2025-01-01T00:00:00Z" }),
        vinculo("v2", "p1", "e-principal", { is_primary: true, created_at: "2026-06-01T00:00:00Z" }),
      ],
      [empresa("e-antiga", "Antiga"), empresa("e-principal", "Principal")],
    );
    expect(nomeDe(r)).toBe("Principal");
  });

  it("sem principal: o vínculo mais antigo; empate pelo id", () => {
    const base = [empresa("e1", "Um"), empresa("e2", "Dois")];
    const antigo = anexarEmpresaDoContato(
      [lead("l1", "c1")],
      [contato("c1", { person_id: "p1" })],
      [
        vinculo("v9", "p1", "e2", { created_at: "2026-02-01T00:00:00Z" }),
        vinculo("v8", "p1", "e1", { created_at: "2026-01-01T00:00:00Z" }),
      ],
      base,
    );
    expect(nomeDe(antigo)).toBe("Um");

    const empate = anexarEmpresaDoContato(
      [lead("l1", "c1")],
      [contato("c1", { person_id: "p1" })],
      [vinculo("v2", "p1", "e2"), vinculo("v1", "p1", "e1")],
      base,
    );
    expect(nomeDe(empate)).toBe("Um");
  });

  it("empresa sem nome fantasia usa a razão social; sem nenhum dos dois, não aparece", () => {
    expect(nomeDaEmpresa(empresa("e", null, "Razão SA"))).toBe("Razão SA");
    expect(nomeDaEmpresa(empresa("e", "  ", "  "))).toBeNull();
    const r = anexarEmpresaDoContato([lead("l1", "c1")], [contato("c1", { company_id: "e" })], [], [empresa("e", null, null)]);
    expect(nomeDe(r)).toBeUndefined();
  });

  it("o primeiro vínculo SEM nome cede ao seguinte com nome", () => {
    const r = anexarEmpresaDoContato(
      [lead("l1", "c1")],
      [contato("c1", { person_id: "p1" })],
      [vinculo("v1", "p1", "sem-nome", { is_primary: true }), vinculo("v2", "p1", "com-nome")],
      [empresa("sem-nome", null), empresa("com-nome", "Com Nome")],
    );
    expect(nomeDe(r)).toBe("Com Nome");
  });

  it("⭐ contato anonimizado (LGPD) não mostra empresa, mesmo com o vínculo ainda no banco", () => {
    const leads = [lead("l1", "c1")];
    const r = anexarEmpresaDoContato(
      leads,
      [contato("c1", { person_id: "p1", is_anonymized: true })],
      [vinculo("v1", "p1", "e1")],
      [empresa("e1", "ACME")],
    );
    expect(r).toBe(leads);
  });

  it("negócio sem contato passa intacto: nada anexado devolve a MESMA lista", () => {
    const leads = [lead("l1", null)];
    expect(anexarEmpresaDoContato(leads, [], [], [])).toBe(leads);
  });

  it("só o card do contato com empresa muda; os outros seguem o mesmo objeto", () => {
    const a = lead("l1", "c1");
    const b = lead("l2", "c2");
    const r = anexarEmpresaDoContato([a, b], [contato("c1", { company_id: "e1" }), contato("c2")], [], [empresa("e1", "ACME")]);
    expect(r[0]).not.toBe(a);
    expect(r[0]!.contact_company_name).toBe("ACME");
    expect(r[1]).toBe(b);
  });
});
