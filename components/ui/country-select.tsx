"use client";

/**
 * Combo de países (DDI): busca por nome, ISO ou DDI, teclado e celular.
 *
 * É a metade "país" do campo de telefone (`PhoneInput`) e também serve sozinho
 * onde só se escolhe um país — o padrão da organização, da fonte de captação, da
 * importação. A lista e os nomes vêm da biblioteca de numeração
 * (`lib/channels/phone-countries.ts`); nada aqui é de um país só.
 */
import { Check, ChevronDown } from "lucide-react";
import type { CountryCode } from "libphonenumber-js/min";
import * as React from "react";

import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { buscarPaises, listarPaises, paisPorIso } from "@/lib/channels/phone-countries";
import { useIdioma, useT } from "@/lib/i18n/IdiomaProvider";
import { cn } from "@/lib/utils";

export interface CountrySelectProps {
  value: CountryCode;
  onChange: (iso: CountryCode) => void;
  /** País que abre no topo da lista (o padrão da organização). Depois dele, BR e PY. */
  defaultCountry?: CountryCode | null;
  id?: string;
  disabled?: boolean;
  /** `aria-label` do botão. Padrão: "País do telefone". */
  label?: string;
  /** Mostra o nome do país no botão (uso isolado); o campo de telefone mostra só `PY +595`. */
  mostrarNome?: boolean;
  className?: string;
  /** Chamado depois de escolher, para quem precisa devolver o foco ao campo. */
  onEscolhido?: () => void;
}

export function CountrySelect({
  value,
  onChange,
  defaultCountry,
  id,
  disabled,
  label,
  mostrarNome,
  className,
  onEscolhido,
}: CountrySelectProps): React.JSX.Element {
  const t = useT();
  const idioma = useIdioma();
  const idBase = React.useId();
  const idDaLista = `${idBase}-paises`;
  const [aberto, setAberto] = React.useState(false);
  const [busca, setBusca] = React.useState("");
  const [ativo, setAtivo] = React.useState(0);

  const lista = React.useMemo(() => listarPaises(idioma, defaultCountry), [idioma, defaultCountry]);
  const visiveis = React.useMemo(() => buscarPaises(lista, busca), [lista, busca]);
  const atual = paisPorIso(value, idioma);
  const nomeDoPais = atual?.nome ?? value;
  const rotulo = label ?? t("País do telefone");

  React.useEffect(() => {
    document.getElementById(`${idDaLista}-${ativo}`)?.scrollIntoView?.({ block: "nearest" });
  }, [ativo, idDaLista]);

  function escolher(iso: CountryCode): void {
    onChange(iso);
    setAberto(false);
    setBusca("");
    onEscolhido?.();
  }

  function aoTeclar(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setAtivo((i) => Math.min(i + 1, visiveis.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setAtivo((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const escolhido = visiveis[ativo];
      if (escolhido) escolher(escolhido.iso);
    }
  }

  return (
    <Popover
      open={aberto}
      onOpenChange={(o) => {
        setAberto(o);
        if (o) {
          setBusca("");
          setAtivo(0);
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          disabled={disabled}
          aria-label={rotulo}
          aria-haspopup="listbox"
          aria-expanded={aberto}
          title={`${nomeDoPais} +${atual?.ddi ?? ""}`}
          className={cn(
            "flex h-10 min-h-11 shrink-0 items-center gap-1 rounded-sm border border-border bg-bg px-2 text-sm text-text lg:min-h-0",
            "hover:border-border-strong focus-visible:border-accent-500 focus-visible:ring-2 focus-visible:ring-accent-soft focus-visible:outline-hidden",
            "disabled:cursor-not-allowed disabled:opacity-55",
            className,
          )}
        >
          {mostrarNome ? <span className="truncate">{nomeDoPais}</span> : null}
          <span className={cn("font-medium", mostrarNome && "text-text-muted")}>{value}</span>
          <span className="text-text-muted">+{atual?.ddi}</span>
          <ChevronDown className="size-4 text-text-muted" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))] p-2">
        <Input
          autoFocus
          type="text"
          value={busca}
          onChange={(e) => {
            setBusca(e.target.value);
            setAtivo(0);
          }}
          onKeyDown={aoTeclar}
          placeholder={t("Buscar país ou DDI")}
          aria-label={t("Buscar país ou DDI")}
          role="combobox"
          aria-expanded="true"
          aria-controls={idDaLista}
          aria-activedescendant={visiveis[ativo] ? `${idDaLista}-${ativo}` : undefined}
          autoComplete="off"
        />
        <ul id={idDaLista} role="listbox" aria-label={rotulo} className="mt-2 max-h-60 overflow-y-auto">
          {visiveis.length === 0 ? (
            <li className="px-2 py-3 text-sm text-text-muted">{t("Nenhum país encontrado")}</li>
          ) : (
            visiveis.map((p, i) => (
              <li
                key={p.iso}
                id={`${idDaLista}-${i}`}
                role="option"
                aria-selected={p.iso === value}
                data-ativo={i === ativo ? "true" : undefined}
                onMouseEnter={() => setAtivo(i)}
                onClick={() => escolher(p.iso)}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm lg:min-h-0",
                  i === ativo && "bg-accent-soft",
                )}
              >
                <Check
                  className={cn("size-4 shrink-0", p.iso === value ? "opacity-100" : "opacity-0")}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">{p.nome}</span>
                <span className="shrink-0 text-text-muted">
                  {p.iso} +{p.ddi}
                </span>
              </li>
            ))
          )}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
