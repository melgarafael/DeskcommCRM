"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { concluirCompra, type EstadoDaCompra } from "@/app/actions/compra/concluirCompra";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n/IdiomaProvider";

const ESPERA_MS = 2_000;
/** Um minuto: o provedor confirma em segundos. Passou disso, o webhook conclui sem a página. */
const TENTATIVAS = 30;

export function VoltaDaCompra({ checkoutId, motivo }: { checkoutId: string | null; motivo: "indisponivel" | "tentativas" }) {
  const t = useT();
  const [r, setR] = useState<EstadoDaCompra | null>(null);
  const [rodada, setRodada] = useState(0);

  useEffect(() => {
    if (checkoutId === null) return;
    let vivo = true;
    let relogio: ReturnType<typeof setTimeout> | undefined;
    const tentar = async (n: number) => {
      const lido = await concluirCompra({ checkout_id: checkoutId, fuso: Intl.DateTimeFormat().resolvedOptions().timeZone })
        .catch((): EstadoDaCompra => ({ estado: "falhou" }));
      if (!vivo) return;
      if (lido.estado === "pendente" && n < TENTATIVAS) relogio = setTimeout(() => void tentar(n + 1), ESPERA_MS);
      else setR(lido);
    };
    void tentar(1);
    return () => { vivo = false; clearTimeout(relogio); };
  }, [checkoutId, rodada]);

  if (checkoutId === null) {
    return (
      <Moldura titulo={t("Não foi possível abrir o pagamento")}>
        <p role="alert">{motivo === "tentativas"
          ? t("Muitas tentativas seguidas. Aguarde um minuto e tente de novo.")
          : t("Este link de compra não está disponível agora. Tente de novo em alguns minutos ou fale com quem te indicou o sistema.")}</p>
        <Button asChild className="w-full"><Link href="/login">{t("Entrar")}</Link></Button>
      </Moldura>
    );
  }
  if (r === null) {
    return <Moldura titulo={t("Confirmando sua assinatura…")}><p role="status">{t("Isso leva alguns segundos. Não feche esta página.")}</p></Moldura>;
  }
  if (r.estado === "pronta" && !r.conta_nova) {
    return (
      <Moldura titulo={t("Recebemos sua assinatura")}>
        <p>{t("Ela é da empresa que você já tem aqui. Entre com a sua conta:")} <strong>{r.email}</strong></p>
        <Button asChild className="w-full"><Link href="/login">{t("Entrar")}</Link></Button>
      </Moldura>
    );
  }
  if (r.estado === "pronta") {
    return (
      <Moldura titulo={t("Sua conta está pronta")}>
        {r.email_enviado === false ? (
          <p role="alert">{t("Não conseguimos enviar o e-mail agora. Use “Criar minha senha” abaixo, com o e-mail do pagamento:")} <strong>{r.email}</strong></p>
        ) : (
          <>
            <p>{t("Enviamos um e-mail para criar sua senha:")} <strong>{r.email}</strong></p>
            <p className="text-sm text-muted-foreground">{t("Abra o e-mail, crie a senha e siga o passo a passo para conectar seu WhatsApp. Não chegou? Olhe no spam ou peça outro abaixo.")}</p>
          </>
        )}
        <Button asChild variant={r.email_enviado === false ? "default" : "outline"} className="w-full">
          <Link href="/login/forgot">{r.email_enviado === false ? t("Criar minha senha") : t("Pedir outro e-mail")}</Link>
        </Button>
      </Moldura>
    );
  }
  if (r.estado === "email_ja_tem_conta") {
    return (
      <Moldura titulo={t("Recebemos sua assinatura")}>
        <p>{t("Este e-mail já tem uma conta aqui:")} <strong>{r.email}</strong></p>
        <p className="text-sm text-muted-foreground">{t("Sua assinatura está registrada. Quem administra o sistema vai ligá-la à sua empresa; não pague de novo.")}</p>
        <Button asChild className="w-full"><Link href="/login">{t("Entrar")}</Link></Button>
      </Moldura>
    );
  }
  if (r.estado === "encerrada" || r.estado === "nao_encontrada") {
    return (
      <Moldura titulo={t("O pagamento não foi concluído")}>
        <p role="alert">{t("Nada foi cobrado. Você pode começar de novo quando quiser.")}</p>
        <Button asChild className="w-full"><a href="/comprar">{t("Começar de novo")}</a></Button>
      </Moldura>
    );
  }
  return (
    <Moldura titulo={t("Ainda estamos confirmando")}>
      <p role="alert">{t("A confirmação do pagamento está demorando. Assim que ela chegar, enviamos o e-mail para criar sua senha; não pague de novo.")}</p>
      <Button className="w-full" onClick={() => { setR(null); setRodada((n) => n + 1); }}>{t("Conferir de novo")}</Button>
    </Moldura>
  );
}

function Moldura({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="space-y-4 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">{titulo}</h1>
      {children}
    </div>
  );
}
