"use client";

/**
 * Botão "Criar no Google": cria a ação de conversão (tipo importação de
 * cliques) na conta da organização e devolve o ID para o campo ao lado.
 *
 * Sem developer token na instalação o botão aparece DESLIGADO com a razão —
 * o ID continua podendo ser colado à mão, que é o caminho de sempre.
 */
import { useState, useTransition } from "react";
import { toast } from "sonner";

import {
  criarAcaoDeConversaoGoogle,
  listarAcoesDeConversaoGoogle,
} from "@/app/actions/settings/acoesDeConversaoGoogle";
import { Button } from "@/components/ui/button";
import type { CategoriaDeConversao } from "@/lib/conversoes/regras-google";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { idDaContaGoogle } from "@/lib/plataformas-de-anuncio/google/metadados-da-campanha";
import { cn } from "@/lib/utils";

function orientacaoDeContagem(idioma: Idioma, contagem: string | null) {
  const t = (texto: string) => traduzir(texto, idioma);
  if (contagem === "ONE_PER_CLICK") {
    return t(
      "Esta ação conta “Uma” por clique. Para receber conversões com gbraid ou wbraid, mude a contagem para “Todas” no Google Ads.",
    );
  }
  if (contagem === "MANY_PER_CLICK") return t("Contagem no Google Ads definida como “Todas”.");
  return t("Confira a contagem no Google Ads. Para cliques com gbraid ou wbraid, escolha “Todas”.");
}

export function CriarAcaoNoGoogle({
  idioma,
  habilitado,
  nome,
  categoria,
  incluirEmConversoes,
  googleCustomerId,
  googleLoginCustomerId,
  motivoDesabilitado,
  className,
  onCriada,
}: {
  idioma: Idioma;
  habilitado: boolean;
  nome: string;
  categoria: CategoriaDeConversao;
  incluirEmConversoes: boolean;
  /** Omitido/null usa a conta padrão da conexão de envio. */
  googleCustomerId?: string | null;
  googleLoginCustomerId?: string | null;
  motivoDesabilitado?: string;
  className?: string;
  onCriada: (id: string, nomeFinal: string) => void;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const [isPending, startTransition] = useTransition();

  function criar() {
    if (!nome.trim()) {
      toast.error(t("Dê um nome à conversão antes de criar a ação no Google."));
      return;
    }
    startTransition(async () => {
      const r = await criarAcaoDeConversaoGoogle({
        nome,
        categoria,
        incluir_em_conversoes: incluirEmConversoes,
        ...(googleCustomerId
          ? {
              google_customer_id: googleCustomerId,
              google_login_customer_id: googleLoginCustomerId || null,
            }
          : {}),
      });
      if (r.ok) {
        onCriada(r.dados.id, r.dados.nome);
        toast.success(`${t("Ação criada no Google:")} ${r.dados.nome}. ${t("Salve as regras.")}`, {
          description: orientacaoDeContagem(idioma, "ONE_PER_CLICK"),
        });
        return;
      }
      toast.error(r.detalhe ?? t("Não consegui criar a ação no Google agora."));
    });
  }

  return (
    <Button
      type="button"
      variant="outline"
      onClick={criar}
      disabled={!habilitado || isPending}
      title={
        habilitado
          ? t("Cria a ação de conversão na sua conta do Google Ads")
          : (motivoDesabilitado ??
            t(
              "Criar direto no Google exige o developer token do Google Ads nesta instalação e a conta reconectada. Enquanto isso, cole o ID da ação.",
            ))
      }
      className={cn("shrink-0", className)}
    >
      {isPending ? t("Criando...") : t("Criar no Google")}
    </Button>
  );
}

type DestinoDaConsulta = {
  idioma: Idioma;
  acaoId: string;
  conta?: string | null;
  gerente?: string | null;
  habilitado: boolean;
};

export function ConferirContagemGoogle({
  idioma,
  acaoId,
  conta,
  gerente,
  habilitado,
}: DestinoDaConsulta) {
  if (!acaoId) return null;
  const cliente = idDaContaGoogle.safeParse(conta).data;
  const mcc = gerente ? idDaContaGoogle.safeParse(gerente).data : null;
  if (!cliente || mcc === undefined) return null;
  if (!habilitado) {
    return <p className="text-xs text-muted-foreground">{orientacaoDeContagem(idioma, null)}</p>;
  }

  // A troca de destino desmonta a consulta, inclusive quando a resposta ainda está a caminho.
  return (
    <ConsultaDeContagem
      key={`${cliente}:${mcc}:${acaoId}`}
      idioma={idioma}
      cliente={cliente}
      mcc={mcc}
      acaoId={acaoId}
    />
  );
}

function ConsultaDeContagem({
  idioma,
  cliente,
  mcc,
  acaoId,
}: {
  idioma: Idioma;
  cliente: string;
  mcc: string | null;
  acaoId: string;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const [pendente, iniciar] = useTransition();
  const [contagem, definirContagem] = useState<string | null>();

  function conferir() {
    iniciar(async () => {
      try {
        const resposta = await listarAcoesDeConversaoGoogle({
          google_customer_id: cliente,
          google_login_customer_id: mcc,
        });
        const acoes = resposta.ok ? resposta.dados : [];
        definirContagem(acoes.find((acao) => acao.id === acaoId)?.contagem ?? null);
      } catch {
        definirContagem(null);
      }
    });
  }

  return (
    <div className="text-xs">
      <Button type="button" variant="link" size="sm" disabled={pendente} onClick={conferir}>
        {pendente ? t("Verificando...") : t("Verificar contagem")}
      </Button>
      <p role="status">
        {!pendente && contagem !== undefined && orientacaoDeContagem(idioma, contagem)}
      </p>
    </div>
  );
}
