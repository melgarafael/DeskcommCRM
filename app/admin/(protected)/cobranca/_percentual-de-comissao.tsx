"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { updatePercentualDeIndicacao } from "@/app/actions/settings/updatePercentualDeIndicacao";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { MENSAGEM_DA_RECUSA_DE_ESCRITA, ehRecusaDeEscrita } from "@/lib/auth/recusa-de-escrita-de-admin";
import {
  PERCENTUAL_DE_INDICACAO_MAXIMO,
  PERCENTUAL_DE_INDICACAO_MINIMO,
} from "@/lib/cobranca/faixa-da-comissao";

/**
 * «Comissão de indicação (%)» — o percentual da INSTALAÇÃO que as duas leituras
 * de indicação aplicam sobre o preço do plano pago (#6442, saída 1). Vive na
 * aba Indicações de /admin/cobranca; quem já está na tela é platform admin
 * (a página exige), e a server action repete o gate de escrita.
 */
export function FormularioDoPercentualDeIndicacao({
  percentualInicial,
}: {
  percentualInicial: number;
}) {
  const t = useT();
  const router = useRouter();
  const [valor, setValor] = useState(String(percentualInicial));
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, startTransition] = useTransition();

  const numero = Number(valor);
  const valido =
    valor.trim() !== "" &&
    Number.isInteger(numero) &&
    numero >= PERCENTUAL_DE_INDICACAO_MINIMO &&
    numero <= PERCENTUAL_DE_INDICACAO_MAXIMO;

  function salvar() {
    if (!valido) return;
    setErro(null);
    startTransition(async () => {
      const r = await updatePercentualDeIndicacao({ percentual: numero });
      if (!r.ok) {
        setErro(
          t(
            ehRecusaDeEscrita(r.error)
              ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
              : "Não deu para salvar. Tente de novo em instantes.",
          ),
        );
        return;
      }
      toast.success(t("Percentual de comissão salvo."));
      router.refresh();
    });
  }

  return (
    <Card className="max-w-2xl space-y-4 p-6">
      <div className="space-y-1">
        <Label htmlFor="percentual-de-indicacao">{t("Comissão de indicação (%)")}</Label>
        <Input
          id="percentual-de-indicacao"
          type="number"
          inputMode="numeric"
          min={PERCENTUAL_DE_INDICACAO_MINIMO}
          max={PERCENTUAL_DE_INDICACAO_MAXIMO}
          step={1}
          value={valor}
          onChange={(e) => setValor(e.target.value)}
          className="w-28"
          aria-invalid={!valido}
          aria-describedby={valido ? undefined : "percentual-de-indicacao-faixa"}
        />
        {!valido && (
          <p id="percentual-de-indicacao-faixa" className="text-xs text-destructive">
            {t("Use um número inteiro de 0 a 100.")}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {t(
            "Percentual inteiro de 0 a 100, sobre o preço do plano pago. Vale para a instalação inteira e para os dois painéis de indicação. Sem valor gravado, vale 20%.",
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {t(
            "O novo percentual vale para todas as indicações, inclusive as que já existiam: o \"a receber\" é calculado na hora, e o sistema não guarda a comissão de meses anteriores.",
          )}
        </p>
      </div>
      <Button disabled={pendente || !valido} onClick={() => void salvar()}>
        {t("Salvar percentual")}
      </Button>
      {erro && (
        <p className="text-sm text-destructive" role="alert">
          {erro}
        </p>
      )}
    </Card>
  );
}
