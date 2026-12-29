"use client";

/**
 * O LINK DE PAGAMENTO DO MONOBANK NA CONVERSA (empresa ucraniana).
 *
 * Gera o link e o entrega para copiar. Quem envia ao cliente é a pessoa, pelo
 * campo de mensagem, como todo envio do produto.
 */
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { copyToClipboard } from "@/lib/clipboard";
import { parseReaisToCents } from "@/lib/money";

interface Props {
  conversationId: string;
  aberto: boolean;
  onAbertoChange: (aberto: boolean) => void;
}

export function DialogoLinkDaMono(props: Props) {
  const t = useT();
  return (
    <Dialog open={props.aberto} onOpenChange={props.onAbertoChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Link de pagamento monobank")}</DialogTitle>
          <DialogDescription>{t("O link é gerado em hryvnias. Copie e envie ao cliente na conversa.")}</DialogDescription>
        </DialogHeader>
        {/* O conteúdo desmonta ao fechar: cada abertura começa limpa. */}
        <Conteudo conversationId={props.conversationId} />
      </DialogContent>
    </Dialog>
  );
}

function Conteudo({ conversationId }: { conversationId: string }) {
  const t = useT();
  const caminho = `/api/v1/conversations/${conversationId}/pagamentos`;
  const disponibilidade = useQuery({
    queryKey: ["pagamentos-disponivel", conversationId],
    queryFn: () => apiClient.get<{ data: { disponivel: boolean } }>(caminho),
    retry: false,
  });
  const [valor, setValor] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [gerando, setGerando] = useState(false);
  const [copiado, setCopiado] = useState(false);

  async function gerar(evento: FormEvent) {
    evento.preventDefault();
    setErro(null);
    const cents = parseReaisToCents(valor, "UAH");
    if (!cents) {
      setErro(t("Informe um valor maior que zero."));
      return;
    }
    setGerando(true);
    try {
      const r = await apiClient.post<{ data: { link_de_pagamento: string } }>(caminho, { valor_cents: cents });
      setLink(r.data.link_de_pagamento);
    } catch (falha) {
      setErro(falha instanceof Error ? falha.message : t("Não foi possível gerar o link."));
    } finally {
      setGerando(false);
    }
  }

  async function copiar(texto: string) {
    const ok = await copyToClipboard(texto);
    setCopiado(ok);
    setErro(ok ? null : t("Não consegui copiar — selecione e copie o link manualmente."));
  }

  if (disponibilidade.isLoading) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;
  if (!disponibilidade.data?.data.disponivel) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("Conecte o monobank em Integrações (é preciso ser administrador) para gerar o link.")}
      </p>
    );
  }

  if (link) {
    return (
      <div className="flex flex-col gap-3">
        <Input readOnly value={link} aria-label={t("Link de pagamento")} onFocus={(e) => e.currentTarget.select()} />
        {erro ? (
          <p role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        ) : null}
        <Button type="button" onClick={() => void copiar(link)}>
          {copiado ? t("Link copiado") : t("Copiar link")}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={gerar} className="flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <Label htmlFor="mono-valor">{t("Valor em hryvnias")}</Label>
        <Input id="mono-valor" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} />
      </div>
      {erro ? (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      ) : null}
      <Button type="submit" disabled={gerando}>
        {gerando ? t("Gerando…") : t("Gerar link")}
      </Button>
    </form>
  );
}
