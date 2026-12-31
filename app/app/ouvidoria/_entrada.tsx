"use client";

/**
 * A CHAVE DA EMPRESA: receber manifestações ou não (#3611).
 *
 * Instalar o módulo cria a tabela; quem decide se ESTA empresa recebe relatos é
 * `settings.ouvidoria.ativa`, gravada por `definirOuvidoriaDaEmpresa`. Sem esta
 * chave na tela, a ação não tinha porta e a ouvidoria instalada nunca recebia
 * nada. Mesmo lugar da chave da lista de espera: a tela do próprio módulo.
 *
 * Desligar fecha só a entrada — a lista abaixo continua legível.
 */
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { definirOuvidoriaDaEmpresa } from "@/app/actions/settings/definir-ouvidoria";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";

export function EntradaDaOuvidoria({ ligada, emailDoAviso }: { ligada: boolean; emailDoAviso: string | null }) {
  const t = useT();
  const router = useRouter();
  const [ativa, setAtiva] = useState(ligada);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState(false);

  const [email, setEmail] = useState(emailDoAviso ?? "");
  const [salvandoEmail, setSalvandoEmail] = useState(false);
  const [retorno, setRetorno] = useState<"salvo" | "invalido" | "erro" | null>(null);

  async function salvarEmail(evento: FormEvent) {
    evento.preventDefault();
    setSalvandoEmail(true);
    setRetorno(null);
    try {
      const resultado = await definirOuvidoriaDaEmpresa({ email_do_aviso: email });
      if (!resultado.ok) {
        setRetorno(resultado.error === "validation_failed" ? "invalido" : "erro");
        return;
      }
      setRetorno("salvo");
    } catch {
      setRetorno("erro");
      return;
    } finally {
      setSalvandoEmail(false);
    }
    router.refresh();
  }

  async function trocar(proxima: boolean) {
    setSalvando(true);
    setErro(false);
    try {
      const resultado = await definirOuvidoriaDaEmpresa({ ativa: proxima });
      if (!resultado.ok) {
        setErro(true);
        return;
      }
      setAtiva(proxima);
    } catch {
      setErro(true);
      return;
    } finally {
      setSalvando(false);
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <Switch
          id="ouvidoria_ativa"
          checked={ativa}
          onCheckedChange={(v) => void trocar(v)}
          disabled={salvando}
        />
        <Label htmlFor="ouvidoria_ativa">{t("Receber manifestações nesta empresa")}</Label>
      </div>
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {t("Não foi possível salvar. Tente de novo.")}
        </p>
      )}
      <form onSubmit={(evento) => void salvarEmail(evento)} noValidate className="mt-3 flex max-w-md flex-col gap-1.5">
        <Label htmlFor="ouvidoria_email_do_aviso">{t("E-mail que recebe o aviso de manifestação nova")}</Label>
        <div className="flex gap-2">
          <Input
            id="ouvidoria_email_do_aviso"
            type="email"
            maxLength={254}
            value={email}
            onChange={(evento) => {
              setEmail(evento.target.value);
              setRetorno(null);
            }}
            disabled={salvandoEmail}
            aria-invalid={retorno === "invalido"}
            aria-describedby="ouvidoria_email_do_aviso_ajuda"
          />
          <Button type="submit" variant="outline" disabled={salvandoEmail}>
            {t("Salvar")}
          </Button>
        </div>
        <p id="ouvidoria_email_do_aviso_ajuda" className="text-xs text-muted-foreground">
          {t("Opcional. O e-mail leva só o protocolo e o link; o relato fica no sistema.")}
        </p>
        {retorno === "salvo" && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("E-mail do aviso salvo.")}
          </p>
        )}
        {(retorno === "invalido" || retorno === "erro") && (
          <p role="alert" className="text-sm text-destructive">
            {retorno === "invalido"
              ? t("Informe um e-mail válido ou deixe em branco.")
              : t("Não foi possível salvar. Tente de novo.")}
          </p>
        )}
      </form>
    </div>
  );
}
