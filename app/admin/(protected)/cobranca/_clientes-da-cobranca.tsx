import Link from "next/link";

import { CopiarLinkDePagamento } from "@/components/admin/cobranca/CopiarLinkDePagamento";
import { EnviarLinkPorEmail } from "@/components/admin/cobranca/EnviarLinkPorEmail";
import { ROTULO_DO_ERRO, ROTULO_DO_ESTADO } from "@/lib/cobranca/rotulos";
import { leituraAtrasada } from "@/lib/cobranca/visao-geral";
import type { ErroDeLeitura, EstadoDaAssinatura } from "@/lib/cobranca/vocabulario";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

import { PaginacaoDosClientes } from "./_paginacao-clientes";

export interface ClienteDaTela {
  id: string;
  display_name: string;
  cobranca_assinaturas: {
    plano_id: string;
    plano_agendado_id: string | null;
    estado: EstadoDaAssinatura;
    trial_ate: string | null;
    prazo_extra_ate: string | null;
    proximo_vencimento: string | null;
    relida_em: string | null;
    ultimo_erro: ErroDeLeitura | null;
    provedor: string | null;
    vencida_desde: string | null;
    link_de_pagamento: string | null;
  };
}

/**
 * A aba Clientes de /admin/cobranca: a tabela das empresas que pagam e o
 * rodapé paginado do #5920.
 *
 * O invólucro de rolagem é `relative overflow-x-auto` (e não só
 * `overflow-x-auto`): o cabeçalho da última coluna usa `<span className="sr-only">`,
 * que é `position: absolute`. Sem um ancestral posicionado DENTRO do contêiner
 * que rola, esse span se ancora no documento, escapa do recorte da rolagem e
 * alarga o `documentElement.scrollWidth` em 375 px (medido: 505 contra 375,
 * mesmo com a tabela rolando dentro do contêiner). Com `relative`, o span fica
 * contido na própria caixa que rola e o documento não ganha largura.
 */
export function ClientesDaCobranca({
  pagantes,
  totalDeClientes,
  pagina,
  tamanho,
  nomeDoPlano,
  idioma,
  agora,
  emailDisponivel = false,
}: {
  pagantes: ClienteDaTela[];
  totalDeClientes: number;
  pagina: number;
  tamanho: number;
  nomeDoPlano: Map<string, string>;
  idioma: Idioma;
  agora: Date;
  /** Há envio de e-mail configurado na instalação. O e-mail da empresa é conferido no clique. */
  emailDisponivel?: boolean;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const data = new Intl.DateTimeFormat(idioma, { dateStyle: "short" });
  const quando = (v: string | null) => (v ? data.format(new Date(v)) : "—");

  if (totalDeClientes === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("Nenhuma empresa paga ainda. Atribua um plano no painel da empresa, em Tenants.")}
      </p>
    );
  }

  return (
    <div className="relative overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="py-2 pr-4 font-medium">{t("Empresa")}</th>
            <th className="pr-4 font-medium">{t("Plano")}</th>
            <th className="pr-4 font-medium">{t("Situação")}</th>
            <th className="pr-4 font-medium">{t("Próximo vencimento")}</th>
            <th className="pr-4 font-medium">{t("Em atraso desde")}</th>
            <th className="pr-4 font-medium">{t("Última leitura")}</th>
            <th className="pr-4 font-medium">{t("Problema")}</th>
            <th><span className="sr-only">{t("Abrir")}</span></th>
          </tr>
        </thead>
        <tbody>
          {pagantes.map((c) => {
            const a = c.cobranca_assinaturas;
            const atrasada = a.provedor !== null && leituraAtrasada(a.relida_em, agora, 26);
            return (
              <tr key={c.id} className="border-t">
                <td className="py-2 pr-4">{c.display_name}</td>
                <td className="pr-4">
                  {nomeDoPlano.get(a.plano_id) ?? "—"}
                  {a.plano_agendado_id && ` → ${nomeDoPlano.get(a.plano_agendado_id) ?? "—"}`}
                </td>
                <td className="pr-4">{t(ROTULO_DO_ESTADO[a.estado])}</td>
                <td className="pr-4">{quando(a.estado === "trial" ? a.trial_ate : a.proximo_vencimento)}</td>
                <td className={a.estado === "em_atraso" ? "pr-4 text-error-fg" : "pr-4"}>{a.estado === "em_atraso" ? quando(a.vencida_desde) : "—"}</td>
                <td className={atrasada ? "pr-4 text-error-fg" : "pr-4"}>{a.provedor ? quando(a.relida_em) : "—"}</td>
                <td className="pr-4">{a.ultimo_erro ? t(ROTULO_DO_ERRO[a.ultimo_erro]) : "—"}</td>
                <td className="py-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {a.link_de_pagamento && <CopiarLinkDePagamento link={a.link_de_pagamento} />}
                    {a.link_de_pagamento && emailDisponivel && <EnviarLinkPorEmail orgId={c.id} />}
                    <Link href={`/admin/tenants/${c.id}`} className="underline">{t("Abrir")}</Link>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <PaginacaoDosClientes
        className="mt-3"
        pagina={pagina}
        total={totalDeClientes}
        tamanho={tamanho}
      />
    </div>
  );
}
