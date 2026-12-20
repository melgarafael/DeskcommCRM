"use client";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ChipDeEtiqueta } from "@/components/tags/ChipDeEtiqueta";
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
import { useBulkContacts } from "@/hooks/contacts/useBulkContacts";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useT } from "@/hooks/i18n/useT";
import { etiquetaParaGravar, sugestoesDeEtiqueta } from "@/lib/contacts/etiquetas";
import { Check, Tag } from "@/lib/ui/icons";

interface Props {
  /** Os contatos das conversas marcadas, sem repetição. */
  contatos: string[];
  orgId: string | null;
  pendente: boolean;
  /** Depois do lote: limpa a seleção. */
  onFeito: () => void;
}

/**
 * ETIQUETAR NA BARRA DE LOTE DA INBOX (#2484).
 *
 * A etiqueta é do CONTATO (é a que a linha da conversa mostra), então o lote
 * vai pela ação `tag` de `POST /api/v1/contacts/bulk`, a mesma da tela de
 * Contatos (F3): mesma permissão, auditoria por contato, teto e relatório por
 * item. Nenhuma rota nova e nenhuma ação nova em `conversations/bulk`.
 *
 * As sugestões vêm do vocabulário da organização (`useContactTagVocabulary`),
 * como no painel lateral, e a grafia gravada passa por `etiquetaParaGravar`:
 * "Cliente Quente" digitado vira a etiqueta que já existe, não uma irmã.
 */
export function EtiquetarConversasEmLote({ contatos, orgId, pendente, onFeito }: Props) {
  const t = useT();
  const qc = useQueryClient();
  const lote = useBulkContacts();
  const [aberto, setAberto] = useState(false);
  const [op, setOp] = useState<"add" | "remove">("add");
  const [digitado, setDigitado] = useState("");
  const busca = digitado.trim();
  const { data: vocabulario } = useContactTagVocabulary(aberto ? orgId : null);
  const { data: encontradas } = useContactTagVocabulary(aberto && busca ? orgId : null, busca);
  const conhecidas = [...new Set([...(vocabulario ?? []), ...(busca ? (encontradas ?? []) : [])])];
  const sugestoes = sugestoesDeEtiqueta({ conhecidas, selecionadas: [], digitado, limite: 10 });

  const fechar = () => {
    setAberto(false);
    setDigitado("");
    setOp("add");
  };

  const aplicar = (escolhida: string) => {
    const tag = etiquetaParaGravar({ conhecidas, selecionadas: [], digitado: escolhida });
    if (!tag || contatos.length === 0) return;
    lote.mutate(
      { action: "tag", ids: contatos, op, tag },
      {
        onSuccess: () => {
          // A linha da conversa mostra as etiquetas do contato.
          qc.invalidateQueries({ queryKey: ["conversations"] });
          onFeito();
        },
      },
    );
    fechar();
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={pendente || lote.isPending || contatos.length === 0}
        onClick={() => setAberto(true)}
        data-testid="lote-etiquetar"
      >
        <Tag size={14} className="mr-1.5" aria-hidden />
        {t("Etiquetar")}
      </Button>
      <Dialog open={aberto} onOpenChange={(v) => !v && fechar()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Etiquetar conversas")}</DialogTitle>
            <DialogDescription>
              {`${t("A etiqueta vale para os contatos das conversas selecionadas")}: ${contatos.length}.`}
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-1.5" role="group" aria-label={t("Pôr ou tirar")}>
            {(["add", "remove"] as const).map((o) => (
              <Button
                key={o}
                size="sm"
                variant={op === o ? "default" : "outline"}
                aria-pressed={op === o}
                onClick={() => setOp(o)}
                data-testid={`lote-etiqueta-${o}`}
              >
                {o === "add" ? t("Adicionar etiqueta") : t("Remover etiqueta")}
              </Button>
            ))}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lote-etiqueta-conversas">{t("Etiqueta")}</Label>
            <Input
              id="lote-etiqueta-conversas"
              value={digitado}
              maxLength={40}
              autoComplete="off"
              onChange={(e) => setDigitado(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && busca) {
                  e.preventDefault();
                  aplicar(digitado);
                }
              }}
              data-testid="lote-etiqueta-input"
            />
            {sugestoes.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5 pt-1">
                {sugestoes.map((s) => (
                  <li key={s}>
                    <button
                      type="button"
                      onClick={() => aplicar(s)}
                      className="rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="lote-etiqueta-sugestao"
                    >
                      <ChipDeEtiqueta tag={s} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={fechar}>
              {t("Cancelar")}
            </Button>
            <Button onClick={() => aplicar(digitado)} disabled={!busca} data-testid="lote-etiqueta-confirmar">
              <Check size={14} className="mr-1.5" aria-hidden />
              {op === "add" ? t("Adicionar") : t("Remover")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
