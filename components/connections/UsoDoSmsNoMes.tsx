"use client";
import { useQuery } from "@tanstack/react-query";

import { Card } from "@/components/ui/card";
import { apiClient } from "@/lib/api/client";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

/**
 * Quanto o SMS custou neste mês (#4415), lido na conta de SMS conectada.
 *
 * Quem atende os EUA por SMS paga por mensagem, e a conta cobra isso fora do
 * CRM. Sem este cartão, quem opera não tinha como dizer ao cliente quanto o
 * canal custou sem abrir o painel do fornecedor. O total é da CONTA, não só do
 * número conectado, e o cartão diz isso.
 */

interface Linha {
  messages: number;
  price: number;
}

interface Uso {
  period_start: string | null;
  period_end: string | null;
  as_of: string | null;
  currency: string | null;
  sms: Linha;
  mms: Linha;
  carrier_fees: number;
  registration_fees: number;
  total: number;
}

export function UsoDoSmsNoMes() {
  const t = useT();
  const idioma = useTagDeIdioma();
  const { data: uso = null, isPending } = useQuery({
    queryKey: ["canal-sms", "uso"],
    queryFn: async () => (await apiClient.get<{ data: Uso | null }>("/api/v1/channels/sms/uso")).data,
  });

  const dinheiro = (valor: number) =>
    uso?.currency
      ? new Intl.NumberFormat(idioma, { style: "currency", currency: uso.currency, maximumFractionDigits: 2 }).format(valor)
      : valor.toFixed(2);
  const inteiro = (valor: number) => new Intl.NumberFormat(idioma).format(valor);

  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="uso-do-sms">
      <div>
        <h3 className="text-sm font-semibold">{t("Uso de SMS neste mês")}</h3>
        <p className="text-xs text-muted-foreground">
          {t(
            "O que a conta de SMS cobrou no mês, pelo painel dela. O total é da conta inteira: se ela atende outros números, eles entram na soma.",
          )}
        </p>
      </div>

      {isPending ? (
        <p className="text-xs text-muted-foreground">{t("Consultando a conta de SMS…")}</p>
      ) : !uso ? (
        <p className="text-xs text-muted-foreground">
          {t("Não foi possível ler o uso na conta de SMS agora. Tente de novo mais tarde.")}
        </p>
      ) : (
        <>
          <table className="w-full text-sm">
            <tbody>
              <tr>
                <td className="py-1">{t("SMS enviados e recebidos")}</td>
                <td className="py-1 text-right tabular-nums">{inteiro(uso.sms.messages)}</td>
                <td className="py-1 text-right tabular-nums">{dinheiro(uso.sms.price)}</td>
              </tr>
              {uso.mms.messages > 0 && (
                <tr>
                  <td className="py-1">{t("Fotos (MMS)")}</td>
                  <td className="py-1 text-right tabular-nums">{inteiro(uso.mms.messages)}</td>
                  <td className="py-1 text-right tabular-nums">{dinheiro(uso.mms.price)}</td>
                </tr>
              )}
              {uso.carrier_fees > 0 && (
                <tr>
                  <td className="py-1">{t("Taxas das operadoras")}</td>
                  <td />
                  <td className="py-1 text-right tabular-nums">{dinheiro(uso.carrier_fees)}</td>
                </tr>
              )}
              {uso.registration_fees > 0 && (
                <tr>
                  <td className="py-1">{t("Registro de remetente (A2P)")}</td>
                  <td />
                  <td className="py-1 text-right tabular-nums">{dinheiro(uso.registration_fees)}</td>
                </tr>
              )}
              <tr className="border-t border-border font-medium">
                <td className="pt-2">{t("Total")}</td>
                <td />
                <td className="pt-2 text-right tabular-nums">{dinheiro(uso.total)}</td>
              </tr>
            </tbody>
          </table>
          <p className="text-xs text-muted-foreground">
            {t(
              "Cada SMS longo é cobrado por parte (160 caracteres, ou 70 com emoji ou acento): o valor já inclui as partes, e a contagem é de mensagens.",
            )}
            {uso.as_of
              ? ` ${t("Atualizado em {data}.").replace("{data}", () => new Date(uso.as_of as string).toLocaleString(idioma))}`
              : ""}
          </p>
        </>
      )}
    </Card>
  );
}
