import { redirect } from "next/navigation";

import { CabecalhoDaSubTela } from "@/components/settings/CabecalhoDaSubTela";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { emailDeSuporte } from "@/lib/branding/saida";
import { Card } from "@/components/ui/card";
import { AcoesDaAssinatura } from "@/components/cobranca/AcoesDaAssinatura";
import { CartaoDeIndicacao } from "@/components/cobranca/CartaoDeIndicacao";
import { PainelDaAssinatura } from "@/components/cobranca/PainelDaAssinatura";
import { linkDeIndicacao, relatorioDoIndicador } from "@/lib/cobranca/indicacao";
import { lerPercentualDeIndicacao } from "@/lib/cobranca/percentual-de-comissao";
import { lerPainelDaAssinatura } from "@/lib/cobranca/painel";
import { env } from "@/lib/env";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * A tela de dinheiro entregava o nosso contato ao cliente do revendedor, e ela
 * tem porta de 1ª classe no menu. Mesmo tratamento da tela de conta suspensa:
 * o endereço é o de quem opera a instalação (`SUPPORT_EMAIL`) e, sem ele
 * configurado, nenhum endereço aparece.
 *
 * Com a cobrança do revendedor ligada (spec §9), o cartão de "em breve" dá
 * lugar ao painel da assinatura, só leitura na PR 2. Desligada, nada muda.
 */
export default async function BillingPage({ searchParams }: { searchParams: Promise<{ voltou?: string }> }) {
  // spec 13 §4: billing é admin-only (viewer/agent/manager = none).
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg || ROLE_RANK[activeOrg.role] < ROLE_RANK.admin) {
    redirect("/403");
  }
  const idioma = user.idioma;
  const admin = createAdminClient();
  const painel = (await moduloLigado(admin, "cobranca"))
    ? await lerPainelDaAssinatura(admin, activeOrg.orgId)
    : null;
  const linkIndicacao = painel ? linkDeIndicacao(env.NEXT_PUBLIC_APP_URL ?? "", activeOrg.orgId) : null;
  // O painel é do REVENDEDOR (admin da organização que indica): a comissão que
  // ele vê é a da instalação, o mesmo percentual que /admin/cobranca configura.
  const percentualDeIndicacao = linkIndicacao ? await lerPercentualDeIndicacao() : null;
  const relatorioIndicacao =
    linkIndicacao && percentualDeIndicacao
      ? await relatorioDoIndicador(admin, activeOrg.orgId, { bps: percentualDeIndicacao.bps })
      : null;
  const suporte = painel ? null : await emailDeSuporte();
  return (
    <div className="flex h-full flex-col gap-6 p-6">
      {/* Mesmo nome do item de menu (catalogo.ts), ligada ou não. */}
      <CabecalhoDaSubTela titulo={traduzir("Plano e cobrança", idioma)} idioma={idioma}>
        <p className="text-sm text-muted-foreground">
          {traduzir("Planos, faturas e cobrança.", idioma)}
        </p>
      </CabecalhoDaSubTela>
      {painel ? (
        <>
          <PainelDaAssinatura dados={painel} idioma={idioma} />
          {painel.assinatura && (
            <AcoesDaAssinatura
              estado={painel.assinatura.estado}
              temProvedor={painel.assinatura.provedor !== null}
              assinaturasVivas={painel.assinatura.assinaturas_vivas}
              linkDePagamento={painel.assinatura.link_de_pagamento}
              cancelaNoFim={painel.assinatura.cancela_no_fim}
              planosParaTroca={painel.planosParaTroca}
              planoAtual={painel.plano ? { id: painel.plano.id, nome: painel.plano.nome, preco_cents: painel.plano.preco_cents, moeda: painel.plano.moeda, intervalo: painel.plano.intervalo, max_assentos: painel.plano.max_assentos, max_canais: painel.plano.max_canais, teto_ia_usd_cents: painel.plano.teto_ia_usd_cents } : null}
              periodoPagoDesde={painel.assinatura.periodo_pago_desde}
              proximoVencimento={painel.assinatura.proximo_vencimento}
              trocaPagamentoUrl={painel.assinatura.troca_pagamento_url}
              trocaStatus={painel.assinatura.troca_status}
              instanteCalculo={new Date().toISOString()}
              provedor={painel.checkout.provedor}
              documentoDoCadastro={painel.checkout.documentoDoCadastro}
              voltouDoCheckout={(await searchParams).voltou === "1"}
              noHub={false}
              fuso={painel.fuso}
            />
          )}
          {linkIndicacao && (
            <CartaoDeIndicacao link={linkIndicacao} relatorio={relatorioIndicacao} idioma={idioma} />
          )}
        </>
      ) : (
        <Card className="max-w-xl p-6">
          <h2 className="text-sm font-semibold">{traduzir("Cobrança não ativada", idioma)}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {traduzir("A cobrança pelo sistema não está ativada nesta instalação.", idioma)}{" "}
            {suporte ? (
              <>
                {traduzir("Para questões de pagamento, contate", idioma)}{" "}
                <a className="underline" href={`mailto:${suporte}`}>
                  {suporte}
                </a>
                .
              </>
            ) : (
              <>{traduzir("Para questões de pagamento, fale com quem administra este sistema.", idioma)}</>
            )}
          </p>
        </Card>
      )}
    </div>
  );
}
