"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";

import { copyToClipboard } from "@/lib/clipboard";
import { Button } from "@/components/ui/button";
import { Field, FieldRow } from "@/components/ui/field";
import { OnboardingActions } from "../_components/OnboardingActions";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { sendOnboardingInvites } from "@/app/actions/onboarding/sendOnboardingInvites";
import { ROLES, type Role } from "@/lib/schemas/team";
import { ROTULO_DO_PAPEL } from "@/lib/auth/types";

export function InviteTeamForm() {
  const t = useT();
  const [emailsRaw, setEmailsRaw] = useState("");
  const [role, setRole] = useState<Role>("agent");
  const [undelivered, setUndelivered] = useState<{ email: string; accept_url: string }[]>([]);
  const [pending, startTransition] = useTransition();

  const submit = (skip: boolean) => {
    startTransition(async () => {
      if (skip) {
        const res = await sendOnboardingInvites({ invitations: [], skip: true });
        if (res && !res.ok) toast.error(`${t("Falha:")} ${res.error}`);
        return;
      }
      const emails = Array.from(
        new Set(
          emailsRaw
            .split(/[\n,;]/)
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        ),
      );
      if (emails.length === 0) {
        toast.error(t("Adicione ao menos um email ou clique em Pular."));
        return;
      }
      if (emails.length > 20) {
        toast.error(t("Máximo 20 emails por convite."));
        return;
      }
      const res = await sendOnboardingInvites({
        invitations: emails.map((email) => ({ email, role })),
      });
      if (res && !res.ok) {
        toast.error(`${t("Falha:")} ${res.error}`);
        return;
      }
      if (res && res.ok && res.undelivered?.length) {
        // Sem serviço de email configurado: mostra os links de aceite pro
        // admin mandar por conta própria — nunca fingir que o email saiu.
        setUndelivered(res.undelivered);
        toast.warning(
          `${res.failed} ${t("convite(s) não puderam ser enviados por email. Copie os links abaixo e envie você mesmo.")}`,
        );
      }
      // sucesso total redireciona no server action
    });
  };

  return (
    <div className="space-y-6">
      <div className="space-y-5 rounded-lg border bg-surface p-6">
        <FieldRow cols={1}>
          <Field label={t("E-mail de quem vai trabalhar com ele")}>
            <Textarea
              id="emails"
              value={emailsRaw}
              onChange={(e) => setEmailsRaw(e.target.value)}
              rows={6}
              placeholder={"alice@empresa.com\nbob@empresa.com"}
            />
          </Field>
        </FieldRow>

        <FieldRow cols={1}>
          <Field label={t("O que essas pessoas podem fazer")}>
            {(controle) => (
              <Select value={role} onValueChange={(v) => setRole(v as Role)}>
                <SelectTrigger {...controle} className="lg:h-10">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {t(ROTULO_DO_PAPEL[r])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </FieldRow>

        {undelivered.length > 0 && (
          <div className="space-y-3 rounded-md border border-amber-300/60 bg-amber-50 p-4 dark:border-amber-500/30 dark:bg-amber-950/20">
            <p className="text-sm font-medium">
              {t(
                "Esta instalação não envia e-mail. Os convites estão prontos — copie o link de cada pessoa e mande por onde você já fala com ela:",
              )}
            </p>
            <ul className="space-y-2">
              {undelivered.map((u) => (
                <li key={u.email} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-xs">
                    <span className="font-medium">{u.email}</span>{" "}
                    <code className="break-all text-muted-foreground">{u.accept_url}</code>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void copyToClipboard(u.accept_url).then((ok) => {
                        if (ok) toast.success(t("Link copiado."));
                        else
                          toast.error(
                            t("Não consegui copiar — selecione e copie o link manualmente."),
                          );
                      });
                    }}
                  >
                    {t("Copiar link")}
                  </Button>
                </li>
              ))}
            </ul>
            <div className="flex sm:justify-end">
              <Button
                type="button"
                onClick={() => (window.location.href = "/onboarding")}
                className="w-full sm:w-auto"
              >
                {t("Continuar")}
              </Button>
            </div>
          </div>
        )}
      </div>

      <OnboardingActions
        secondary={
          <Button type="button" variant="ghost" disabled={pending} onClick={() => submit(true)}>
            {t("Pular por enquanto")}
          </Button>
        }
      >
        <Button type="button" disabled={pending} onClick={() => submit(false)}>
          {pending ? t("Enviando...") : t("Enviar convites")}
        </Button>
      </OnboardingActions>
    </div>
  );
}
