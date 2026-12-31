"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useCallback, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";

import { useT } from "@/hooks/i18n/useT";
import { loginSchema, type LoginInput } from "@/lib/auth/schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signInWithPassword } from "@/app/actions/auth/signInWithPassword";
import { DesafioHumano } from "@/components/auth/DesafioHumano";
import type { DesafioDoLogin } from "@/lib/auth/captcha-provedores";
import { Eye, EyeSlash } from "@/lib/ui/icons";
import { AvisoSemResposta, useEnvioComTeto } from "@/components/auth/teto-da-espera";

const semAssinatura = () => () => {};
const noCliente = () => true;
const noServidor = () => false;

export function LoginForm({ next, email }: { next?: string; email?: string }) {
  const t = useT();
  const router = useRouter();
  const { pendente: isPending, semResposta, enviar } = useEnvioComTeto();
  const [serverError, setServerError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [desafio, setDesafio] = useState<(DesafioDoLogin & { rodada: number }) | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const aoMudarCaptcha = useCallback((token: string | null) => setCaptchaToken(token), []);
  // Marca de hidratação, contrato com o e2e (`tests/e2e/helpers/test.ts`): antes
  // dela, "Entrar" faz o envio NATIVO do formulário e a tela só recarrega vazia.
  const hidratado = useSyncExternalStore(semAssinatura, noCliente, noServidor);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: email ?? "", password: "" },
  });

  const onSubmit = (values: LoginInput) => {
    if (desafio && !captchaToken) {
      setServerError(t("Confirme que você é uma pessoa para continuar."));
      return;
    }
    setServerError(null);
    // Server Action redirects on success — no return value reaches here.
    // On failure, an error discriminator is returned and rendered inline.
    void enviar(() => signInWithPassword(values, next, captchaToken ?? undefined), (res) => {
      if (!res) {
        // Should be unreachable (redirect throws), but guard anyway.
        router.replace(next || "/app");
        return;
      }
      if (res.error === "mfa_required") {
        const params = new URLSearchParams();
        if (next) params.set("next", next);
        if (res.challengeId) params.set("factor", res.challengeId);
        router.replace(`/login/mfa${params.toString() ? `?${params}` : ""}`);
        return;
      }
      const novoDesafio = res.captcha;
      setCaptchaToken(null);
      setDesafio((anterior) =>
        novoDesafio ? { ...novoDesafio, rodada: (anterior?.rodada ?? 0) + 1 } : null,
      );
      if (res.error === "captcha_exigido") {
        setServerError(t("Confirme que você é uma pessoa para continuar."));
      } else if (res.error === "captcha_recusado") {
        setServerError(t("A verificação não foi aceita. Tente de novo."));
      } else if (res.error === "captcha_no_servico") {
        setServerError(t("O serviço de login está com um captcha próprio ligado, que esta tela não atende. Avise quem administra a instalação."));
      } else if (res.error === "invalid_credentials") {
        setServerError(t("Email ou senha incorretos."));
      } else if (res.error === "rate_limited") {
        setServerError(t("Muitas tentativas. Aguarde alguns minutos. Se a sua conta foi bloqueada, redefinir a senha pelo e-mail destrava."));
      } else if (res.error === "conta_trancada") {
        setServerError(t("Conta trancada por excesso de tentativas. Redefina a senha pelo e-mail para destravar, ou peça a um administrador da sua empresa que destranque em Equipe."));
      } else if (res.error === "validation_error") {
        setServerError(t("Dados inválidos. Confira os campos."));
      } else {
        setServerError(t("Erro inesperado. Tente novamente."));
      }
    });
  };

  return (
    <form
      method="post"
      onSubmit={handleSubmit(onSubmit)}
      className="space-y-5"
      noValidate
      data-formulario-de-login=""
      data-hidratado={hidratado ? "" : undefined}
    >
      <div className="space-y-2">
        <Label htmlFor="email">{t("Email")}</Label>
        <Input
          id="email"
          type="email"
          autoComplete="email"
          autoFocus
          aria-invalid={errors.email ? true : undefined}
          aria-describedby={errors.email ? "email-error" : undefined}
          {...register("email")}
        />
        {errors.email && (
          <p id="email-error" className="text-xs text-destructive">{t(errors.email.message ?? "")}</p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">{t("Senha")}</Label>
        <div className="relative">
          <Input
            id="password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            className="pr-12"
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={errors.password ? "password-error" : undefined}
            {...register("password")}
          />
          <button
            type="button"
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden focus-visible:ring-inset"
            aria-pressed={showPassword}
            onClick={() => setShowPassword((visible) => !visible)}
          >
            {/* Nome em sr-only, não aria-label: getByLabel(/senha/i) casa aria-label e acharia o botão junto do campo. */}
            <span className="sr-only">{t(showPassword ? "Ocultar senha" : "Mostrar senha")}</span>
            {showPassword ? <EyeSlash size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
          </button>
        </div>
        {errors.password && (
          <p id="password-error" className="text-xs text-destructive">{t(errors.password.message ?? "")}</p>
        )}
      </div>
      {desafio && (
        <DesafioHumano
          key={desafio.rodada}
          provedor={desafio.provedor}
          chavePublica={desafio.chavePublica}
          aoMudar={aoMudarCaptcha}
        />
      )}
      {serverError && (
        <div
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          {serverError}
        </div>
      )}
      {semResposta && <AvisoSemResposta />}
      <Button type="submit" className="w-full" disabled={isPending}>
        {isPending ? t("Entrando...") : t("Entrar")}
      </Button>
    </form>
  );
}
