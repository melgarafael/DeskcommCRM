"use client";

import Link from "next/link";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuth } from "@/hooks/auth/AuthProvider";
import type { InicioDosTrabalhadores } from "@/lib/trabalhadores/respostas";

import { Secao, useFormato } from "./pecas";

/** Do zero à primeira tarefa. O primeiro passo que falta é o único com botão principal. */
export function PrimeiroUso({ passos }: { passos: InicioDosTrabalhadores["primeiro_uso"] }) {
  const { t } = useFormato();
  const administra = useAuth().activeOrg?.role === "admin";
  const [exemplo, setExemplo] = useState(false);
  const lista = [
    {
      feito: passos.executor,
      titulo: t("Ligar o programa no servidor"),
      texto: t("Quem cuida do servidor roda um comando. A tela de configuração mostra qual."),
      href: "/app/settings/trabalhadores",
      acao: t("Ver o comando"),
      soAdmin: true,
    },
    {
      feito: passos.conta,
      titulo: t("Conectar uma conta"),
      texto: t("É ela que paga o uso da IA. Pode ser a sua conta ou uma chave de API."),
      href: "/app/settings/trabalhadores",
      acao: t("Conectar"),
      soAdmin: true,
    },
    {
      feito: passos.trabalhador,
      titulo: t("Escolher o primeiro trabalhador"),
      texto: t("Comece pelo Analista: ele só lê e mostra o que encontrou."),
      href: "/app/trabalhadores/equipe",
      acao: t("Montar a equipe"),
    },
    {
      feito: passos.tarefa,
      titulo: t("Pedir a primeira análise"),
      texto: t("Por exemplo: o que a IA não está sabendo responder?"),
      href: "/app/trabalhadores/nova",
      acao: t("Nova tarefa"),
    },
  ];
  const proximo = lista.findIndex((p) => !p.feito);
  return (
    <>
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">{t("Uma equipe de IA para melhorar o seu atendimento")}</h2>
        <p className="max-w-3xl text-sm text-text-muted">
          {t(
            "Ela lê as conversas, encontra o que está atrapalhando e prepara as melhorias. Você vê o antes e o depois, e só muda o que você aprovar ou o que couber no limite que você autorizou antes.",
          )}
        </p>
      </section>
      <Secao titulo={t("Para começar")}>
        <Card>
          <ol className="divide-y divide-border">
            {lista.map((p, i) => (
              <li key={p.titulo} className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm">
                <div className="min-w-0 flex-1 basis-60">
                  <p className="font-medium">{`${i + 1}. ${p.titulo}`}</p>
                  <p className="text-text-muted">{p.texto}</p>
                  {!p.feito && p.soAdmin && !administra ? <p>{t("Só um administrador muda isso. Peça a quem administra a empresa.")}</p> : null}
                </div>
                {p.feito ? (
                  <Badge variant="success">{t("Feito")}</Badge>
                ) : p.soAdmin && !administra ? null : (
                  <Button asChild size="sm" variant={i === proximo ? "primary" : "outline"}>
                    <Link href={p.href}>{p.acao}</Link>
                  </Button>
                )}
              </li>
            ))}
          </ol>
        </Card>
      </Secao>
      <Button variant="outline" aria-expanded={exemplo} onClick={() => setExemplo((v) => !v)}>
        {exemplo ? t("Fechar o exemplo") : t("Ver um exemplo de entrega")}
      </Button>
      {exemplo ? <Exemplo /> : null}
    </>
  );
}

/** Empresa e conversa inventadas. Nada aqui vem do banco nem é enviado a lugar nenhum. */
function Exemplo() {
  const { t } = useFormato();
  return (
    <section aria-label={t("Exemplo fictício")} className="space-y-4 rounded-lg border border-dashed border-border p-5">
      <Badge variant="warning">{t("Exemplo fictício")}</Badge>
      <p className="text-sm text-text-muted">
        {t("A clínica, a cliente e os números abaixo foram inventados para mostrar como a entrega aparece.")}
      </p>
      <div className="space-y-2 text-sm">
        <p className="font-medium">{t("A IA não responde sobre parcelamento")}</p>
        <p>
          {t(
            "Em 9 das 60 conversas lidas, o cliente pergunta se dá para dividir o valor. A IA diz que vai verificar e não volta ao assunto.",
          )}
        </p>
      </div>
      <blockquote className="space-y-2 rounded-md border border-border p-3 text-sm">
        <p>
          <span className="text-text-muted">{t("Cliente")}: </span>
          {t("Dá para parcelar o clareamento no cartão?")}
        </p>
        <p>
          <span className="text-text-muted">{t("IA")}: </span>
          {t("Vou verificar essa informação e já te retorno.")}
        </p>
      </blockquote>
      <div className="grid gap-3 text-sm md:grid-cols-2">
        <div className="rounded-md border border-border p-3">
          <p className="text-xs text-text-muted">{t("Antes")}</p>
          <p>{t("Formas de pagamento: cartão, Pix e dinheiro.")}</p>
        </div>
        <div className="rounded-md border border-accent bg-accent-soft p-3">
          <p className="text-xs text-text-muted">{t("Depois")}</p>
          <p>{t("Formas de pagamento: cartão, Pix e dinheiro. No cartão, em até 6 vezes sem juros.")}</p>
        </div>
      </div>
      <p className="text-sm text-text-muted">{t("Na tela de verdade, você aprova, pede ajuste ou rejeita.")}</p>
    </section>
  );
}
