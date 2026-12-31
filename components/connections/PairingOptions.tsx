"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { useT } from "@/hooks/i18n/useT";
import { useTelefoneExemplo } from "@/hooks/contacts/useTelefoneExemplo";
import type { AceiteDoRiscoNoQrNaTela } from "@/lib/instalacao/aceite-do-risco-no-qr";
import { guardarCodigo, lerCodigo } from "./codigo-em-uso";

/**
 * Both entry points share the form; the parent keeps polling for WORKING.
 *
 * O exemplo do telefone é do país da organização (`perfil.telefoneExemplo`), não « +55 » em duro.
 * O onboarding, que não tem `AuthProvider`, o entrega por `telefoneExemplo`; Conexões o lê do contexto.
 *
 * Com `aceiteDoRiscoNoQr.exigir` ligado, a caixa "Li e aceito" precisa ser
 * marcada e o aceite registrado no servidor ANTES de renderizar o `qr` do pai
 * ou os controles do código de pareamento. Cancelar ou desmarcar esconde os
 * dois. A versão do texto (hash) vai na requisição, e a rota confere contra o
 * aviso publicado; o servidor é quem recusa o QR e o código sem o registro.
 */
export function PairingOptions({
  sessionId,
  qr,
  telefoneExemplo,
  telefoneInicial = "",
  aoDigitarTelefone,
  aceiteDoRiscoNoQr,
  onCancelar,
}: {
  sessionId: string;
  qr: ReactNode;
  telefoneExemplo?: string;
  /** O telefone da tentativa anterior: o código vence, e a pessoa não o reescreve. */
  telefoneInicial?: string;
  aoDigitarTelefone?: (telefone: string) => void;
  aceiteDoRiscoNoQr?: AceiteDoRiscoNoQrNaTela;
  onCancelar?: () => void;
}) {
  const t = useT();
  const exemploDoPais = useTelefoneExemplo();
  const id = useId();
  const aceiteId = useId();
  const [mode, setMode] = useState<"qr" | "code">(telefoneInicial ? "code" : "qr");
  const [phone, setPhone] = useState(telefoneInicial);
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [marcado, setMarcado] = useState(false);
  const [aceiteGravado, setAceiteGravado] = useState(false);
  const [aceitando, setAceitando] = useState(false);
  const [aceiteErro, setAceiteErro] = useState<string | null>(null);
  const [cancelado, setCancelado] = useState(false);
  const generation = useRef(0);
  const exigirAceite = aceiteDoRiscoNoQr?.exigir === true;
  const liberado = !exigirAceite || (marcado && aceiteGravado);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );
  // Voltou do WhatsApp: o código que a pessoa saiu para digitar continua na tela.
  useEffect(() => {
    const emUso = lerCodigo(sessionId);
    if (!emUso) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMode("code");
    setPhone(emUso.telefone);
    setCode(emUso.code);
  }, [sessionId]);
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function aceitarRisco() {
    if (!aceiteDoRiscoNoQr || !marcado || aceitando) return;
    const current = ++generation.current;
    setAceitando(true);
    setAceiteErro(null);
    try {
      await apiClient.post(
        `/api/v1/channel-sessions/${sessionId}/qr-risk-acceptance`,
        { texto_hash: aceiteDoRiscoNoQr.textoHash },
        { timeoutMs: 15_000 },
      );
      if (generation.current !== current) return;
      setAceiteGravado(true);
    } catch (err) {
      if (generation.current !== current) return;
      setAceiteErro(
        err instanceof ApiError && err.message
          ? err.message
          : t("Não foi possível registrar o aceite. Tente novamente."),
      );
    } finally {
      if (generation.current === current) setAceitando(false);
    }
  }

  function cancelarAceite() {
    setCancelado(true);
    setMarcado(false);
    setAceiteGravado(false);
    setAceiteErro(null);
    onCancelar?.();
  }

  async function requestCode() {
    if (busy || cooldown > 0 || !liberado) return;
    const current = ++generation.current;
    setBusy(true);
    setError(null);
    setCode(null);
    try {
      const result = await apiClient.post<{ data: { code: string } }>(
        `/api/v1/channel-sessions/${sessionId}/pairing-code`,
        { phone_number: phone },
        { timeoutMs: 45_000 },
      );
      if (generation.current !== current) return;
      setCode(result.data.code);
      guardarCodigo({ sessionId, code: result.data.code, telefone: phone, em: Date.now() });
      setCooldown(30);
    } catch (err) {
      if (generation.current !== current) return;
      setError(
        err instanceof ApiError
          ? err.message
          : t("Não foi possível gerar o código. Tente novamente."),
      );
      setCooldown(30);
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }

  return (
    <div className="w-full space-y-4">
      {exigirAceite && cancelado && (
        <div className="space-y-3 rounded-md border bg-muted/40 p-4">
          <p role="status" className="text-sm text-muted-foreground">
            {t("Pareamento cancelado. Nenhum QR Code foi mostrado.")}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setCancelado(false);
              setAceiteErro(null);
            }}
          >
            {t("Voltar")}
          </Button>
        </div>
      )}
      {exigirAceite && !cancelado && (
        <div className="space-y-3 rounded-md border border-warning/40 bg-muted/40 p-4">
          <p className="text-sm font-medium">{t("Aviso de risco da conexão por QR Code")}</p>
          <p className="text-sm text-muted-foreground">{aceiteDoRiscoNoQr.texto}</p>
          <label htmlFor={aceiteId} className="flex items-start gap-2 text-sm">
            <input
              id={aceiteId}
              type="checkbox"
              checked={marcado}
              disabled={aceitando}
              onChange={(event) => {
                const valor = event.target.checked;
                setMarcado(valor);
                setAceiteErro(null);
                if (!valor) setAceiteGravado(false);
              }}
              className="mt-0.5 h-4 w-4"
            />
            <span>{t("Li e aceito o aviso de risco acima")}</span>
          </label>
          {!aceiteGravado && (
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" disabled={aceitando} onClick={cancelarAceite}>
                {t("Cancelar")}
              </Button>
              <Button
                type="button"
                disabled={!marcado || aceitando}
                onClick={() => void aceitarRisco()}
              >
                {aceitando ? t("Registrando aceite…") : t("Aceitar e continuar")}
              </Button>
            </div>
          )}
          {aceiteErro && (
            <p role="alert" className="text-sm text-error-fg">
              {aceiteErro}
            </p>
          )}
        </div>
      )}
      {liberado && (
        <>
          <div className="flex justify-center gap-2" role="group" aria-label={t("Forma de conectar")}>
            <Button
              type="button"
              variant={mode === "qr" ? "default" : "outline"}
              aria-pressed={mode === "qr"}
              disabled={busy}
              onClick={() => {
                setMode("qr");
                setCode(null);
                setError(null);
              }}
            >
              {t("QR Code")}
            </Button>
            <Button
              type="button"
              variant={mode === "code" ? "default" : "outline"}
              aria-pressed={mode === "code"}
              disabled={busy}
              onClick={() => setMode("code")}
            >
              {t("Conectar por código")}
            </Button>
          </div>
          {mode === "qr" ? (
            <div className="flex justify-center">{qr}</div>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void requestCode();
              }}
            >
              <label htmlFor={id} className="block text-sm font-medium">
                {t("Telefone com código do país e DDD")}
              </label>
              <Input
                id={id}
                type="tel"
                autoComplete="tel"
                placeholder={telefoneExemplo ?? exemploDoPais}
                required
                maxLength={32}
                value={phone}
                disabled={busy}
                onChange={(event) => {
                  setPhone(event.target.value);
                  aoDigitarTelefone?.(event.target.value);
                  setCode(null);
                  setError(null);
                }}
              />
              <Button
                type="submit"
                disabled={busy || cooldown > 0 || phone.replace(/\D/g, "").length < 8}
              >
                {busy
                  ? t("Gerando código…")
                  : cooldown > 0
                    ? `${t("Aguarde")} ${cooldown}s`
                    : code
                      ? t("Gerar outro código")
                      : t("Gerar código")}
              </Button>
              {error && (
                <p role="alert" className="text-sm text-error-fg">
                  {error}
                </p>
              )}
              {code && (
                <div role="status" className="space-y-2 rounded-md border bg-muted/40 p-4 text-center">
                  <p
                    className="font-mono text-2xl font-semibold tracking-widest"
                    aria-label={t("Código de pareamento")}
                  >
                    {code}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("Aguardando a confirmação no celular. Se o código expirar, gere outro.")}
                  </p>
                </div>
              )}
              <p className="text-sm text-muted-foreground">
                {t(
                  "No celular: WhatsApp → Aparelhos conectados → Conectar um aparelho → Conectar com número de telefone. Digite o código mostrado aqui.",
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("Se essa opção não aparecer no celular, use o QR Code.")}
              </p>
            </form>
          )}
        </>
      )}
    </div>
  );
}

/**
 * O código venceu na tela de quem ainda não conectou. É o caso comum (o WhatsApp dá
 * menos de 3 minutos), não uma falha: diz isso e oferece outro. O onboarding e
 * Conexões mostram o mesmo, porque a pessoa pode estar em qualquer um dos dois.
 */
export function CodigoVencido({ gerando, aoGerar }: { gerando: boolean; aoGerar: () => void }) {
  const t = useT();
  return (
    <div className="space-y-2" data-testid="codigo-vencido">
      <p className="text-sm">
        {t("O código expirou antes de alguém escanear. É normal — ele vale só alguns minutos.")}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("Deixe o WhatsApp já aberto em")} <strong>{t("Aparelhos conectados")}</strong>{" "}
        {t("antes de gerar o próximo, que aí dá tempo de sobra.")}
      </p>
      <Button type="button" size="sm" className="max-md:min-h-11" disabled={gerando} onClick={aoGerar}>
        {gerando ? t("Gerando…") : t("Gerar outro código")}
      </Button>
    </div>
  );
}
