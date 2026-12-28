"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { copyToClipboard } from "@/lib/clipboard";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";

interface ConviteReenviado {
  accept_url: string;
  expires_at: string;
  email_dispatched: boolean;
}

/**
 * Reenvia o convite do dono pela página da empresa (#7208). A página só monta o
 * cartão enquanto ninguém assumiu; a rota confere de novo.
 */
export function CardDoConviteDoDono({
  orgId,
  emailInicial,
  areasConhecidas,
  aceitaConvite,
  podeEditar,
}: {
  orgId: string;
  /** `null` = nenhum registro do convite sobrou: quem reenvia digita o e-mail. */
  emailInicial: string | null;
  areasConhecidas: boolean;
  aceitaConvite: boolean;
  podeEditar: boolean;
}) {
  const t = useT();
  const idioma = useIdioma();
  const [email, setEmail] = useState(emailInicial ?? "");
  const [enviando, setEnviando] = useState(false);
  const [reenviado, setReenviado] = useState<ConviteReenviado | null>(null);

  async function reenviar(event: FormEvent) {
    event.preventDefault();
    setEnviando(true);
    // O link anterior pode morrer com este pedido: não fica na tela para ser copiado.
    setReenviado(null);
    try {
      const { data } = await apiClient.post<{ data: ConviteReenviado }>(
        `/api/v1/admin/tenants/${orgId}/owner-invite`,
        { email: email.trim() },
      );
      setReenviado(data);
    } catch (err) {
      showApiError(err);
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Card className="space-y-4 p-6">
      <h2 className="text-lg font-semibold">{t("Convite do dono")}</h2>
      <p className="text-sm text-muted-foreground">
        {t(
          "O dono ainda não assumiu esta empresa. O link vale 24 horas; reenviar gera um novo e não muda a situação da empresa.",
        )}
      </p>
      {aceitaConvite ? (
        <form onSubmit={reenviar} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="email-do-dono">{t("E-mail do responsável")}</Label>
            <Input
              id="email-do-dono"
              type="email"
              required
              value={email}
              disabled={!podeEditar || enviando}
              onChange={(e) => setEmail(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t(
                "Se você trocar o e-mail, os outros convites de administrador em aberto desta empresa deixam de valer.",
              )}
            </p>
          </div>
          {!areasConhecidas && (
            <p className="text-sm text-muted-foreground">
              {t(
                "As áreas escolhidas na criação desta empresa não ficaram registradas: o convite sai com a interface completa.",
              )}
            </p>
          )}
          <Button type="submit" disabled={!podeEditar || enviando || email.trim() === ""}>
            {enviando ? t("Enviando…") : t("Reenviar convite")}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("Esta empresa não aceita convites agora. Reative a empresa antes de reenviar.")}
        </p>
      )}
      {reenviado && (
        <div className="space-y-3" role="status">
          <p className="text-sm">
            {reenviado.email_dispatched
              ? t("Convite enviado por e-mail.")
              : t(
                  "O envio por e-mail não foi confirmado. Copie o link e compartilhe com o responsável.",
                )}
          </p>
          <Label htmlFor="link-do-convite-do-dono">{t("Link do convite")}</Label>
          <Input id="link-do-convite-do-dono" readOnly value={reenviado.accept_url} />
          <p className="text-sm">
            {t("Válido até")} {new Date(reenviado.expires_at).toLocaleString(idioma)}.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              if (await copyToClipboard(reenviado.accept_url)) toast.success(t("Link copiado"));
              else toast.error(t("Selecione e copie o link acima."));
            }}
          >
            {t("Copiar convite")}
          </Button>
        </div>
      )}
    </Card>
  );
}
