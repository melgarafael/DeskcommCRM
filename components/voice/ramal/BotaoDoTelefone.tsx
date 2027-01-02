"use client";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Teclado } from "@/components/voice/ramal/Teclado";
import { useTelefone } from "@/components/voice/ramal/TelefoneContext";
import { useT } from "@/hooks/i18n/useT";
import { Phone } from "@/lib/ui/icons";

/** O telefone no cabeçalho. Não aparece para quem não tem ramal. */
export function BotaoDoTelefone() {
  const telefone = useTelefone();
  const t = useT();
  const [numero, setNumero] = useState("");
  if (!telefone) return null;
  const pronto = telefone.estado === "pronto";
  const situacao = pronto
    ? t("Telefone conectado")
    : telefone.estado === "conectando"
      ? t("Conectando…")
      : t("Sem conexão com a telefonia");
  const aviso =
    telefone.erro === "microfone"
      ? t("O navegador não liberou o microfone. Libere e tente de novo.")
      : telefone.erro === "numero_invalido"
        ? t("Número inválido.")
        : telefone.erro === "nao_completou"
          ? t("A ligação não foi completada.")
          : null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative hidden sm:inline-flex"
          aria-label={t("Telefone")}
          title={situacao}
          data-testid="telefone-do-ramal"
          data-estado={telefone.estado}
        >
          <Phone size={18} aria-hidden />
          <span
            aria-hidden
            className={`absolute right-1.5 top-1.5 h-2 w-2 rounded-full ${pronto ? "bg-success" : "bg-muted-foreground"}`}
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            telefone.ligar(numero);
          }}
        >
          <div>
            <p className="text-sm font-semibold">
              {t("Ramal")} {telefone.ramal}
            </p>
            <p className="text-xs text-muted-foreground">{situacao}</p>
          </div>
          <Input
            value={numero}
            inputMode="tel"
            autoComplete="off"
            aria-label={t("Número ou ramal")}
            placeholder={t("Número ou ramal")}
            onChange={(e) => {
              setNumero(e.target.value);
              telefone.limparErro();
            }}
          />
          <Teclado aoTeclar={(tecla) => setNumero((n) => n + tecla)} />
          <Button type="submit" disabled={!pronto || !!telefone.ligacao || numero.trim() === ""}>
            <Phone size={16} weight="bold" aria-hidden />
            {t("Ligar")}
          </Button>
          {aviso ? (
            <p role="alert" className="text-sm text-destructive">
              {aviso}
            </p>
          ) : null}
        </form>
      </PopoverContent>
    </Popover>
  );
}
