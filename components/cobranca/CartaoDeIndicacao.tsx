import { Card } from "@/components/ui/card";
import { CopiarLinkDeIndicacao } from "@/components/cobranca/CopiarLinkDeIndicacao";
import type { RelatorioDoIndicador } from "@/lib/cobranca/indicacao";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { formatCents } from "@/lib/money";

/**
 * O link de indicação da empresa-cliente e as empresas que nasceram por ele.
 * Sem hooks: é desenhado pelo servidor, no idioma de quem abriu. O cartão só
 * aparece com a cobrança ligada — quem decide é a página.
 */
export function CartaoDeIndicacao({
  link,
  relatorio,
  idioma,
}: {
  link: string;
  relatorio: RelatorioDoIndicador | null;
  idioma: Idioma;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const indicadas = relatorio?.indicadas ?? [];
  // Uma assinatura por empresa (`organization_id` é a PK de cobranca_assinaturas).
  const linhaDa = new Map((relatorio?.linhas ?? []).map((l) => [l.organizacaoId, l]));

  return (
    <Card className="max-w-3xl space-y-4 p-6">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">{t("Programa de indicação")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("Indique outras empresas com o seu link e acompanhe quem chegou por ele.")}
        </p>
      </div>

      <div className="space-y-2">
        <label className="block text-xs font-medium text-muted-foreground" htmlFor="link-de-indicacao">
          {t("Seu link de indicação")}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id="link-de-indicacao"
            readOnly
            value={link}
            className="h-9 min-w-0 flex-1 rounded-md border bg-muted/40 px-3 font-mono text-xs"
          />
          <CopiarLinkDeIndicacao link={link} />
        </div>
      </div>

      {!relatorio ? (
        <p className="text-sm text-muted-foreground">{t("Não foi possível carregar o relatório de indicações agora.")}</p>
      ) : indicadas.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Nenhuma empresa indicada ainda.")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-2 pr-4 font-medium">{t("Indicada")}</th>
                <th className="pr-4 font-medium">{t("Assinatura paga")}</th>
                <th className="font-medium">{t("Comissão")}</th>
              </tr>
            </thead>
            <tbody>
              {indicadas.map((indicada) => {
                const linha = linhaDa.get(indicada.id);
                return (
                  <tr key={indicada.id} className="border-t">
                    <td className="py-2 pr-4">{indicada.nome}</td>
                    <td className="pr-4">{linha ? (linha.paga ? t("Sim") : t("Não")) : "—"}</td>
                    <td>{linha ? formatCents(linha.comissaoCents, linha.moeda) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {relatorio && relatorio.resumo.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">{t("A receber")}</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">{t("Moeda")}</th>
                  <th className="pr-4 font-medium">{t("Assinaturas pagas")}</th>
                  <th className="font-medium">{t("Valor")}</th>
                </tr>
              </thead>
              <tbody>
                {relatorio.resumo.map((resumo) => (
                  <tr key={resumo.moeda} className="border-t">
                    <td className="py-2 pr-4">{resumo.moeda}</td>
                    <td className="pr-4">{resumo.assinaturasPagas}</td>
                    <td>{formatCents(resumo.comissaoCents, resumo.moeda)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        {t("A comissão é calculada sobre assinaturas pagas; o pagamento é de quem revende, que confere antes de pagar.")}
      </p>
    </Card>
  );
}
