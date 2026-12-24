/**
 * A faturação (#6420) dentro da política de rascunho dos dois editores (#6940):
 * os cinco campos valem juntos, só viajam quando mudaram, e a atualização de
 * outra pessoa não apaga o que está sendo digitado.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Lead } from "@/lib/types/leads";

const { mutateAsync } = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/kanban/useUpdateLead", () => ({ useEditLead: () => ({ mutateAsync, isPending: false }) }));

import { useDealFieldsForm } from "./useDealFieldsForm";

const EMPRESA = {
  billing_to: "company" as const,
  billing_company_name: "Loja Lda",
  billing_tax_id: "503504564",
  billing_address: "",
  billing_address_same_as_delivery: true,
};

function negocio(patch: Partial<Lead> = {}): Lead {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    title: "Encomenda",
    description: null,
    value_cents: 1000,
    recurring_value_cents: null,
    recurring_months: null,
    expected_close_date: null,
    contact_id: null,
    updated_at: "2026-12-24T10:00:00.000Z",
    ...patch,
  } as Lead;
}

function montar(lead = negocio()) {
  return renderHook(({ l }: { l: Lead }) => useDealFieldsForm(l, "funil", "EUR", false), { initialProps: { l: lead } });
}

afterEach(() => {
  cleanup();
  mutateAsync.mockReset();
});

describe("faturação no formulário do negócio", () => {
  it("mudar só o título não manda a faturação", async () => {
    mutateAsync.mockResolvedValue({});
    const { result } = montar(negocio(EMPRESA));
    act(() => result.current.form.setValue("title", "Outra encomenda"));
    await act(async () => void (await result.current.save(result.current.form.getValues())));
    expect(mutateAsync.mock.calls[0]![0].patch).toEqual({ title: "Outra encomenda" });
  });

  it("escolher empresa manda os cinco campos juntos, e o segundo Salvar não os reenvia", async () => {
    mutateAsync.mockResolvedValue({});
    const { result } = montar();
    act(() => result.current.setFaturacao(EMPRESA));
    let retorno: { hasDraft: boolean } | null = null;
    await act(async () => { retorno = await result.current.save(result.current.form.getValues()); });
    expect(mutateAsync.mock.calls[0]![0].patch).toEqual({ ...EMPRESA, billing_address: null });
    expect(retorno).toEqual({ hasDraft: false });
    await act(async () => void (await result.current.save(result.current.form.getValues())));
    expect(mutateAsync.mock.calls[1]![0].patch).toEqual({});
  });

  it("digitar a empresa e voltar ao contato não é edição", async () => {
    mutateAsync.mockResolvedValue({});
    const { result } = montar();
    act(() => result.current.setFaturacao({ ...EMPRESA, billing_to: "contact" }));
    let retorno: { hasDraft: boolean } | null = null;
    await act(async () => { retorno = await result.current.save(result.current.form.getValues()); });
    expect(mutateAsync.mock.calls[0]![0].patch).toEqual({});
    expect(retorno).toEqual({ hasDraft: false });
  });

  it("a atualização de outra pessoa entra quando ninguém mexeu, e não apaga o rascunho", () => {
    const { result, rerender } = montar();
    rerender({ l: negocio({ ...EMPRESA, updated_at: "2026-12-24T10:01:00.000Z" }) });
    expect(result.current.faturacao).toEqual(EMPRESA);

    act(() => result.current.setFaturacao({ ...EMPRESA, billing_company_name: "Em digitação" }));
    rerender({
      l: negocio({ ...EMPRESA, billing_tax_id: "999999990", updated_at: "2026-12-24T10:02:00.000Z" }),
    });
    expect(result.current.faturacao).toEqual({ ...EMPRESA, billing_company_name: "Em digitação" });
  });
});
