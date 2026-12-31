"use client";
/**
 * Assunto + corpo da campanha de e-mail, compartilhados pela criação (#3441) e
 * pela edição (#5575). Os rótulos e o limite de 150 já existem no dicionário.
 */
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PreviaComValores } from "@/components/variaveis/PreviaComValores";
import { SeletorDeVariavel } from "@/components/variaveis/SeletorDeVariavel";
import { useT } from "@/hooks/i18n/useT";

export function ConteudoDoEmail({
  assunto,
  onAssunto,
  texto,
  onTexto,
}: {
  assunto: string;
  onAssunto: (valor: string) => void;
  texto: string;
  onTexto: (valor: string) => void;
}) {
  const t = useT();

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="assunto">{t("Assunto do e-mail")}</Label>
        <Input
          id="assunto"
          value={assunto}
          onChange={(e) => onAssunto(e.target.value)}
          maxLength={150}
          placeholder={t("Escreva o assunto do e-mail: é ele que o cliente vê antes de abrir.")}
        />
        <p className="text-sm text-muted-foreground">
          {t("Até 150 caracteres: o cliente de e-mail corta o resto.")}
        </p>
      </div>
      <Textarea
        rows={12}
        value={texto}
        onChange={(e) => onTexto(e.target.value)}
        placeholder={t("Escreva o corpo do e-mail.")}
        aria-label={t("Corpo do e-mail (texto puro)")}
      />
      <PreviaComValores texto={texto} fonte="campanha" />
      <div className="space-y-1 text-sm text-muted-foreground">
        <div className="flex items-center gap-2">
          <p>{t("Você pode usar:")}</p>
          <SeletorDeVariavel fonte="campanha" onInserir={(token) => onTexto(`${texto}${token}`)} />
        </div>
        <p>
          {t('Para não depender do dado, ponha um texto de reserva: {{primeiro_nome|"aluno"}}.')}
        </p>
        <p>
          {t(
            "Quem não tiver o dado que a mensagem usa fica de fora, com o motivo na lista — mensagem com buraco não sai.",
          )}
        </p>
      </div>
    </>
  );
}
