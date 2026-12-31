"use client";
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useMemberLogins } from "@/hooks/team/useMemberLogins";
import { useTeamMembers } from "@/hooks/team/useTeamMembers";
import { ApiError } from "@/lib/api/types";
import type { AcaoDeAcesso } from "@/lib/auth/acessos-recentes";

const ROTULO: Record<AcaoDeAcesso, { texto: string; falha: boolean }> = {
  "auth.login_success": { texto: "Entrou", falha: false },
  "auth.mfa_success": { texto: "Entrou com o código", falha: false },
  "auth.login_dispositivo_novo": { texto: "Navegador novo", falha: false },
  "auth.mfa_failed": { texto: "Código errado", falha: true },
  "auth.login_failed": { texto: "Senha errada", falha: true },
  "auth.login_bloqueio_5min": { texto: "Bloqueio de 5 minutos", falha: true },
  "auth.login_bloqueio_30min": { texto: "Bloqueio de 30 minutos", falha: true },
  "auth.login_bloqueio_ate_redefinir": { texto: "Conta trancada", falha: true },
};

export function AcessosDaEquipe({ usuarioAtual }: { usuarioAtual: string }) {
  const t = useT();
  const tag = useTagDeIdioma();
  const [pessoa, setPessoa] = useState(usuarioAtual);
  const equipe = useTeamMembers();
  const acessos = useMemberLogins(pessoa);
  const membros = (equipe.data?.data ?? []).filter((m) => !m.revoked_at);
  const recusa = acessos.error instanceof ApiError && acessos.error.code === "forbidden" ? acessos.error.message : null;
  const linhas = acessos.data?.data ?? [];

  return (
    <Card className="space-y-3 p-6">
      <h2 className="text-sm font-semibold">{t("Últimos acessos da equipe")}</h2>
      <p className="text-xs text-muted-foreground">
        {t("Entradas e senhas erradas de cada pessoa nos últimos 30 dias.")}
      </p>
      <label className="flex max-w-sm flex-col gap-1 text-sm">
        {t("Pessoa")}
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm max-md:min-h-11"
          value={pessoa}
          disabled={membros.length === 0}
          onChange={(e) => setPessoa(e.target.value)}
        >
          {membros.map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {m.full_name || m.email || t("Sem nome")}
            </option>
          ))}
        </select>
      </label>
      {acessos.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : recusa ? (
        <p className="text-xs text-muted-foreground">{t(recusa)}</p>
      ) : acessos.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {t("Não foi possível carregar os acessos agora.")}
        </p>
      ) : linhas.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("Nenhum acesso registrado neste período.")}</p>
      ) : (
        <ul className="max-h-96 divide-y overflow-y-auto rounded-md border text-xs">
          {linhas.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <Badge variant={ROTULO[a.action].falha ? "warning" : "outline"}>{t(ROTULO[a.action].texto)}</Badge>
              <time dateTime={a.created_at}>
                {new Date(a.created_at).toLocaleString(tag, { dateStyle: "short", timeStyle: "short" })}
              </time>
              <span className="text-muted-foreground" title={a.user_agent ?? undefined}>
                {a.browser ?? t("Navegador desconhecido")}
              </span>
              {a.ip ? <span className="text-muted-foreground">IP {a.ip}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
