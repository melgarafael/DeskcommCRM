"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";

import { copyToClipboard } from "@/lib/clipboard";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { OnboardingActions } from "../_components/OnboardingActions";
import { CheckboxField } from "@/components/ui/checkbox";
import { definirExigenciaDeMfa } from "@/app/actions/auth/politicaDeMfa";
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

const CARENCIA_DO_SEGUNDO_FATOR_DIAS = 7;

export function InviteTeamForm({ exigeSegundoFator = false }: { exigeSegundoFator?: boolean }) {
  const t = useT();
  const [emailsRaw, setEmailsRaw] = useState("");
  const [role, setRole] = useState<Role>("agent");
  const [undelivered, setUndelivered] = useState<{ email: string; accept_url: string }[]>([]);
  const [exigir, setExigir] = useState(exigeSegundoFator);
  const [exigirSalvo, setExigirSalvo] = useState(exigeSegundoFator);
  const [pending, startTransition] = useTransition();

  async function salvarSegundoFator(): Promise<boolean> {
    if (exigir === exigirSalvo) return true;
    const r = await definirExigenciaDeMfa(
      exigir
        ? { minRole: "admin", graceDays: CARENCIA_DO_SEGUNDO_FATOR_DIAS }
        : { minRole: "none", graceDays: 0 },
    );
    if (!r.ok) {
      toast.error(t(r.erro));
      return false;
    }
    setExigirSalvo(exigir);
    return true;
  }

  const submit = (skip: boolean) => {
    startTransition(async () => {
      if (skip) {
        if (!(await salvarSegundoFator())) return;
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
      if (!(await salvarSegundoFator())) return;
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
      <Field label={t("E-mail de quem vai trabalhar com ele")}>
        <Textarea
          id="emails"
          value={emailsRaw}
          onChange={(e) => setEmailsRaw(e.target.value)}
          rows={6}
          placeholder={"alice@empresa.com\nbob@empresa.com"}
        />
      </Field>

      <Field id="role" label={t("O que essas pessoas podem fazer")}>
        {(controle) => (
          <Select value={role} onValueChange={(v) => setRole(v as Role)}>
            <SelectTrigger {...controle}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {/*
                Os valores do banco (viewer, agent, manager, admin) apareciam
                crus no seletor. O produto já traduz esses papéis em
                `ROTULO_DO_PAPEL` — a tela do wizard era a única que não usava.
              */}
              {ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {t(ROTULO_DO_PAPEL[r])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </Field>

      <CheckboxField
        id="exigir-segundo-fator"
        checked={exigir}
        disabled={pending}
        onChange={(e) => setExigir(e.target.checked)}
        label={t("Exigir a verificação em duas etapas dos administradores?")}
        description={t(
          "Além da senha, cada administrador, inclusive você, usa um código do celular para entrar. São 7 dias para cadastrar. Dá para mudar depois em Configurações › Segurança.",
        )}
      />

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
                      else toast.error(t("Não consegui copiar — selecione e copie o link manualmente."));
                    });
                  }}
                >
                  {t("Copiar link")}
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex sm:justify-end">
            <Button type="button" onClick={() => (window.location.href = "/onboarding")} className="w-full sm:w-auto">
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
