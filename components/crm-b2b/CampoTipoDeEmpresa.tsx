"use client";

import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import {
  ROTULO_DO_TIPO_DE_EMPRESA,
  TIPOS_DE_EMPRESA,
  type TipoDeEmpresa,
} from "@/lib/legal/perfil-do-pais";

/** O tipo de empresa, onde o país confere documentos diferentes por tipo. */
export function CampoTipoDeEmpresa({
  valor,
  onChange,
}: {
  /** `null` = empresa sem tipo gravado (a importação não o grava). */
  valor: TipoDeEmpresa | null;
  onChange: (tipo: TipoDeEmpresa) => void;
}) {
  const t = useT();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="legal_nature">{t("Tipo de empresa")}</Label>
      <select
        id="legal_nature"
        className="h-9 rounded-md border border-input bg-background px-3 text-sm"
        value={valor ?? ""}
        onChange={(e) => onChange(e.target.value as TipoDeEmpresa)}
      >
        {valor === null ? (
          <option value="" disabled>
            {t("Selecione…")}
          </option>
        ) : null}
        {TIPOS_DE_EMPRESA.map((tipo) => (
          <option key={tipo} value={tipo}>
            {t(ROTULO_DO_TIPO_DE_EMPRESA[tipo])}
          </option>
        ))}
      </select>
    </div>
  );
}
