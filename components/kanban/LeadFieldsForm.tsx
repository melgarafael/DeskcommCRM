"use client";

import { useActiveOrg, useModulosLigados } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useEffect, useImperativeHandle, useState, type Ref } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Lead } from "@/lib/types/leads";
import { MOEDA_PADRAO, simboloDaMoeda } from "@/lib/money";
import { useVendasDoNegocio } from "@/hooks/vendas/useVendasRegistradas";
import { soChavesAlteradas } from "@/lib/leads/custom-fields-so-diff";
import { CustomFieldsEditor, type CustomFieldDef } from "@/components/contacts/CustomFieldsEditor";
import { ContactTagsEditor } from "@/components/inbox/ContactTagsEditor";
import { MODULO_FATURACAO_DO_NEGOCIO } from "@/lib/leads/faturacao";
import { CamposDeFaturacao } from "./CamposDeFaturacao";
import { useDealFieldsForm, type DealFormValues } from "./useDealFieldsForm";
import { EcoDoValor } from "./EcoDoValor";
import type { CampoConfirmadoDoDocumento } from "./RevisaoDoDocumento";

/**
 * As etiquetas do negócio SAÍRAM deste formulário (#2979): quem as edita é o
 * `ContactTagsEditor`, que grava na hora em `crm_leads.tags`. Manter um
 * `tagsRaw` aqui seria pior do que redundância — "Salvar" reenviaria a lista
 * carregada na abertura do dossiê e DESFARIA em silêncio a etiqueta que a
 * pessoa acabou de criar no editor.
 */
export interface ControleDosCamposDoNegocio {
  confirmarCampo: (confirmado: CampoConfirmadoDoDocumento) => void;
}

interface Props {
  lead: Lead;
  pipelineId: string;
  fieldDefs?: CustomFieldDef[];
  /** Quando o salvamento dá certo. O dossiê NÃO fecha aqui — ver abaixo. */
  onSaved?: () => void;
  /** O dossiê não tem "cancelar"; o diálogo tem. */
  onCancel?: () => void;
  /** Confirmação externa do próprio card: preserva os outros campos em edição. */
  controle?: Ref<ControleDosCamposDoNegocio>;
  /**
   * A DESCRIÇÃO ALTA (#4151): na página inteira do negócio ela é o campo que se
   * lê e se reescreve, e três linhas davam uma janela de 3,5 linhas de texto
   * para o único campo longo do formulário. Na gaveta de 28rem o padrão continua
   * sendo o de sempre — não é a mesma régua de espaço.
   */
  descricaoAlta?: boolean;
}

/**
 * Os campos do lead — extraídos do `EditLeadDialog` para o dossiê usar os
 * MESMOS, em vez de uma cópia que diverge no mês.
 *
 * `onSaved` existe para o dossiê NÃO FECHAR ao salvar: quem edita precisa ver a
 * atividade que acabou de gerar entrar na timeline. Fechar esconderia o
 * registro justamente de quem o produziu — a funcionalidade que prova "sua ação
 * fica registrada" provaria isso para todo mundo menos para o autor.
 */
