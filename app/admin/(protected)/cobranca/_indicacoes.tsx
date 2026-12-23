import { CopiarLinkDeIndicacao } from "@/components/cobranca/CopiarLinkDeIndicacao";
import { formatadorDeData } from "@/lib/cobranca/fuso";
import { linkDeIndicacao, type IndicacaoDaLista } from "@/lib/cobranca/indicacao";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { formatCents } from "@/lib/money";

import { FormularioDoPercentualDeIndicacao } from "./_percentual-de-comissao";

/**
 * A aba Indicações de /admin/cobranca: o percentual da comissão da INSTALAÇÃO
 * (campo «Comissão de indicação (%)», #6442), a indicadora, a indicada e o dono
 * de cada uma, se a assinatura está paga e a comissão, com o link da empresa
 * que indica. Só é montada com a cobrança ligada (a página responde 404 antes
 * de chegar aqui).
 */
export function IndicacoesDaCobranca({
  indicacoes,
  base,
  idioma,
  percentualDeComissao,
}: {
  indicacoes: IndicacaoDaLista[] | null;
  base: string;
  idioma: Idioma;
  /** Percentual inteiro (0..100) em vigor na instalação; 20 quando não gravado. */
  percentualDeComissao: number;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const data = formatadorDeData(idioma, null, { dateStyle: "short" });
  const conteudo = !indicacoes ? (
    <p className="text-sm text-muted-foreground">{t("Não foi possível carregar as indicações agora.")}</p>
  ) : indicacoes.length === 0 ? (
    <p className="text-sm text-muted-foreground">{t("Nenhuma indicação registrada ainda.")}</p>
  ) : (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {t("Cada linha é uma empresa que nasceu pelo link de outra. Quem revende confere antes de pagar.")}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-muted-foreground">
              <th className="py-2 pr-4 font-medium">{t("Indicadora")}</th>
              <th className="pr-4 font-medium">{t("Dono da indicadora")}</th>
              <th className="pr-4 font-medium">{t("Indicada")}</th>
              <th className="pr-4 font-medium">{t("Dono da indicada")}</th>
              <th className="pr-4 font-medium">{t("Quando")}</th>
              <th className="pr-4 font-medium">{t("Assinatura paga")}</th>
              <th className="pr-4 font-medium">{t("Comissão")}</th>
              <th className="font-medium">{t("Link da indicadora")}</th>
            </tr>
          </thead>
          <tbody>
            {indicacoes.map((linha) => {
              const link = linkDeIndicacao(base, linha.indicadora.id);
              const { comissao } = linha;
              return (
                <tr key={`${linha.indicadora.id}-${linha.indicada.id}`} className="border-t">
                  <td className="py-2 pr-4">{linha.indicadora.nome}</td>
                  <td className="pr-4">{linha.indicadora.dono.email ?? "—"}</td>
                  <td className="pr-4">{linha.indicada.nome}</td>
                  <td className="pr-4">{linha.indicada.dono.email ?? "—"}</td>
                  <td className="pr-4">{data.format(new Date(linha.em))}</td>
                  <td className="pr-4">{comissao ? (comissao.paga ? t("Sim") : t("Não")) : "—"}</td>
                  <td className="pr-4">{comissao ? formatCents(comissao.comissaoCents, comissao.moeda) : "—"}</td>
                  <td className="py-1">{link ? <CopiarLinkDeIndicacao link={link} /> : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      <FormularioDoPercentualDeIndicacao percentualInicial={percentualDeComissao} />
      {conteudo}
    </div>
  );
}
