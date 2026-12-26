"use client";

import { useEffect, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";
import { useEditLead } from "@/hooks/kanban/useUpdateLead";
import { updateLeadSchema, type UpdateLeadInput } from "@/lib/schemas/leads";
import type { Lead } from "@/lib/types/leads";
import { parseReaisToCents } from "@/lib/money";
import { lerRecorrenciaDoFormulario } from "@/lib/leads/valor-recorrente";
import {
  CAMPOS_DE_FATURACAO,
  faturacaoParaOFormulario,
  faturacaoParaOPatch,
  type FaturacaoDoNegocio,
  type ValoresDeFaturacaoNoFormulario,
} from "@/lib/leads/faturacao";

export interface DealFormValues extends ValoresDeFaturacaoNoFormulario {
  title: string;
  description: string;
  valueReais: string;
  valorRecorrenteReais: string;
  recorrenciaMeses: string;
  expected_close_date: string;
  contactId: string | null;
}

type Field = keyof DealFormValues;

// The recurrence is one edit: retaining a changed duration while refreshing
// its untouched amount could turn the draft into an invalid orphan duration.
const groups: readonly (readonly Field[])[] = [
  ["title"],
  ["description"],
  ["valueReais"],
  ["valorRecorrenteReais", "recorrenciaMeses"],
  ["expected_close_date"],
  ["contactId"],
  // Faturar a (#6420): destino, firma, número e morada valem juntos. Misturar a
  // firma digitada aqui com o número gravado por outra pessoa daria uma fatura errada.
  CAMPOS_DE_FATURACAO,
];

/** Sem o que a tela esconde: firma de quem fatura ao contato, morada igual à de entrega. */
function faturacaoNormalizada(dados: FaturacaoDoNegocio): ValoresDeFaturacaoNoFormulario {
  return faturacaoParaOFormulario(faturacaoParaOPatch(faturacaoParaOFormulario(dados)));
}

function centsToReais(cents: number | null | undefined): string {
  return cents == null ? "" : (cents / 100).toFixed(2).replace(".", ",");
}

function monthsToString(months: number | null | undefined): string {
  return months == null ? "" : String(months);
}

function fromLead(lead: Lead): DealFormValues {
  return {
    title: lead.title,
    description: lead.description ?? "",
    valueReais: centsToReais(lead.value_cents),
    valorRecorrenteReais: centsToReais(lead.recurring_value_cents),
    recorrenciaMeses: monthsToString(lead.recurring_months),
    expected_close_date: lead.expected_close_date ?? "",
    contactId: lead.contact_id ?? null,
    ...faturacaoNormalizada(lead),
  };
}

function changed(values: DealFormValues, baseline: DealFormValues, fields: readonly Field[]): boolean {
  return fields.some((field) => values[field] !== baseline[field]);
}

function copyField<K extends Field>(target: DealFormValues, source: DealFormValues, field: K) {
  target[field] = source[field];
}

interface FormSession {
  leadId: string;
  open: boolean;
  baseline: DealFormValues;
  server: DealFormValues;
  serverUpdatedAt: string;
  deferred: Set<readonly Field[]>;
  pending: ReadonlySet<Field> | null;
}

/** Shared field-level save and refresh policy for the two deal editors (#6940). */
export function useDealFieldsForm(
  lead: Lead,
  pipelineId: string,
  moeda: string,
  valorPelasVendas: boolean,
  open = true,
) {
  const t = useT();
  const edit = useEditLead(pipelineId);
  const initial = fromLead(lead);
  const form = useForm<DealFormValues>({ defaultValues: initial });
  const { getValues, reset, setValue, setError } = form;
  const [billing_to, billing_company_name, billing_tax_id, billing_address, billing_address_same_as_delivery] =
    useWatch({ control: form.control, name: CAMPOS_DE_FATURACAO });
  const faturacao: ValoresDeFaturacaoNoFormulario = {
    billing_to, billing_company_name, billing_tax_id, billing_address, billing_address_same_as_delivery,
  };
  function setFaturacao(valores: ValoresDeFaturacaoNoFormulario) {
    for (const campo of CAMPOS_DE_FATURACAO) setValue(campo, valores[campo]);
  }
  const session = useRef<FormSession>({
    leadId: lead.id, open, baseline: { ...initial }, server: initial,
    serverUpdatedAt: lead.updated_at, deferred: new Set(), pending: null,
  });

  useEffect(() => {
    const incoming = fromLead(lead);
    const current = session.current;
    if (current.leadId !== lead.id || current.open !== open) {
      session.current = {
        leadId: lead.id, open, baseline: { ...incoming }, server: incoming,
        serverUpdatedAt: lead.updated_at, deferred: new Set(), pending: null,
      };
      if (open) reset(incoming);
      return;
    }
    if (!open || Date.parse(lead.updated_at) < Date.parse(current.serverUpdatedAt)) return;

    const values = getValues();
    for (const group of groups) {
      if (!changed(incoming, current.server, group)) continue;
      if (changed(values, current.baseline, group) || group.some((field) => current.pending?.has(field))) {
        current.deferred.add(group);
        continue;
      }
      for (const field of group) {
        copyField(current.baseline, incoming, field);
        setValue(field, incoming[field]);
      }
      current.deferred.delete(group);
    }
    current.server = incoming;
    current.serverUpdatedAt = lead.updated_at;
  }, [lead, open, getValues, reset, setValue]);

  async function save(formValues: DealFormValues, additionalPatch: UpdateLeadInput = {}) {
    const current = session.current;
    if (current.pending) return null;
    // Escolher «Uma empresa», digitar e voltar ao contato não é edição: o que
    // ficou escondido sai antes da comparação, e o Salvar não vira linha na timeline.
    const daFaturacao = faturacaoNormalizada(formValues);
    const values: DealFormValues = { ...formValues, ...daFaturacao };
    setFaturacao(daFaturacao);
    const baseline = current.baseline;
    const edited = new Set<Field>();
    for (const group of groups) {
      if (group.includes("valueReais") && valorPelasVendas) continue;
      if (changed(values, baseline, group)) group.forEach((field) => edited.add(field));
    }

    const patch: Record<string, unknown> = { ...additionalPatch };
    if (edited.has("title")) patch.title = values.title.trim();
    if (edited.has("description")) patch.description = values.description.trim() || null;
    if (edited.has("expected_close_date")) patch.expected_close_date = values.expected_close_date || null;
    if (edited.has("contactId")) patch.contact_id = values.contactId;
    if (edited.has("billing_to")) Object.assign(patch, faturacaoParaOPatch(values));
    if (edited.has("valueReais")) {
      const reais = values.valueReais.trim();
      const cents = reais ? parseReaisToCents(reais, moeda) : null;
      if (reais && cents === null) {
        setError("valueReais", { message: t("Valor inválido") });
        return null;
      }
      patch.value_cents = cents;
    }
    if (edited.has("valorRecorrenteReais")) {
      // Clearing a previously populated amount clears its duration, too.
      const clearedAmount = baseline.valorRecorrenteReais !== "" && values.valorRecorrenteReais.trim() === "";
      const leitura = lerRecorrenciaDoFormulario(values.valorRecorrenteReais, clearedAmount ? "" : values.recorrenciaMeses, moeda);
      if (!leitura.ok) {
        setError(leitura.campo === "valor" ? "valorRecorrenteReais" : "recorrenciaMeses", {
          message: leitura.motivo === "valor_invalido"
            ? t("Valor inválido")
            : leitura.motivo === "duracao_invalida"
              ? t("Duração inválida")
              : t("Informe a mensalidade para usar a duração"),
        });
        return null;
      }
      Object.assign(patch, leitura.trio);
    }

    const parsed = updateLeadSchema.safeParse(patch);
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? t("Dados inválidos"));
      return null;
    }

    const submitted = { ...values };
    current.pending = edited;
    try {
      const response = await edit.mutateAsync({ leadId: lead.id, patch: parsed.data });
      // A save from an earlier dialog opening or card cannot update the new one.
      if (session.current !== current) return null;
      // The full response also carries edits made by other operators while
      // this request was in flight. Prefer an even newer prop if one arrived.
      const receipt = response?.data;
      if (receipt?.updated_at && !(Date.parse(receipt.updated_at) < Date.parse(current.serverUpdatedAt))) {
        current.server = fromLead(receipt);
        current.serverUpdatedAt = receipt.updated_at;
      }
      const written = parsed.data;
      const confirmed: DealFormValues = receipt?.updated_at ? current.server : {
        title: written.title ?? submitted.title,
        description: written.description === undefined ? submitted.description : written.description ?? "",
        valueReais: written.value_cents === undefined ? submitted.valueReais : centsToReais(written.value_cents),
        valorRecorrenteReais: written.recurring_value_cents === undefined ? submitted.valorRecorrenteReais : centsToReais(written.recurring_value_cents),
        recorrenciaMeses: written.recurring_months === undefined ? submitted.recorrenciaMeses : monthsToString(written.recurring_months),
        expected_close_date: written.expected_close_date === undefined ? submitted.expected_close_date : written.expected_close_date ?? "",
        contactId: written.contact_id === undefined ? submitted.contactId : written.contact_id,
        ...faturacaoNormalizada(submitted),
      };
      const latest = getValues();
      for (const group of groups) {
        if (group.some((field) => edited.has(field))) {
          // Advance the baseline for this save only; typing after the request
          // began remains a draft against the newly committed values.
          const newerDraft = changed(latest, submitted, group);
          for (const field of group) {
            copyField(current.baseline, confirmed, field);
            if (!newerDraft) setValue(field, confirmed[field]);
          }
          current.deferred.delete(group);
        } else if (receipt?.updated_at || current.deferred.has(group)) {
          if (changed(latest, current.baseline, group)) {
            current.deferred.add(group);
          } else {
            // Receipt values may refresh untouched fields even before a prop update.
            for (const field of group) {
              copyField(current.baseline, current.server, field);
              setValue(field, current.server[field]);
            }
            current.deferred.delete(group);
          }
        }
      }
      toast.success(t("Negócio atualizado"));
      const hasDraft = groups.some((group) =>
        !(valorPelasVendas && group.includes("valueReais")) && changed(getValues(), current.baseline, group),
      );
      return { hasDraft };
    } catch {
      // The mutation hook already shows the error; leave the draft intact.
      return null;
    } finally {
      current.pending = null;
    }
  }

  return { form, save, faturacao, setFaturacao, isPending: edit.isPending || form.formState.isSubmitting };
}
