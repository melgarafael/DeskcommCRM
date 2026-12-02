"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { CaretLeft, PencilSimple } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import Link from "next/link";

/** Mesmo campo de nome nos editores visuais; cada editor decide como salvar. */
export function NomeCanvas({
  nome,
  aoMudar,
  descricao,
  placeholder,
  voltarPara,
  maxLength = 120,
  aoConcluir,
  aoVoltar,
}: {
  nome: string;
  aoMudar: (nome: string) => void;
  descricao: string;
  placeholder: string;
  voltarPara: string;
  maxLength?: number;
  aoConcluir?: (nome: string) => void;
  aoVoltar?: () => boolean;
}) {
  const t = useT();
  const editar = t("Editar {descricao}").replace("{descricao}", descricao.toLowerCase());
  const [editando, setEditando] = useState(false);
  return (
    <div className="flex min-w-0 items-center gap-0">
      <Button type="button" variant="ghost" size="icon" asChild className="!h-8 !w-8 shrink-0">
        <Link
          href={voltarPara}
          aria-label={t("Voltar de {descricao}").replace("{descricao}", descricao)}
          onClick={(event) => {
            if (aoVoltar && !aoVoltar()) event.preventDefault();
          }}
        >
          <CaretLeft size={16} aria-hidden />
        </Link>
      </Button>
      {editando ? (
        <Input
          autoFocus
          value={nome}
          onChange={(event) => aoMudar(event.target.value)}
          onBlur={(event) => {
            setEditando(false);
            aoConcluir?.(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          placeholder={placeholder}
          maxLength={maxLength}
          aria-label={descricao}
          className="-ml-1 h-8 w-52 max-w-full border-0 bg-transparent px-1 font-semibold shadow-none hover:border-0 focus-visible:border-0 focus-visible:bg-transparent focus-visible:ring-0"
        />
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setEditando(true)}
          aria-label={editar}
          title={editar}
          className="-ml-1 max-w-52 min-w-0 gap-1 px-1 text-base font-semibold hover:bg-transparent md:text-sm"
        >
          <span className={nome ? "truncate" : "truncate font-normal text-text-muted"}>{nome || placeholder}</span>
          <PencilSimple size={14} className="shrink-0 text-text-muted" aria-hidden />
        </Button>
      )}
    </div>
  );
}
