"use client";
import * as React from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { SYSTEM_PROMPT_PLACEHOLDERS } from "@/lib/ai/guardrails-schema";
import { useT } from "@/hooks/i18n/useT";

interface Props {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  /** Textos prontos que a pessoa insere e edita. Sem eles, o seletor não aparece. */
  modelos?: ReadonlyArray<{ nome: string; texto: string }>;
}

export function SystemPromptEditor({ value, onChange, disabled, modelos }: Props) {
  const t = useT();
  const [modelo, setModelo] = React.useState("");
  const ref = React.useRef<HTMLTextAreaElement | null>(null);

  function insertPlaceholder(token: string) {
    const el = ref.current;
    if (!el) {
      onChange(value + token);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = value.slice(0, start) + token + value.slice(end);
    onChange(next);
    // Restaura cursor após inserção (tick depois)
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  }

  function inserirModelo() {
    const escolhido = modelos?.find((m) => m.nome === modelo);
    if (!escolhido) return;
    const antes = value.trimEnd();
    onChange((antes ? `${antes}\n\n` : "") + t(escolhido.texto));
    setModelo("");
  }

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_280px]">
      <div className="space-y-2">
        {modelos ? (
          <div className="space-y-1.5 pb-2">
            <Label htmlFor="modelo-de-instrucao">{t("Começar de um modelo")}</Label>
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                id="modelo-de-instrucao"
                className="w-auto min-w-56"
                value={modelo}
                onChange={(e) => setModelo(e.target.value)}
                disabled={disabled}
              >
                <option value="">{t("Escolha um modelo")}</option>
                {modelos.map((m) => (
                  <option key={m.nome} value={m.nome}>
                    {t(m.nome)}
                  </option>
                ))}
              </NativeSelect>
              <Button type="button" variant="outline" onClick={inserirModelo} disabled={disabled || !modelo}>
                {t("Inserir modelo")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("O modelo entra no fim do texto, sem apagar o que já está escrito. Ajuste do seu jeito e salve.")}
            </p>
          </div>
        ) : null}
        <Label htmlFor="system_prompt">{t("System prompt")}</Label>
        <Textarea
          id="system_prompt"
          ref={ref}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          rows={18}
          className="font-mono text-sm"
          placeholder={t("Você é um assistente da loja. Responda com clareza e cordialidade…")}
        />
        <p className="text-xs text-muted-foreground">
          {t("Mínimo 20 caracteres, máximo 10.000. Use placeholders para injetar contexto dinâmico.")}
        </p>
      </div>

      <aside className="space-y-2 rounded-md border bg-muted/30 p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("Placeholders")}
        </p>
        <ul className="space-y-1.5">
          {SYSTEM_PROMPT_PLACEHOLDERS.map((p) => (
            <li key={p.token} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <code className="rounded-md bg-background px-1.5 py-0.5 text-[11px]">{p.token}</code>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-xs"
                  onClick={() => insertPlaceholder(p.token)}
                  disabled={disabled}
                >
                  {t("Inserir")}
                </Button>
              </div>
              <span className="text-[11px] text-muted-foreground">{t(p.description)}</span>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
