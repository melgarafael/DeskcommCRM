"use client";
import { useT } from "@/hooks/i18n/useT";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import { ApiError } from "@/lib/api/types";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PaperPlaneTilt, Plus, Robot } from "@/lib/ui/icons";
import { useSelecaoGerencialCompartilhada } from "./AssistenteHistorico";

/** A rota central de IA fornece a mesma lista de provedores da tela de Credenciais. */
interface Provedor {
  id: string;
  rotulo: string;
}
interface Credencial {
  provider: string;
  is_active: boolean;
  validated_at: string | null;
}
interface Catalogo {
  provedores: Provedor[];
  credenciais: Credencial[];
  padrao: { provider: string; defaultModel: string | null };
}
/** A rota de modelos é a MESMA usada por ModelPicker no editor de agentes. */
interface Modelo {
  model_id: string;
  display_name: string;
  is_default_for_provider: boolean;
  supports_tools?: boolean;
}
interface RespostaApi<T> {
  data: T;
}

export interface EscolhaDoAssistente {
  provider: string;
  model: string;
}

/** Escolha local por conversa: nunca muda o provedor do agente publicado nem settings.llm. */
export function useEscolhaDoAssistente(opcoes: { compartilhada?: boolean } = {}) {
  const t = useT();
  const contextoGerencial = useSelecaoGerencialCompartilhada();
  const [catalogo, setCatalogo] = useState<Catalogo | null>(null);
  const [provider, setProvider] = useState("");
  const [modelLocal, setModelLocal] = useState("");
  const providerLocal = provider;
  const setProviderLocal = setProvider;
  const providerAtual =
    opcoes.compartilhada && contextoGerencial ? contextoGerencial.provider : providerLocal;
  const mudarProviderAtual =
    opcoes.compartilhada && contextoGerencial ? contextoGerencial.setProvider : setProviderLocal;
  const model = opcoes.compartilhada && contextoGerencial ? contextoGerencial.model : modelLocal;
  const setModel =
    opcoes.compartilhada && contextoGerencial ? contextoGerencial.setModel : setModelLocal;
  const [modelos, setModelos] = useState<Modelo[]>([]);
  const [carregandoCatalogo, setCarregandoCatalogo] = useState(true);
  const [carregandoModelos, setCarregandoModelos] = useState(false);
  const [erroCatalogo, setErroCatalogo] = useState<string | null>(null);
  const [erroModelos, setErroModelos] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    apiClient
      .get<RespostaApi<Catalogo>>("/api/v1/ai/providers", { signal: ctrl.signal })
      .then(({ data }) => {
        if (ctrl.signal.aborted) return;
        setCatalogo(data);
        const ativos = new Set(
          data.credenciais.filter((c) => c.is_active && !!c.validated_at).map((c) => c.provider),
        );
        const inicial =
          ativos.has(data.padrao.provider) &&
          data.provedores.some((p) => p.id === data.padrao.provider)
            ? data.padrao.provider
            : (data.provedores.find((p) => ativos.has(p.id))?.id ?? "");
        mudarProviderAtual((atual) => atual || inicial);
      })
      .catch(() => {
        if (!ctrl.signal.aborted)
          setErroCatalogo(t("Não foi possível carregar as IAs desta empresa."));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setCarregandoCatalogo(false);
      });
    return () => ctrl.abort();
  }, [mudarProviderAtual, t]);

  useEffect(() => {
    if (!providerAtual) {
      // A troca de provedor invalida imediatamente a seleção anterior.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setModelos([]);
      setModel("");
      setCarregandoModelos(false);
      return;
    }
    const ctrl = new AbortController();
    setCarregandoModelos(true);
    setModelos([]);
    setErroModelos(null);
    apiClient
      .get<RespostaApi<{ models: Modelo[] }>>(
        `/api/v1/ai/providers/${encodeURIComponent(providerAtual)}/models`,
        { signal: ctrl.signal },
      )
      .then(({ data }) => {
        if (ctrl.signal.aborted) return;
        // A rota já filtra modelos de embedding/sem ferramentas; mantemos a defesa na UI.
        const elegiveis = data.models.filter((m) => m.supports_tools !== false);
        setModelos(elegiveis);
        const preferido =
          providerAtual === catalogo?.padrao.provider ? catalogo.padrao.defaultModel : null;
        setModel((anterior) =>
          elegiveis.some((m) => m.model_id === anterior)
            ? anterior
            : (elegiveis.find((m) => m.model_id === preferido)?.model_id ??
              elegiveis.find((m) => m.is_default_for_provider)?.model_id ??
              elegiveis[0]?.model_id ??
              ""),
        );
        if (elegiveis.length === 0) setErroModelos(t("Não há modelos disponíveis para esta IA."));
      })
      .catch((erro: unknown) => {
        if (ctrl.signal.aborted) return;
        if (
          providerAtual === "openai-assinatura" &&
          erro instanceof ApiError &&
          erro.status === 409
        ) {
          setErroModelos(t("Conecte a assinatura do ChatGPT em IA › Credenciais."));
        } else if (
          providerAtual === "openai-assinatura" &&
          erro instanceof ApiError &&
          erro.status === 502
        ) {
          setErroModelos(
            t(
              "Não foi possível listar os modelos da assinatura. A conta pode continuar conectada; tente novamente ou reconecte-a.",
            ),
          );
        } else {
          setErroModelos(t("Não foi possível carregar os modelos desta IA."));
        }
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setCarregandoModelos(false);
      });
    return () => ctrl.abort();
  }, [providerAtual, catalogo, setModel, t]);

  const ativos = useMemo(
    () =>
      new Set(
        catalogo?.credenciais
          .filter((c) => c.is_active && !!c.validated_at)
          .map((c) => c.provider) ?? [],
      ),
    [catalogo],
  );
  const provedores = catalogo?.provedores ?? [];
  const escolha =
    !carregandoModelos && ativos.has(providerAtual) && modelos.some((m) => m.model_id === model)
      ? { provider: providerAtual, model }
      : null;

  function mudarProvedor(novo: string) {
    if (!ativos.has(novo)) return;
    setModel("");
    setModelos([]);
    mudarProviderAtual(novo);
  }
  return {
    provedores,
    ativos,
    modelos,
    provider: providerAtual,
    model,
    setModel,
    mudarProvedor,
    escolha,
    carregandoCatalogo,
    carregandoModelos,
    erro: erroCatalogo ?? erroModelos,
  };
}

