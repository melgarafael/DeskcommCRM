"use client";

import { useEffect, useState } from "react";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import {
  calcularNovoValorNegocio,
  formatarPrecoProduto,
  montarMensagemDoProduto,
} from "@/lib/catalogo/mensagem-do-produto";
import type { Produto } from "@/lib/schemas/produtos";
import { MagnifyingGlass, Storefront } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface ProductSendPayload {
  mensagem: string;
  atualizarNegocio?: {
    leadId: string;
    valueCents: number;
  };
}

interface NegocioAberto {
  id: string;
  title: string;
  status: string;
  value_cents: number | null;
  currency: string | null;
  /** Com venda registrada o valor é a soma das vendas e o PATCH de `value_cents` é ignorado. */
  valor_pelas_vendas?: boolean;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contactId?: string | null;
  sending?: boolean;
  onInsertText: (texto: string) => void;
  onSendProduct: (payload: ProductSendPayload) => void;
}

export function ProductPickerDialog({
  open,
  onOpenChange,
  contactId,
  sending,
  onInsertText,
  onSendProduct,
}: Props) {
  const t = useT();
  const locale = useTagDeIdioma();
  const [busca, setBusca] = useState("");
  const [debounced, setDebounced] = useState("");
  const [produtos, setProdutos] = useState<Produto[]>([]);
  const [chaveCarregada, setChaveCarregada] = useState<string | null>(null);
  const [selecionado, setSelecionado] = useState<Produto | null>(null);
  const [quantidade, setQuantidade] = useState(1);
  const [negocioAberto, setNegocioAberto] = useState<NegocioAberto | null>(null);
  const [atualizarNegocio, setAtualizarNegocio] = useState(false);
  const [modoValor, setModoValor] = useState<"somar" | "substituir">("somar");

  // Zera pelo `open`, e não no `onOpenChange`: o pai fecha sem passar por ele
  // (o onSuccess do envio no Composer), e o diálogo reabria com o produto e a
  // caixa "Atualizar valor do negócio" marcados — um clique somava de novo.
  // Ajuste no render, não em `useEffect` (`react-hooks/set-state-in-effect`).
  const [abertoAntes, setAbertoAntes] = useState(open);
  if (open !== abertoAntes) {
    setAbertoAntes(open);
    if (!open) {
      setBusca("");
      setDebounced("");
      setChaveCarregada(null);
      setSelecionado(null);
      setQuantidade(1);
      setNegocioAberto(null);
      setAtualizarNegocio(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => setDebounced(busca.trim()), 250);
    return () => clearTimeout(timer);
  }, [busca, open]);

  useEffect(() => {
    if (!open) return;
    let ativo = true;
    const qs = new URLSearchParams({ pagina: "1" });
    if (debounced) qs.set("busca", debounced);
    apiClient
      .get<{ data: Produto[] }>(`/api/v1/products?${qs.toString()}`)
      .then((res) => {
        if (!ativo) return;
        setProdutos((res.data ?? []).filter((p) => p.ativo));
      })
      .catch(() => {
        if (!ativo) return;
        setProdutos([]);
      })
      .finally(() => {
        if (ativo) setChaveCarregada(debounced);
      });
    return () => {
      ativo = false;
    };
  }, [open, debounced]);

  useEffect(() => {
    if (!open || !contactId) return;
    let ativo = true;
    apiClient
      .get<{ data: { leads?: NegocioAberto[] } }>(`/api/v1/contacts/${contactId}/crm-summary`)
      .then((res) => {
        if (!ativo) return;
        const aberto =
          (res.data?.leads ?? []).find(
            (l) => l.status === "open" && !l.valor_pelas_vendas,
          ) ?? null;
        setNegocioAberto(aberto);
        setModoValor(aberto && (aberto.value_cents ?? 0) > 0 ? "somar" : "substituir");
      })
      .catch(() => {
        if (!ativo) return;
        setNegocioAberto(null);
      });
    return () => {
      ativo = false;
    };
  }, [open, contactId]);

  const carregando = open && chaveCarregada !== debounced;
  const negocioVisivel = open && contactId ? negocioAberto : null;

  const mensagem = selecionado
    ? montarMensagemDoProduto(selecionado, quantidade, locale, t)
    : "";

  // O preço do produto está na moeda da organização; somar ao negócio só quando as moedas batem.
  const mesmaMoeda =
    !!selecionado &&
    !!negocioVisivel &&
    (negocioVisivel.currency ?? "BRL").toUpperCase() === selecionado.moeda.toUpperCase();

  const novoValorCents =
    selecionado && negocioVisivel && mesmaMoeda
      ? calcularNovoValorNegocio(
          negocioVisivel.value_cents,
          selecionado.preco_cents,
          quantidade,
          modoValor,
        )
      : null;

  function enviar() {
    if (!selecionado || !mensagem) return;
    onSendProduct({
      mensagem,
      ...(negocioVisivel && atualizarNegocio && novoValorCents !== null
        ? { atualizarNegocio: { leadId: negocioVisivel.id, valueCents: novoValorCents } }
        : {}),
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-2rem)] max-w-lg overflow-hidden">
        <DialogHeader className="min-w-0">
          <DialogTitle className="flex items-center gap-2">
            <Storefront size={20} weight="duotone" className="shrink-0 text-primary" aria-hidden />
            {t("Produto do catálogo")}
          </DialogTitle>
          <DialogDescription>
            {t("Consulte o preço e envie o produto direto no chat ou atualize o valor do negócio.")}
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-3">
          <div className="relative">
            <MagnifyingGlass
              size={16}
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 -translate-y-1/2"
              aria-hidden
            />
            <Input
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder={t("Buscar por nome, código, marca ou categoria...")}
              aria-label={t("Buscar produto")}
              className="pl-9"
              autoFocus
            />
          </div>

          <div className="max-h-56 min-w-0 divide-y overflow-x-hidden overflow-y-auto rounded-md border">
            {carregando ? (
              <p className="text-muted-foreground p-4 text-center text-sm">
                {t("Carregando produtos...")}
              </p>
            ) : produtos.length === 0 ? (
              <p className="text-muted-foreground p-4 text-center text-sm">
                {t("Nenhum produto ativo encontrado.")}
              </p>
            ) : (
              produtos.map((produto) => {
                const ativo = selecionado?.id === produto.id;
                return (
                  <button
                    key={produto.id}
                    type="button"
                    aria-pressed={ativo}
                    onClick={() => {
                      setSelecionado(produto);
                      setQuantidade(1);
                    }}
                    className={cn(
                      "flex w-full min-w-0 items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-muted/60",
                      ativo && "bg-primary/10",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-sm font-medium break-words">{produto.nome}</p>
                      <p className="text-muted-foreground truncate text-xs">
                        {produto.codigo}
                        {produto.marca ? ` · ${produto.marca}` : ""}
                        {produto.controla_estoque
                          ? ` · ${produto.quantidade} ${t("em estoque")}`
                          : ""}
                      </p>
                    </div>
                    <span className="shrink-0 text-sm font-semibold tabular-nums">
                      {formatarPrecoProduto(produto.preco_cents, produto.moeda, locale)}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {selecionado && (
            <div className="space-y-2.5 rounded-md border bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="qtd-produto-chat" className="text-xs font-medium">
                  {t("Quantidade")}
                </Label>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 w-7 p-0"
                    onClick={() => setQuantidade((q) => Math.max(1, q - 1))}
                    aria-label={t("Diminuir quantidade")}
                  >
                    -
                  </Button>
                  <Input
                    id="qtd-produto-chat"
                    type="number"
                    min={1}
                    max={9999}
                    value={quantidade}
                    onChange={(e) => setQuantidade(Math.max(1, Number(e.target.value) || 1))}
                    className="h-7 w-16 text-center text-sm tabular-nums"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 w-7 p-0"
                    onClick={() => setQuantidade((q) => q + 1)}
                    aria-label={t("Aumentar quantidade")}
                  >
                    +
                  </Button>
                </div>
              </div>

              <pre className="bg-background max-h-28 overflow-y-auto rounded-md border p-2 font-sans text-xs whitespace-pre-wrap wrap-anywhere">
                {mensagem}
              </pre>

              {negocioVisivel && novoValorCents !== null && (
                <div className="space-y-1.5 border-t pt-2">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
                    <input
                      type="checkbox"
                      checked={atualizarNegocio}
                      onChange={(e) => setAtualizarNegocio(e.target.checked)}
                      className="h-3.5 w-3.5 rounded-sm"
                    />
                    <span>
                      {t("Atualizar valor do negócio")} ({negocioVisivel.title})
                    </span>
                  </label>
                  {atualizarNegocio && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pl-5 text-xs">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          aria-pressed={modoValor === "somar"}
                          onClick={() => setModoValor("somar")}
                          className={cn(
                            "rounded-md border px-2 py-0.5",
                            modoValor === "somar"
                              ? "border-primary bg-primary/10 font-medium text-primary"
                              : "text-muted-foreground",
                          )}
                        >
                          {t("Somar ao atual")}
                        </button>
                        <button
                          type="button"
                          aria-pressed={modoValor === "substituir"}
                          onClick={() => setModoValor("substituir")}
                          className={cn(
                            "rounded-md border px-2 py-0.5",
                            modoValor === "substituir"
                              ? "border-primary bg-primary/10 font-medium text-primary"
                              : "text-muted-foreground",
                          )}
                        >
                          {t("Substituir")}
                        </button>
                      </div>
                      <span className="font-semibold tabular-nums">
                        {t("Novo valor")}:{" "}
                        {formatarPrecoProduto(
                          novoValorCents,
                          selecionado.moeda,
                          locale,
                        )}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!selecionado || sending}
            onClick={() => {
              if (!mensagem) return;
              onInsertText(mensagem);
              onOpenChange(false);
            }}
          >
            {t("Inserir no campo")}
          </Button>
          <Button type="button" disabled={!selecionado || sending} onClick={enviar}>
            {sending ? t("Enviando...") : t("Enviar no chat")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