export function LeadFieldsForm({ lead, pipelineId, fieldDefs = [], onSaved, onCancel, controle, descricaoAlta = false }: Props) {
  const t = useT();
  const org = useActiveOrg();
  // O portão da instalação (#6420, fatia 1): sem o módulo ligado, a seção de
  // faturação não existe na tela — e a API também recusa os campos.
  const faturacaoLigada = useModulosLigados().includes(MODULO_FATURACAO_DO_NEGOCIO);
  // A moeda do negócio JÁ GRAVADO vence: trocar a moeda da empresa não
  // reescreve o que nasceu antes, e o cartão e o dossiê mostram a persistida.
  const moedaDoValor = lead.currency ?? org?.currency ?? MOEDA_PADRAO;
  // Com venda registrada, o Valor É a soma das vendas (o banco grava em
  // `value_cents`, migration 9450) e a soma aparece no bloco Vendas do negócio.
  // Sem venda, o campo daqui é a ESTIMATIVA ("Valor previsto", doc 413 B): ela
  // alimenta a previsão do funil, as metas e o Faturamento. O critério é o do
  // `EditLeadDialog`: a lista OU a coluna do negócio.
  const { data: vendas } = useVendasDoNegocio(lead.id);
  const valorPelasVendas = (Array.isArray(vendas) && vendas.length > 0) || lead.valor_pelas_vendas === true;
  const [customFields, setCustomFields] = useState<Record<string, unknown>>(lead.custom_fields ?? {});
  // A RÉGUA do diff (issue #2132): o valor carregado ao abrir. Só o que a
  // pessoa mudar daqui vai viajar — devolver o objeto inteiro sobrescrevia o
  // que outra pessoa (ou o MCP `crm_update_lead`) mudou com a ficha aberta.
  const [camposCarregados, setCamposCarregados] = useState<Record<string, unknown>>(
    lead.custom_fields ?? {},
  );

  const { form, save, isPending, faturacao, setFaturacao } = useDealFieldsForm(lead, pipelineId, moedaDoValor, valorPelasVendas);

  useEffect(() => {
    setCustomFields(lead.custom_fields ?? {});
    setCamposCarregados(lead.custom_fields ?? {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead.id]);

  useImperativeHandle(controle, () => ({
    confirmarCampo(confirmacao) {
      // A confirmação pode terminar depois de a pessoa abrir outro card.
      if (confirmacao.leadId !== lead.id) return;
      const { campo, valor } = confirmacao;
      // O evento já gravou este valor: atualiza o campo e a régua do diff,
      // preservando os outros rascunhos. Não remonta o formulário (#2132).
      setCustomFields((atuais) => ({ ...atuais, [campo]: valor }));
      setCamposCarregados((atuais) => ({ ...atuais, [campo]: valor }));
    },
  }), [lead.id]);

  async function onSubmit(values: DealFormValues) {
    const result = await save(values, fieldDefs.length > 0
      ? { custom_fields: soChavesAlteradas(camposCarregados, customFields) }
      : {});
    if (result) {
      // Keep the custom field baseline at the submitted values, not newer drafts.
      setCamposCarregados({ ...customFields });
      onSaved?.();
    }
  }


  return (
    <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="title">{t("Título")}</Label>
          <Input
            id="title"
            {...form.register("title", { required: true, minLength: 2 })}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="description">{t("Descrição")}</Label>
          <Textarea id="description" rows={descricaoAlta ? 10 : 3} {...form.register("description")} />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* Com venda, o campo some: o valor é a soma, no bloco Vendas, e o
              "Registrar venda" de lá é a única porta de "quanto vendeu" (#5124). */}
          {!valorPelasVendas && (
            <div className="space-y-2">
              {/* O rótulo segue a moeda do NEGÓCIO (a organização é a reserva):
                    `R$` em duro mentia para quem opera em euro. */}
              <Label htmlFor="valueReais">{t("Valor previsto")} ({simboloDaMoeda(moedaDoValor)})</Label>
              <Input id="valueReais" inputMode="decimal" placeholder="0,00" {...form.register("valueReais")} />
              <EcoDoValor control={form.control} moeda={moedaDoValor} />
              {form.formState.errors.valueReais && (
                <p className="text-xs text-error-fg">
                  {t(form.formState.errors.valueReais.message ?? "")}
                </p>
              )}
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="expected_close_date">{t("Fechamento previsto")}</Label>
            <Input
              id="expected_close_date"
              type="date"
              {...form.register("expected_close_date")}
            />
          </div>
        </div>

        {/* A MENSALIDADE (fatia 1 da #3602) no dossiê: o mesmo par de campos do
            diálogo do funil, com a mesma leitura — quem edita o negócio da
            conversa não deveria precisar abrir o quadro para corrigir o
            contrato. */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="valorRecorrenteReais">
              {t("Valor recorrente (mensal)")} ({simboloDaMoeda(moedaDoValor)})
            </Label>
            <Input
              id="valorRecorrenteReais"
              inputMode="decimal"
              placeholder="0,00"
              {...form.register("valorRecorrenteReais")}
            />
            <EcoDoValor
              control={form.control}
              moeda={moedaDoValor}
              campo="valorRecorrenteReais"
            />
            {form.formState.errors.valorRecorrenteReais && (
              <p className="text-xs text-error-fg">
                {form.formState.errors.valorRecorrenteReais.message}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="recorrenciaMeses">{t("Duração (meses)")}</Label>
            <Input
              id="recorrenciaMeses"
              inputMode="numeric"
              placeholder={t("sem prazo")}
              {...form.register("recorrenciaMeses")}
            />
            {form.formState.errors.recorrenciaMeses && (
              <p className="text-xs text-error-fg">
                {form.formState.errors.recorrenciaMeses.message}
              </p>
            )}
          </div>
        </div>

        {faturacaoLigada && <CamposDeFaturacao valores={faturacao} onChange={setFaturacao} />}

        <div className="space-y-2">
          {/* A etiqueta do NEGÓCIO (#2979): o MESMO editor do Inbox, gravando
              na OUTRA caixa — `crm_leads.tags` por `PATCH /api/v1/leads/{id}`,
              nunca o perfil do contato. Ele grava na hora; por isso o dossiê
              não carrega mais o campo de texto livre que substituía a lista. */}
          <p className="text-sm font-medium">{t("Tags do negócio")}</p>
          <ContactTagsEditor
            entityType="lead"
            entityId={lead.id}
            pipelineId={pipelineId}
            orgId={org?.orgId ?? ""}
            tags={lead.tags ?? []}
          />
        </div>

        {fieldDefs.length > 0 && (
          <div className="space-y-2 border-t border-border pt-4">
            <p className="text-sm font-medium">{t("Campos do funil")}</p>
            <CustomFieldsEditor
              fields={fieldDefs}
              value={customFields}
              onChange={setCustomFields}
              mode="lead"
              leadId={lead.id}
            />
          </div>
        )}

      <div className="flex justify-end gap-2">
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={isPending}>
            {t("Cancelar")}
          </Button>
        )}
        <Button type="submit" disabled={isPending}>
          {isPending ? t("Salvando…") : t("Salvar")}
        </Button>
      </div>
    </form>
  );
}