function nomeCurto(id: string, rotulo: string) {
  if (id === "openai-assinatura") return "ChatGPT (assinatura)";
  if (id === "openai") return "OpenAI API";
  return rotulo;
}

interface Props {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onEnter: () => void;
  disabled?: boolean;
  minLength?: number;
  maxLength?: number;
  placeholder?: string;
  escolha: ReturnType<typeof useEscolhaDoAssistente>;
  /** No canvas do follow-up, começa como uma barra de uma linha e expande ao clicar no campo. */
  recolhivel?: boolean;
  /** Incrementado apenas quando o editor confirma uma edição aplicada ao rascunho. */
  recolherSinal?: string | number;
  onExpandir?: () => void;
  /** Apenas no painel flutuante: ícone do provedor para não disputar espaço com o modelo. */
  compacto?: boolean;
  /**
   * Porta para entradas adicionais, ao lado do campo e antes do envio.
   * O microfone futuro entra aqui; o compositor continua recebendo texto e
   * nunca envia uma transcrição sem a confirmação da pessoa.
   */
  acaoDeEntrada?: ReactNode;
}

/** Mesmo campo nos três lugares; apenas o follow-up usa o estado recolhido. */
export function AssistenteComposer({
  id,
  value,
  onChange,
  onSubmit,
  onEnter,
  disabled,
  minLength = 1,
  maxLength = 1500,
  placeholder = "Pergunte ao Assistente...",
  escolha,
  recolhivel = false,
  recolherSinal = 0,
  onExpandir,
  compacto = false,
  acaoDeEntrada,
}: Props) {
  const t = useT();
  const [abertura, setAbertura] = useState({ expandido: false, sinal: recolherSinal });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const aberto = !recolhivel || (abertura.expandido && abertura.sinal === recolherSinal);
  const provedorSoIcone = compacto || (recolhivel && !aberto);
  const podeEnviar = !disabled && value.trim().length >= minLength && !!escolha.escolha;

  useEffect(() => {
    if (recolhivel && aberto) textareaRef.current?.focus();
  }, [recolhivel, aberto]);

  function enviarPeloTeclado(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (podeEnviar) {
        onEnter();
      }
    }
  }

  function enviarFormulario(event: FormEvent<HTMLFormElement>) {
    onSubmit(event);
  }

  const botaoMais = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      disabled
      aria-label={t("Mais opções — em breve")}
      title={t("Mais opções em breve")}
      className="shrink-0 text-text-muted"
    >
      <Plus size={20} aria-hidden />
    </Button>
  );
  const controleDeEntrada = acaoDeEntrada ?? botaoMais;

  const seletorIa = (
    <div className="flex min-w-0 items-center gap-1 text-text">
      {!provedorSoIcone && <Robot size={17} className="shrink-0" aria-hidden />}
      <Select
        value={escolha.provider || undefined}
        onValueChange={escolha.mudarProvedor}
        disabled={disabled || escolha.carregandoCatalogo || escolha.provedores.length === 0}
      >
        <SelectTrigger
          id={`${id}-provider`}
          aria-label={
            provedorSoIcone
              ? t("Selecionar IA: {provedor}").replace(
                  "{provedor}",
                  escolha.provedores.find((p) => p.id === escolha.provider)?.rotulo ??
                    t("nenhuma selecionada"),
                )
              : t("IA conectada")
          }
          title={
            provedorSoIcone
              ? (escolha.provedores.find((p) => p.id === escolha.provider)?.rotulo ??
                t("Selecionar IA"))
              : undefined
          }
          className={
            provedorSoIcone
              ? "h-11 min-h-11 w-12 shrink-0 gap-0.5 border-0 bg-transparent px-1 py-0 shadow-none focus:ring-0 lg:h-9 lg:min-h-0"
              : "h-11 min-h-11 w-auto max-w-[7rem] gap-1 border-0 bg-transparent px-1 py-0 text-xs font-medium shadow-none focus:ring-0 sm:max-w-[11rem] sm:text-sm lg:h-9 lg:min-h-0"
          }
        >
          {provedorSoIcone && <Robot size={18} className="shrink-0" aria-hidden />}
          <span className={provedorSoIcone ? "sr-only" : undefined}>
            <SelectValue
              placeholder={escolha.carregandoCatalogo ? t("Carregando IAs...") : t("Conectar IA")}
            />
          </span>
        </SelectTrigger>
        <SelectContent>
          {escolha.provedores.map((p) => (
            <SelectItem key={p.id} value={p.id} disabled={!escolha.ativos.has(p.id)}>
              {nomeCurto(p.id, p.rotulo)}
              {!escolha.ativos.has(p.id) ? t("· não conectada") : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  const seletorModelo = (
    <Select
      value={escolha.model || undefined}
      onValueChange={escolha.setModel}
      disabled={disabled || escolha.carregandoModelos || escolha.modelos.length === 0}
    >
      <SelectTrigger
        id={`${id}-model`}
        aria-label={t("Modelo da IA")}
        className="h-11 min-h-11 w-auto max-w-[7rem] gap-1 border-0 bg-transparent px-1 py-0 text-xs font-medium shadow-none focus:ring-0 sm:max-w-[10rem] sm:text-sm lg:h-9 lg:min-h-0"
      >
        <SelectValue placeholder={escolha.carregandoModelos ? t("Carregando...") : t("Modelo")} />
      </SelectTrigger>
      <SelectContent>
        {escolha.modelos.map((m) => (
          <SelectItem key={m.model_id} value={m.model_id}>
            {m.display_name}
            {m.is_default_for_provider ? t("· padrão") : ""}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const botaoEnviar = (
    <Button
      type="submit"
      variant="primary"
      size="icon"
      disabled={!podeEnviar}
      aria-label={t("Enviar mensagem")}
      className="shrink-0"
    >
      <PaperPlaneTilt size={18} aria-hidden />
    </Button>
  );

  return (
    <form
      onSubmit={enviarFormulario}
      className={`w-full rounded-2xl border border-border bg-card py-2 shadow-lg sm:py-3 ${recolhivel ? "pr-3 pl-1 sm:pr-4 sm:pl-2" : "px-3 sm:px-4"}`}
      aria-label={t("Enviar mensagem ao assistente")}
    >
      {aberto ? (
        <>
          <label htmlFor={id} className="sr-only">
            {placeholder}
          </label>
          <textarea
            ref={textareaRef}
            id={id}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={enviarPeloTeclado}
            rows={2}
            maxLength={maxLength}
            disabled={disabled}
            placeholder={placeholder}
            className="block max-h-32 min-h-[46px] w-full resize-none border-0 bg-transparent px-1 py-1 text-base leading-relaxed text-text outline-hidden placeholder:text-text-muted focus:border-0 focus:ring-0 focus:outline-hidden focus-visible:ring-0 disabled:opacity-55 md:text-sm"
          />
          <div className="mt-1 flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1">
              {controleDeEntrada}
              {seletorIa}
            </div>
            <div className="flex min-w-0 items-center gap-2">
              {seletorModelo}
              {botaoEnviar}
            </div>
          </div>
        </>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:flex-nowrap">
          {controleDeEntrada}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setAbertura({ expandido: true, sinal: recolherSinal });
              onExpandir?.();
            }}
            disabled={disabled}
            aria-label={placeholder}
            aria-expanded={false}
            className="min-w-[6rem] flex-1 justify-start truncate px-1 text-left text-sm font-normal text-text-muted hover:text-text"
          >
            {value.trim() || placeholder}
          </Button>
          <div className="ml-auto flex min-w-0 items-center gap-1 sm:gap-2">
            {seletorIa}
            {seletorModelo}
            {botaoEnviar}
          </div>
        </div>
      )}
      {escolha.erro && (
        <p role="alert" className="mt-1 text-xs text-error-fg">
          {escolha.erro}
        </p>
      )}
      {!escolha.carregandoCatalogo && escolha.ativos.size === 0 && (
        <Link
          href="/app/ai/credentials"
          className="mt-1 inline-block text-xs text-text-muted underline"
        >
          {t("Configurar uma IA em Credenciais")}
        </Link>
      )}
    </form>
  );
}
