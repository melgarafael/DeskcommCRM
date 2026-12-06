"use client";

/**
 * Telefone com seletor de país (DDI).
 *
 * `value` e `onChange` falam E.164 (`+595981123456`) ou `""` — o formato que o
 * produto grava. O que fica NO CAMPO é o número nacional, formatado enquanto se
 * digita; o país é do combo. Colar ou digitar `+…`/`00…` troca o combo e tira o
 * DDI do campo. Número incompleto ou inválido emite `""` e mostra o exemplo do
 * país escolhido.
 *
 * Nada aqui é de um país só: a lista e o exemplo vêm da biblioteca de
 * numeração (`lib/channels/phone-countries.ts`), e a leitura do número é
 * `lib/channels/phone-input.ts` (pura, testada sem tela).
 */
import type { CountryCode } from "libphonenumber-js/min";
import * as React from "react";

import { CountrySelect } from "@/components/ui/country-select";
import { Input } from "@/components/ui/input";
import { exemploDeCelular, paisPorIso } from "@/lib/channels/phone-countries";
import {
  e164DoNacional,
  formatarNacional,
  interpretarDigitacao,
  lerValorGravado,
  pareceInternacional,
} from "@/lib/channels/phone-input";
import { resolverPaisPadraoDoTelefone } from "@/lib/channels/phone-variants";
import { useIdioma, useT } from "@/lib/i18n/IdiomaProvider";
import { cn } from "@/lib/utils";

export interface PhoneInputProps {
  /** E.164 (`+595981123456`) ou `""`. */
  value: string;
  /** Sempre E.164 ou `""`. */
  onChange: (e164: string) => void;
  /** País do combo quando ainda não há número. Padrão: Brasil. */
  defaultCountry?: string | null;
  id?: string;
  name?: string;
  disabled?: boolean;
  required?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  autoFocus?: boolean;
  placeholder?: string;
  className?: string;
  onBlur?: () => void;
  /**
   * Avisa quando o campo passa a ter texto que NÃO fecha como número (incompleto
   * ou inválido para o país). Sem isto o formulário só vê `""` — o mesmo que
   * "não digitou nada" — e um telefone opcional digitado errado seria salvo
   * como ausente, em silêncio. Quem salva confere e recusa com mensagem.
   */
  onInvalidChange?: (invalido: boolean) => void;
}

export function PhoneInput({
  value,
  onChange,
  defaultCountry,
  id,
  name,
  disabled,
  required,
  autoFocus,
  placeholder,
  className,
  onBlur,
  onInvalidChange,
  ...aria
}: PhoneInputProps): React.JSX.Element {
  const t = useT();
  const idioma = useIdioma();
  const idBase = React.useId();
  const idDoCampo = id ?? `${idBase}-tel`;
  const idDoErro = `${idDoCampo}-erro`;
  const paisPadrao = resolverPaisPadraoDoTelefone(defaultCountry);

  const inicial = React.useMemo(
    () => lerValorGravado(value, paisPadrao, paisPadrao),
    // Só no primeiro render: depois, `value` de fora é reconciliado no efeito.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [pais, setPais] = React.useState<CountryCode>(inicial.pais);
  const [digitos, setDigitos] = React.useState(inicial.digitos);
  const [pendente, setPendente] = React.useState<string | null>(null);
  const [tocado, setTocado] = React.useState(false);
  const campoRef = React.useRef<HTMLInputElement>(null);
  const ultimoEmitido = React.useRef(value);

  // Valor que mudou POR FORA (formulário recarregado, "limpar"): reconcilia.
  // O que este componente acabou de emitir não passa por aqui — senão digitar
  // reformataria o campo sobre o cursor a cada tecla.
  React.useEffect(() => {
    if (value === ultimoEmitido.current) return;
    ultimoEmitido.current = value;
    const lido = lerValorGravado(value, pais, paisPadrao);
    setPais(lido.pais);
    setDigitos(lido.digitos);
    setPendente(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const emitir = React.useCallback(
    (e164: string) => {
      if (e164 === ultimoEmitido.current) return;
      ultimoEmitido.current = e164;
      onChange(e164);
    },
    [onChange],
  );

  const atual = paisPorIso(pais, idioma);
  const nomeDoPais = atual?.nome ?? pais;
  const exemplo = exemploDeCelular(pais);

  const formatado = pendente ?? formatarNacional(digitos, pais);
  const incompleto = pendente !== null || (digitos.length > 0 && e164DoNacional(digitos, pais) === "");
  const avisadoRef = React.useRef(false);
  React.useEffect(() => {
    if (avisadoRef.current === incompleto) return;
    avisadoRef.current = incompleto;
    onInvalidChange?.(incompleto);
  }, [incompleto, onInvalidChange]);
  const invalido = tocado && pendente === null && digitos.length > 0 && e164DoNacional(digitos, pais) === "";

  function aplicar(leitura: ReturnType<typeof interpretarDigitacao>): void {
    setPais(leitura.pais);
    setDigitos(leitura.digitos);
    setPendente(leitura.pendente ?? null);
    emitir(leitura.e164);
  }

  function aoDigitar(e: React.ChangeEvent<HTMLInputElement>): void {
    const texto = e.target.value;
    if (pareceInternacional(texto)) {
      aplicar(interpretarDigitacao(texto, pais));
      return;
    }
    let novos = texto.replace(/\D/g, "");
    // Apagar só um separador (`)`, espaço, `-`) reformata de volta para o mesmo
    // número e a pessoa ficaria presa: o backspace tem de comer o dígito antes dele.
    if (pendente === null && novos === digitos && texto.length < formatado.length) {
      novos = digitos.slice(0, -1);
    }
    aplicar(interpretarDigitacao(novos, pais));
  }

  function aoColar(e: React.ClipboardEvent<HTMLInputElement>): void {
    const colado = e.clipboardData.getData("text");
    if (!pareceInternacional(colado)) return;
    e.preventDefault();
    aplicar(interpretarDigitacao(colado, pais));
  }

  function escolher(iso: CountryCode): void {
    setPais(iso);
    setPendente(null);
    emitir(e164DoNacional(digitos, iso));
  }

  const mensagemDeErro = invalido
    ? t("Número inválido para {pais}. Exemplo: {exemplo}")
        .replace("{pais}", nomeDoPais)
        .replace("{exemplo}", exemplo ?? "+" + (atual?.ddi ?? ""))
    : null;

  return (
    <div className={cn("w-full", className)}>
      <div className="flex gap-2">
        <CountrySelect
          value={pais}
          defaultCountry={paisPadrao}
          disabled={disabled}
          onChange={escolher}
          onEscolhido={() => requestAnimationFrame(() => campoRef.current?.focus())}
        />
        <Input
          ref={campoRef}
          id={idDoCampo}
          name={name}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          autoFocus={autoFocus}
          disabled={disabled}
          required={required}
          value={formatado}
          onChange={aoDigitar}
          onPaste={aoColar}
          onBlur={() => {
            setTocado(true);
            onBlur?.();
          }}
          placeholder={placeholder ?? exemplo ?? undefined}
          aria-invalid={aria["aria-invalid"] || invalido ? true : undefined}
          aria-describedby={
            [aria["aria-describedby"], mensagemDeErro ? idDoErro : undefined].filter(Boolean).join(" ") || undefined
          }
        />
      </div>
      {mensagemDeErro ? (
        <p id={idDoErro} role="alert" className="mt-1 text-xs text-error-fg">
          {mensagemDeErro}
        </p>
      ) : null}
    </div>
  );
}
