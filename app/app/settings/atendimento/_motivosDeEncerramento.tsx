"use client";

/**
 * MOTIVOS DE ENCERRAMENTO (migration 9591) — o catálogo da organização.
 *
 * Com pelo menos um motivo ATIVO, quem encerra uma conversa pela tela escolhe
 * um. Sem nenhum, encerrar é como sempre foi: o cartão diz isso, para a pessoa
 * saber que cadastrar o primeiro motivo muda o diálogo de toda a equipe.
 *
 * Motivo já usado não se apaga — desativa. A rota responde 409 e a mensagem
 * dela aparece aqui.
 */
import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import {
  useApagarMotivo,
  useAtualizarMotivo,
  useCriarMotivo,
  useMotivosDeEncerramento,
} from "@/hooks/inbox/useMotivosDeEncerramento";
import { NOME_DO_MOTIVO_MAX } from "@/lib/atendimento/motivos-de-encerramento";

export function MotivosDeEncerramento() {
  const t = useT();
  const { data, isLoading, isError } = useMotivosDeEncerramento();
  const criar = useCriarMotivo();
  const atualizar = useAtualizarMotivo();
  const apagar = useApagarMotivo();
  const [novo, setNovo] = useState("");

  const motivos = data?.data ?? [];
  const ativos = motivos.filter((m) => m.is_active).length;
  const nomeValido = novo.trim().length > 0 && novo.trim().length <= NOME_DO_MOTIVO_MAX;

  function adicionar() {
    if (!nomeValido) return;
    const proximaOrdem = motivos.reduce((max, m) => Math.max(max, m.sort_order), -1) + 1;
    criar.mutate({ name: novo.trim(), sort_order: proximaOrdem }, { onSuccess: () => setNovo("") });
  }

  return (
    <Card className="space-y-4 p-5" data-testid="motivos-de-encerramento">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{t("Motivos de encerramento")}</h2>
        <p className="text-sm text-muted-foreground">
          {ativos > 0
            ? t("Ao encerrar uma conversa, a equipe escolhe um destes motivos.")
            : t("Nenhum motivo ativo: encerrar continua sem perguntar o motivo. Cadastre o primeiro para passar a pedir.")}
        </p>
      </div>

      {isLoading && <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>}
      {isError && (
        <p className="text-sm text-destructive" role="alert">
          {t("Não foi possível carregar os motivos.")}
        </p>
      )}

      {motivos.length > 0 && (
        <ul className="divide-y rounded-md border">
          {motivos.map((m) => (
            <li key={m.id} className="flex items-center gap-3 px-3 py-2" data-testid={`motivo-${m.id}`}>
              <span className="min-w-0 flex-1 truncate text-sm">{m.name}</span>
              {!m.is_active && <Badge variant="neutral">{t("Desativado")}</Badge>}
              <Switch
                checked={m.is_active}
                aria-label={`${t("Ativo")}: ${m.name}`}
                disabled={atualizar.isPending}
                onCheckedChange={(v) => atualizar.mutate({ id: m.id, patch: { is_active: v } })}
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={apagar.isPending}
                onClick={() => apagar.mutate(m.id)}
              >
                {t("Apagar")}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-end gap-2">
        <div className="flex-1 space-y-1.5">
          <Label htmlFor="novo-motivo">{t("Novo motivo")}</Label>
          <Input
            id="novo-motivo"
            value={novo}
            maxLength={NOME_DO_MOTIVO_MAX}
            placeholder={t("Ex.: Venda concluída")}
            onChange={(e) => setNovo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") adicionar();
            }}
          />
        </div>
        <Button disabled={!nomeValido || criar.isPending} onClick={adicionar} data-testid="adicionar-motivo">
          {t("Adicionar")}
        </Button>
      </div>
    </Card>
  );
}
