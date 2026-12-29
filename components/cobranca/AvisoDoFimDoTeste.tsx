"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { useAvisoDaSessao } from "@/components/ui/AvisoFechavel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useT } from "@/hooks/i18n/useT";
import { fraseDaFaixa, type AvisoDoTeste } from "@/lib/cobranca/faixa";

const PAINEL = "/app/settings/billing";

/**
 * O aviso que abre na tela nos 3 últimos dias do teste grátis, e enquanto o
 * teste já acabou e o sistema ainda não bloqueou. Fecha com um toque e volta uma
 * vez por dia (a versão leva os dias) ou na próxima sessão. É convite, não trava:
 * quem bloqueia é a régua da cobrança. Não abre na própria tela do plano, onde
 * taparia o botão de assinar.
 */
export function AvisoDoFimDoTeste({ aviso }: { aviso: Exclude<AvisoDoTeste, null> }) {
  const t = useT();
  const caminho = usePathname();
  const versao = aviso.tipo === "acabou" ? "acabou" : `acabando:${aviso.dias}`;
  const { pronto, fechado, fechar } = useAvisoDaSessao("fim-do-teste", versao);
  const naTelaDoPlano = caminho === PAINEL || (caminho?.startsWith(`${PAINEL}/`) ?? false);
  const acabou = aviso.tipo === "acabou";

  return (
    <Dialog open={pronto && !fechado && !naTelaDoPlano} onOpenChange={(aberto) => !aberto && fechar()}>
      <DialogContent className="max-w-md" data-testid="aviso-do-fim-do-teste">
        <DialogHeader>
          <DialogTitle>
            {acabou ? t("Seu teste grátis acabou") : t(fraseDaFaixa(aviso.dias)).replace("{n}", String(aviso.dias))}
          </DialogTitle>
          <DialogDescription>
            {acabou
              ? t("Ative seu plano para continuar usando. Sem isso, o acesso é bloqueado em breve e a IA para de responder seus clientes. Seus dados ficam guardados.")
              : t("Ative seu plano para a IA seguir respondendo seus clientes sem interrupção. Suas conversas e configurações continuam como estão.")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={fechar}>
            {t("Mais tarde")}
          </Button>
          <Button asChild>
            <Link href={PAINEL} onClick={fechar}>
              {t("Ativar meu plano")}
            </Link>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
