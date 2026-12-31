"use client";

import { useState, useTransition } from "react";

import { salvarAceiteDoRiscoNoQr } from "@/app/actions/settings/salvarAceiteDoRiscoNoQr";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";
import type { AceiteDoRiscoNoQrNaTela } from "@/lib/instalacao/aceite-do-risco-no-qr";

/**
 * A configuração do aceite de risco do pareamento por QR Code em `/admin/sistema`.
 *
 * Diferente dos interruptores vizinhos, esta tem texto editável: os dois campos
 * são salvos juntos no clique de "Salvar", para que a exigência nunca aponte
 * para um texto que ainda não foi gravado.
 */
export function FormularioDoAceiteDoRiscoNoQr({
  inicial,
}: {
  inicial: AceiteDoRiscoNoQrNaTela;
}) {
  const t = useT();
  const [exigir, setExigir] = useState(inicial.exigir);
  const [texto, setTexto] = useState(inicial.texto);
  const [erro, setErro] = useState<string | null>(null);
  const [salvo, setSalvo] = useState(false);
  const [pendente, startTransition] = useTransition();

  function salvar() {
    if (texto.trim().length === 0) {
      setSalvo(false);
      setErro(t("O texto do aviso não pode ficar em branco."));
      return;
    }
    setErro(null);
    setSalvo(false);
    startTransition(async () => {
      const r = await salvarAceiteDoRiscoNoQr({ exigir, texto });
      if (!r.ok) {
        setErro(
          t(
            ehRecusaDeEscrita(r.error)
              ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
              : r.error === "invalid_input"
                ? "O texto do aviso não pode ficar em branco."
                : "Não foi possível salvar o aceite do risco. Tente novamente em instantes.",
          ),
        );
        return;
      }
      setExigir(r.estado.exigir);
      setTexto(r.estado.texto);
      setSalvo(true);
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Aceite do risco antes de ligar um número por QR Code")}</CardTitle>
        <CardDescription>
          {t(
            "Ligado, a tela de pareamento exige que a pessoa marque “Li e aceito” antes de mostrar o QR Code ou gerar o código. Desligado, o fluxo continua como hoje.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
          <div className="space-y-1">
            <Label htmlFor="exigir-aceite-do-risco-no-qr" className="text-base">
              {t("Exigir aceite do risco no pareamento por QR Code")}
            </Label>
            <p className="text-sm text-muted-foreground">
              {t(
                "Desligado por padrão. A API oficial da Meta não passa por este aviso.",
              )}
            </p>
          </div>
          <Switch
            id="exigir-aceite-do-risco-no-qr"
            checked={exigir}
            onCheckedChange={(valor) => {
              setExigir(valor);
              setSalvo(false);
            }}
            disabled={pendente}
            aria-label={t("Exigir aceite do risco no pareamento por QR Code")}
          />
        </div>

        <div className="space-y-2 rounded-lg border p-4">
          <Label htmlFor="texto-aceite-do-risco-no-qr" className="text-base">
            {t("Texto do aviso de risco")}
          </Label>
          <p className="text-sm text-muted-foreground">
            {t(
              "Este é o texto mostrado na tela de pareamento. A versão aceita fica guardada na auditoria (SHA-256), então mudar o texto depois não altera o que alguém já aceitou.",
            )}
          </p>
          <Textarea
            id="texto-aceite-do-risco-no-qr"
            value={texto}
            onChange={(event) => {
              setTexto(event.target.value);
              setSalvo(false);
            }}
            rows={4}
            maxLength={2000}
            disabled={pendente}
            required
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <div>
            {erro && (
              <p className="text-sm text-destructive" role="alert">
                {erro}
              </p>
            )}
            {salvo && !erro && (
              <p className="text-sm text-success-fg" role="status">
                {t("Aceite do risco salvo.")}
              </p>
            )}
          </div>
          <Button type="button" onClick={salvar} disabled={pendente}>
            {pendente ? t("Salvando…") : t("Salvar aceite do risco")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
