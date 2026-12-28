"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { perfilDoPais } from "@/lib/legal/perfil-do-pais";
import {
  rotuloDoNumeroFiscal,
  type ValoresDeFaturacaoNoFormulario,
} from "@/lib/leads/faturacao";

interface Props {
  valores: ValoresDeFaturacaoNoFormulario;
  onChange: (valores: ValoresDeFaturacaoNoFormulario) => void;
}

/**
 * A FATURAÇÃO DO NEGÓCIO (issue #6420, fatia 1) — a escolha «Faturar a: o
 * próprio contato ou uma empresa» e, quando é empresa, razão social, número
 * fiscal e o endereço fiscal separado do de entrega.
 *
 * O rótulo do documento sai do PERFIL DO PAÍS da organização (o mesmo
 * `perfilDoPais` do contato): no Brasil é «CNPJ», em Portugal «NIPC», e o
 * catálogo pt-PT pode dizer «NIF/NIPC». A validação de verdade é no servidor
 * (`lib/leads/faturacao.ts`), que é quem conhece a organização — aqui a tela
 * só não mente sobre o que se pede.
 *
 * Componente controlado, usado pelo dossiê (`LeadFieldsForm`) e pelo diálogo do
 * quadro (`EditLeadDialog`): o estado mora no formulário de cada um e vira o
 * recorte de faturação no PATCH por `faturacaoParaOPatch`.
 */
export function CamposDeFaturacao({ valores, onChange }: Props) {
  const t = useT();
  const org = useActiveOrg();
  const perfil = perfilDoPais(org?.country);
  const rotuloDoNumero = t(rotuloDoNumeroFiscal(perfil));
  const faturaEmpresa = valores.billing_to === "company";
  const atualiza = (parcial: Partial<ValoresDeFaturacaoNoFormulario>) =>
    onChange({ ...valores, ...parcial });

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <p className="text-sm font-medium">{t("Faturar a")}</p>
      <div className="flex flex-wrap gap-4" role="radiogroup" aria-label={t("Faturar a")}>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="radio"
            name="billing_to"
            value="contact"
            checked={!faturaEmpresa}
            onChange={() => atualiza({ billing_to: "contact" })}
          />
          <span>{t("O próprio contato")}</span>
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="radio"
            name="billing_to"
            value="company"
            checked={faturaEmpresa}
            onChange={() => atualiza({ billing_to: "company" })}
          />
          <span>{t("Uma empresa")}</span>
        </label>
      </div>

      {faturaEmpresa && (
        <div className="space-y-3" data-testid="campos-de-faturacao-da-empresa">
          <div className="space-y-2">
            <Label htmlFor="billing_company_name">{t("Razão social")}</Label>
            <Input
              id="billing_company_name"
              value={valores.billing_company_name}
              onChange={(e) => atualiza({ billing_company_name: e.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="billing_tax_id">{rotuloDoNumero}</Label>
            <Input
              id="billing_tax_id"
              value={valores.billing_tax_id}
              placeholder={perfil.codigo === "PT" ? perfil.documento.exemplo : undefined}
              onChange={(e) => atualiza({ billing_tax_id: e.target.value })}
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={valores.billing_address_same_as_delivery}
              onChange={(e) =>
                atualiza({ billing_address_same_as_delivery: e.target.checked })
              }
            />
            <span>{t("Endereço de cobrança igual ao de entrega")}</span>
          </label>
          {!valores.billing_address_same_as_delivery && (
            <div className="space-y-2">
              <Label htmlFor="billing_address">{t("Endereço fiscal")}</Label>
              <Textarea
                id="billing_address"
                rows={2}
                value={valores.billing_address}
                onChange={(e) => atualiza({ billing_address: e.target.value })}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
