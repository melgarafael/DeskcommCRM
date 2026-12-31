"use client";

import type { ReactNode } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { InputAction } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { copyToClipboard } from "@/lib/clipboard";

/**
 * Valor que se leva daqui para outro painel (endereço de retorno, token): só
 * leitura, com o botão de copiar na altura do campo.
 */
export function CampoParaCopiar({
  id,
  label,
  valor,
  description,
  "data-testid": testid,
  testidDoBotao,
}: {
  id: string;
  label: ReactNode;
  valor: string;
  description?: ReactNode;
  "data-testid"?: string;
  testidDoBotao?: string;
}) {
  const t = useT();

  async function copiar() {
    if (await copyToClipboard(valor)) toast.success(t("Copiado."));
    else toast.error(t("Não deu para copiar. Selecione o texto e copie à mão."));
  }

  return (
    <InputAction
      id={id}
      label={label}
      description={description}
      action={
        <Button
          type="button"
          variant="outline"
          data-testid={testidDoBotao}
          onClick={() => void copiar()}
        >
          {t("Copiar")}
        </Button>
      }
    >
      <Input
        readOnly
        value={valor}
        data-testid={testid}
        className="font-mono"
        onFocus={(e) => e.currentTarget.select()}
      />
    </InputAction>
  );
}
