import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import type { CustoDoAssistente } from "@/lib/assistente-gerencial/custo";

export function ConsumoDoAssistente({ custo }: { custo: CustoDoAssistente | null }) {
  const t = useT();
  return (
    <Card className="mb-6 space-y-2 p-4">
      <h2 className="font-medium">{t("Custo do assistente nos últimos 30 dias")}</h2>
      <p className="text-muted-foreground text-sm">{t("O assistente usa a credencial da empresa. Em planos por assinatura, o custo exibido é o valor equivalente de API.")}</p>
      {custo === null ? (
        <p>{t("Não foi possível consultar o custo.")}</p>
      ) : custo.chamadas === 0 ? (
        <p>{t("Nenhuma chamada no período.")}</p>
      ) : (
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div><dt>{t("Chamadas de IA")}</dt><dd>{custo.chamadas}</dd></div>
          <div>
            <dt>{t("Custo conhecido")}</dt>
            <dd>{custo.custo_cents === null ? "—" : new Intl.NumberFormat(undefined, {
              style: "currency", currency: "USD", maximumFractionDigits: 6,
            }).format(custo.custo_cents / 100)}</dd>
          </div>
          <div><dt>{t("Chamadas sem preço")}</dt><dd>{custo.sem_preco}</dd></div>
        </dl>
      )}
    </Card>
  );
}
