"use client";

import { useState, useTransition } from "react";

import { salvarAceiteDoRiscoNoQr } from "@/app/actions/settings/salvarAceiteDoRiscoNoQr";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { GrupoDeAjustes, LinhaDeAjuste } from "@/components/ui/linha-de-ajuste";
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
export function FormularioDoAceiteDoRiscoNoQr({ inicial }: { inicial: AceiteDoRiscoNoQrNaTela }) {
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
    <GrupoDeAjustes
      titulo={t("Conexão por QR Code")}
      descricao={t(
        "O aviso que a pessoa lê antes de conectar um número. A API oficial da Meta não passa por ele.",
      )}
      rodape={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            {erro ? (
              <p className="text-error-fg" role="alert">
                {erro}
              </p>
            ) : salvo ? (
              <p className="text-success-fg" role="status">
                {t("Aceite do risco salvo.")}
              </p>
            ) : null}
          </div>
          <Button type="button" onClick={salvar} disabled={pendente}>
            {pendente ? t("Salvando…") : t("Salvar aceite do risco")}
          </Button>
        </div>
      }
    >
      <LinhaDeAjuste
        rotulo={t("Exigir aceite do risco no pareamento por QR Code")}
        htmlFor="exigir-aceite-do-risco-no-qr"
        descricao={t(
          "A pessoa precisa marcar “Li e aceito” antes de ver o QR Code ou gerar o código.",
        )}
        controle={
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
        }
      />
      <div className="px-5 py-4">
        <Field
          label={t("Texto do aviso de risco")}
          description={t(
            "Mudar o texto não altera o que alguém já aceitou: a versão aceita fica na auditoria.",
          )}
        >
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
        </Field>
      </div>
    </GrupoDeAjustes>
  );
}
