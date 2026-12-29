"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { useReenviarAcesso } from "@/hooks/useTenantMembers";
import { copyToClipboard } from "@/lib/clipboard";

/** Quem não consegue entrar recebe o acesso de novo: por e-mail sempre, por link só antes da primeira senha. */
export function ReenviarAcesso({ organizationId, userId, senhaPendente }: { organizationId: string; userId: string; senhaPendente: boolean }) {
  const t = useT();
  const reenviar = useReenviarAcesso(organizationId);
  const [link, setLink] = useState<string | null>(null);

  function pedir(via: "email" | "link") {
    reenviar.mutate(
      { userId, via },
      {
        onSuccess: (r) => (via === "link" ? setLink(r.data.access_link) : toast.success(t("E-mail enviado. Peça para a pessoa olhar também o spam."))),
        onError: (e: Error) => toast.error(t("Não foi possível reenviar o acesso"), { description: t(e.message) }),
      },
    );
  }

  return (
    <>
      <Button size="sm" variant="outline" disabled={reenviar.isPending} onClick={() => pedir("email")}>
        {senhaPendente ? t("Reenviar acesso por e-mail") : t("Enviar redefinição de senha")}
      </Button>
      {senhaPendente && (
        <Button size="sm" disabled={reenviar.isPending} onClick={() => pedir("link")}>
          {t("Copiar link de acesso")}
        </Button>
      )}
      <Dialog open={link !== null} onOpenChange={(aberto) => !aberto && setLink(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Link de acesso")}</DialogTitle>
            <DialogDescription>
              {t("Mande só para a própria pessoa: quem abrir este link cria a senha e entra na conta. Vale 30 dias e deixa de funcionar quando a senha é criada.")}
            </DialogDescription>
          </DialogHeader>
          <Input readOnly value={link ?? ""} aria-label={t("Link de acesso")} onFocus={(e) => e.target.select()} />
          <DialogFooter>
            <Button
              onClick={() =>
                void copyToClipboard(link ?? "").then((copiou) =>
                  copiou ? toast.success(t("Link copiado.")) : toast.error(t("Não deu para copiar. Selecione o link e copie à mão.")),
                )
              }
            >
              {t("Copiar")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
