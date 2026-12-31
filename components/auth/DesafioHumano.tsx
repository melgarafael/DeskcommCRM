"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import {
  ACAO_DO_LOGIN,
  CAPTCHA_POR_PROVEDOR,
  type DesafioDoLogin,
  type ProvedorDeCaptcha,
} from "@/lib/auth/captcha-provedores";

interface ApiDoProvedor {
  render: (alvo: HTMLElement, opcoes: Record<string, unknown>) => string | number;
  remove: (id: string | number) => void;
}

const carregando = new Map<ProvedorDeCaptcha, Promise<ApiDoProvedor>>();

function carregar(provedor: ProvedorDeCaptcha): Promise<ApiDoProvedor> {
  const emCurso = carregando.get(provedor);
  if (emCurso) return emCurso;

  const janela = window as unknown as Record<string, unknown>;
  const promessa = new Promise<ApiDoProvedor>((resolver, recusar) => {
    const aoCarregar = `aoCarregarCaptcha_${provedor}`;
    const script = document.createElement("script");
    janela[aoCarregar] = () => resolver(janela[provedor] as ApiDoProvedor);
    script.src = `${CAPTCHA_POR_PROVEDOR[provedor].script}?onload=${aoCarregar}&render=explicit`;
    script.async = true;
    script.onerror = () => {
      script.remove();
      carregando.delete(provedor);
      recusar(new Error("captcha_nao_carregou"));
    };
    document.head.appendChild(script);
  });
  carregando.set(provedor, promessa);
  return promessa;
}

export function DesafioHumano({
  provedor,
  chavePublica,
  aoMudar,
}: DesafioDoLogin & { aoMudar: (token: string | null) => void }) {
  const t = useT();
  const alvo = useRef<HTMLDivElement>(null);
  const avisar = useRef(aoMudar);
  const [falhou, setFalhou] = useState(false);
  const [rodada, setRodada] = useState(0);

  useEffect(() => {
    avisar.current = aoMudar;
  }, [aoMudar]);

  useEffect(() => {
    let vivo = true;
    let desmontar: (() => void) | null = null;
    const falhar = () => {
      if (!vivo) return;
      avisar.current(null);
      setFalhou(true);
    };

    carregar(provedor)
      .then((api) => {
        if (!vivo || !alvo.current) return;
        const id = api.render(alvo.current, {
          sitekey: chavePublica,
          ...(provedor === "turnstile" ? { action: ACAO_DO_LOGIN } : {}),
          callback: (token: string) => {
            if (!vivo) return;
            setFalhou(false);
            avisar.current(token);
          },
          "expired-callback": () => vivo && avisar.current(null),
          "error-callback": falhar,
        });
        desmontar = () => {
          try {
            api.remove(id);
          } catch {
            return;
          }
        };
      })
      .catch(falhar);

    return () => {
      vivo = false;
      desmontar?.();
    };
  }, [provedor, chavePublica, rodada]);

  return (
    <div className="space-y-2" data-testid="desafio-humano">
      <div ref={alvo} key={rodada} hidden={falhou} />
      {falhou && (
        <div className="space-y-2 text-sm" role="alert">
          <p>{t("A verificação não carregou. Confira a internet ou o bloqueador de anúncios e tente de novo.")}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setFalhou(false);
              setRodada((n) => n + 1);
            }}
          >
            {t("Tentar de novo")}
          </Button>
        </div>
      )}
    </div>
  );
}
