"use client";

import { useCallback, useState, useTransition } from "react";

import { desligarCaptchaDoLogin, ligarCaptchaDoLogin } from "@/app/actions/admin/salvarCaptchaDoLogin";
import { DesafioHumano } from "@/components/auth/DesafioHumano";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import {
  CAPTCHA_POR_PROVEDOR,
  PROVEDORES_DE_CAPTCHA,
  type DesafioDoLogin,
  type ProvedorDeCaptcha,
} from "@/lib/auth/captcha-provedores";
import { MENSAGEM_DA_RECUSA_DE_ESCRITA, ehRecusaDeEscrita } from "@/lib/auth/recusa-de-escrita-de-admin";

const FORMATO_DA_CHAVE = /^[A-Za-z0-9_-]{10,200}$/;

export function FormularioDoCaptchaDoLogin({ inicial }: { inicial: DesafioDoLogin | null }) {
  const t = useT();
  const [ligado, setLigado] = useState(inicial);
  const [provedor, setProvedor] = useState<ProvedorDeCaptcha>("turnstile");
  const [chavePublica, setChavePublica] = useState("");
  const [segredo, setSegredo] = useState("");
  const [teste, setTeste] = useState<(DesafioDoLogin & { rodada: number }) | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, startTransition] = useTransition();

  const aoMudar = useCallback((novo: string | null) => setToken(novo), []);

  function esquecerTeste() {
    setTeste(null);
    setToken(null);
    setErro(null);
  }

  function mensagem(codigo: string): string {
    if (ehRecusaDeEscrita(codigo)) return t(MENSAGEM_DA_RECUSA_DE_ESCRITA[codigo]);
    if (codigo === "invalid_input") return t("Confira a chave pública e a chave secreta.");
    if (codigo === "captcha_recusado") {
      return t("O provedor recusou a verificação. Confira a chave secreta e tente de novo. Nada foi ligado.");
    }
    if (codigo === "sem_chave_de_cifra") {
      return t("Esta instalação está sem a chave que protege segredos guardados, então nada foi salvo.");
    }
    return t("Não deu para salvar. Tente de novo em instantes.");
  }

  function testar() {
    const publica = chavePublica.trim();
    if (!FORMATO_DA_CHAVE.test(publica) || !FORMATO_DA_CHAVE.test(segredo.trim())) {
      setErro(mensagem("invalid_input"));
      return;
    }
    setErro(null);
    setToken(null);
    setTeste((anterior) => ({ provedor, chavePublica: publica, rodada: (anterior?.rodada ?? 0) + 1 }));
  }

  function ligar() {
    startTransition(async () => {
      const r = await ligarCaptchaDoLogin({ provedor, chavePublica, segredo }, token);
      if (!r.ok) {
        testar();
        setErro(mensagem(r.error));
        return;
      }
      setLigado(r.ligado);
      setChavePublica("");
      setSegredo("");
      esquecerTeste();
    });
  }

  function desligar() {
    startTransition(async () => {
      const r = await desligarCaptchaDoLogin();
      if (!r.ok) {
        setErro(mensagem(r.error));
        return;
      }
      setLigado(null);
      setErro(null);
    });
  }

  return (
    <Card id="captcha-do-login">
      <CardHeader>
        <CardTitle>{t("Verificação humana no login")}</CardTitle>
        <CardDescription>
          {t(
            "Depois de 3 senhas erradas na mesma conta ou no mesmo endereço de internet, a tela de login pede a confirmação de que é uma pessoa. Desligada por padrão. O navegador de quem chega a esse ponto fala com o provedor escolhido.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {ligado ? (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border p-4">
            <div className="min-w-0 space-y-1">
              <p className="font-medium" role="status">
                {t("Ligada com")} {CAPTCHA_POR_PROVEDOR[ligado.provedor].nome}
              </p>
              <p className="text-sm break-all text-muted-foreground">
                {t("Chave pública:")} {ligado.chavePublica}
              </p>
            </div>
            <Button type="button" variant="outline" onClick={desligar} disabled={pendente}>
              {t("Desligar")}
            </Button>
          </div>
        ) : (
          <div className="space-y-4 rounded-lg border p-4">
            <div className="space-y-2">
              <Label htmlFor="captcha-provedor">{t("Provedor")}</Label>
              <select
                id="captcha-provedor"
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={provedor}
                disabled={pendente}
                onChange={(e) => {
                  setProvedor(e.target.value as ProvedorDeCaptcha);
                  esquecerTeste();
                }}
              >
                {PROVEDORES_DE_CAPTCHA.map((p) => (
                  <option key={p} value={p}>
                    {CAPTCHA_POR_PROVEDOR[p].nome}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="captcha-chave-publica">{t("Chave pública (site key)")}</Label>
              <Input
                id="captcha-chave-publica"
                autoComplete="off"
                value={chavePublica}
                disabled={pendente}
                onChange={(e) => {
                  setChavePublica(e.target.value);
                  esquecerTeste();
                }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="captcha-segredo">{t("Chave secreta (secret key)")}</Label>
              <Input
                id="captcha-segredo"
                type="password"
                autoComplete="off"
                value={segredo}
                disabled={pendente}
                onChange={(e) => {
                  setSegredo(e.target.value);
                  esquecerTeste();
                }}
              />
            </div>
            {teste ? (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  {t("Resolva a verificação abaixo. Ela só é ligada se funcionar aqui, com as suas chaves.")}
                </p>
                <DesafioHumano
                  key={teste.rodada}
                  provedor={teste.provedor}
                  chavePublica={teste.chavePublica}
                  aoMudar={aoMudar}
                />
                <Button type="button" onClick={ligar} disabled={pendente || !token}>
                  {pendente ? t("Salvando…") : t("Ligar")}
                </Button>
              </div>
            ) : (
              <Button type="button" onClick={testar} disabled={pendente}>
                {t("Testar as chaves")}
              </Button>
            )}
          </div>
        )}
        {erro && (
          <p className="text-sm text-destructive" role="alert">
            {erro}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
