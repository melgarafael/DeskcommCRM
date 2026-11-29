"use client";
/**
 * O STATUS DE QUEM ATENDE — online, ausente com motivo ou offline (modelo do
 * Umbler Talk), no menu do usuário.
 *
 * Mora no menu do avatar, e não como botão próprio no topo, por causa da conta
 * de largura de 320px do #5096: um controle a mais no grupo da direita voltaria
 * a espremer a busca para 0px. O ponto colorido sobre o avatar diz o status sem
 * ocupar espaço.
 *
 * O status é LIDO do servidor (`status`, derivado por `statusDoAtendente`), e a
 * tela só escreve o gesto (`patchDoStatus`). Ausente desliga o plantão no banco
 * — quem está ausente não recebe conversa.
 */
import { useState } from "react";

import { DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useActiveOrg, useUser } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useAttendants, useDefinirMeuStatus } from "@/hooks/team/useAttendants";
import {
  MOTIVO_DA_AUSENCIA_MAX,
  MOTIVOS_SUGERIDOS,
  type StatusDoAtendente,
} from "@/lib/atendimento/status-do-atendente";
import { ROLE_RANK } from "@/lib/auth/types";
import { cn } from "@/lib/utils";

export const ROTULO_DO_STATUS: Record<StatusDoAtendente, string> = {
  online: "Online",
  away: "Ausente",
  offline: "Offline",
};

const COR_DO_STATUS: Record<StatusDoAtendente, string> = {
  online: "bg-success",
  away: "bg-warning",
  offline: "bg-muted-foreground/50",
};

export function PontoDeStatus({
  status,
  className,
}: {
  status: StatusDoAtendente;
  className?: string;
}) {
  const t = useT();
  return (
    <span
      aria-hidden
      title={t(ROTULO_DO_STATUS[status])}
      data-status={status}
      className={cn("inline-block size-2 shrink-0 rounded-full", COR_DO_STATUS[status], className)}
    />
  );
}

/**
 * O status da própria pessoa. `podeAtender` falso (viewer) = sem status: o
 * roster e a rota de escrita são agent+, e perguntar seria colher 403.
 */
export function useMeuStatus() {
  const user = useUser();
  const org = useActiveOrg();
  const podeAtender = !!org && ROLE_RANK[org.role] >= ROLE_RANK.agent && !user.support;
  const { data } = useAttendants(podeAtender);
  const minha = data?.data.find((a) => a.user_id === user.id);
  return {
    podeAtender,
    userId: user.id,
    status: (minha?.status ?? "offline") as StatusDoAtendente,
    motivo: minha?.pause_reason ?? null,
    carregado: !!minha,
  };
}

/** Os três itens do menu. Ausente abre o diálogo do motivo (`onAusente`). */
export function ItensDeStatus({ onAusente }: { onAusente: () => void }) {
  const t = useT();
  const meu = useMeuStatus();
  const definir = useDefinirMeuStatus();
  if (!meu.podeAtender) return null;

  const escolher = (status: StatusDoAtendente) => {
    if (status === "away") {
      onAusente();
      return;
    }
    if (status === meu.status && !meu.motivo) return;
    definir.mutate({ userId: meu.userId, status });
  };

  return (
    <>
      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
        {t("Meu status")}
        {meu.status === "away" && meu.motivo ? ` · ${meu.motivo}` : ""}
      </DropdownMenuLabel>
      {(["online", "away", "offline"] as const).map((s) => (
        <DropdownMenuItem
          key={s}
          disabled={definir.isPending}
          onSelect={() => escolher(s)}
          data-testid={`status-${s}`}
          aria-current={meu.status === s ? "true" : undefined}
        >
          <PontoDeStatus status={s} className="mr-2" />
          <span className={cn(meu.status === s && "font-medium")}>
            {t(ROTULO_DO_STATUS[s])}
            {s === "away" ? "…" : ""}
          </span>
        </DropdownMenuItem>
      ))}
    </>
  );
}

/** O diálogo do motivo: sugestões de um clique e texto livre. */
export function DialogoDeAusencia({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const t = useT();
  const meu = useMeuStatus();
  const definir = useDefinirMeuStatus();
  const [motivo, setMotivo] = useState("");
  const valido = motivo.trim().length > 0 && motivo.trim().length <= MOTIVO_DA_AUSENCIA_MAX;

  function fechar(v: boolean) {
    if (!v) setMotivo("");
    onOpenChange(v);
  }

  function confirmar(texto: string) {
    const limpo = texto.trim();
    if (!limpo) return;
    definir.mutate(
      { userId: meu.userId, status: "away", motivo: limpo },
      { onSuccess: () => fechar(false) },
    );
  }

  // Um literal por motivo: o dicionário só conhece texto escrito na chamada de t().
  const rotuloDoMotivo: Record<(typeof MOTIVOS_SUGERIDOS)[number], string> = {
    Almoço: t("Almoço"),
    Intervalo: t("Intervalo"),
    Reunião: t("Reunião"),
    Treinamento: t("Treinamento"),
  };
  return (
    <Dialog open={open} onOpenChange={fechar}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("Ficar ausente")}</DialogTitle>
          <DialogDescription>
            {t("Enquanto estiver ausente, você não recebe conversas novas. Para voltar, escolha Online.")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {MOTIVOS_SUGERIDOS.map((m) => (
            <Button
              key={m}
              type="button"
              variant="outline"
              size="sm"
              disabled={definir.isPending}
              onClick={() => confirmar(rotuloDoMotivo[m])}
              data-testid={`motivo-${m}`}
            >
              {rotuloDoMotivo[m]}
            </Button>
          ))}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="motivo-da-ausencia">{t("Outro motivo")}</Label>
          <Input
            id="motivo-da-ausencia"
            value={motivo}
            maxLength={MOTIVO_DA_AUSENCIA_MAX}
            onChange={(e) => setMotivo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && valido) confirmar(motivo);
            }}
            placeholder={t("Ex.: Consulta médica")}
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => fechar(false)}>
            {t("Cancelar")}
          </Button>
          <Button
            disabled={!valido || definir.isPending}
            onClick={() => confirmar(motivo)}
            data-testid="confirmar-ausencia"
          >
            {t("Ficar ausente")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
