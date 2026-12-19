"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { atualizarVistaDaEmpresa } from "@/app/actions/settings/atualizarInterfaceDaEmpresa";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";
import {
  SECOES_DA_FICHA,
  lerVistaDaEmpresa,
  type SecaoDaFicha,
  type Vista,
} from "@/lib/inbox/vista";
import { lerInterface } from "@/lib/navigation/interface";

/** O nome de cada seção da ficha, como a pessoa a vê (chave = texto em português). */
const NOME_DA_SECAO: Record<SecaoDaFicha, string> = {
  negocio: "Negócio e plano",
  notas: "Notas",
  tarefas: "Tarefas",
  etiquetas: "Etiquetas do bot",
  contato: "Contato e anúncio",
  automacao: "Automação",
  historico: "Histórico e acervo",
};

/**
 * A vista simples/completa do Inbox, por EMPRESA (fork). Define com qual vista
 * cada pessoa começa e quais seções da ficha a vista simples também mostra. É o
 * caminho de volta de tudo que a vista simples esconde: nada se perde, só se
 * religa aqui. Cada pessoa ainda escolhe a sua pelo interruptor do Inbox.
 */
export function VistaDaEmpresaForm({ initial }: { initial: unknown }) {
  const t = useT();
  const inicial = lerVistaDaEmpresa(lerInterface(initial).settings.vistaDoInbox);
  const [padrao, setPadrao] = useState<Vista>(inicial.padrao);
  const [mostra, setMostra] = useState<SecaoDaFicha[]>(inicial.simplesMostra);
  const [internas, setInternas] = useState(inicial.etiquetasInternas.join(", "));
  const [isPending, startTransition] = useTransition();

  function alternar(secao: SecaoDaFicha, ligada: boolean) {
    setMostra((atual) => (ligada ? [...atual, secao] : atual.filter((s) => s !== secao)));
  }

  function salvar() {
    startTransition(async () => {
      const r = await atualizarVistaDaEmpresa({
        padrao,
        simplesMostra: mostra,
        etiquetasInternas: internas
          .split(",")
          .map((e) => e.trim())
          .filter(Boolean),
      });
      if (r.ok) {
        toast.success(t("Vista do Inbox salva."));
        return;
      }
      if (r.error === "mfa_required") return irAoDesafioDeMfa();
      toast.error(t("Não foi possível salvar a vista do Inbox."));
    });
  }

  return (
    <Card className="space-y-4 p-4">
      <h2 className="text-base font-medium">{t("Vista do Inbox")}</h2>
      <p className="text-sm text-muted-foreground">
        {t(
          "A vista simples mostra menos de cada vez; a completa mostra tudo. Nenhuma função some: o que a simples esconde se alcança trocando de vista ou ligando aqui.",
        )}
      </p>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t("Vista com que cada pessoa começa")}</legend>
        {(["simples", "completa"] as const).map((v) => (
          <label key={v} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="radio" name="vista-padrao" checked={padrao === v} onChange={() => setPadrao(v)} />
            {v === "simples" ? t("Vista simples") : t("Vista completa")}
          </label>
        ))}
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t("Seções da ficha que a vista simples mostra")}</legend>
        {SECOES_DA_FICHA.map((s) => (
          <label key={s} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={mostra.includes(s)}
              onChange={(e) => alternar(s, e.target.checked)}
            />
            {t(NOME_DA_SECAO[s])}
          </label>
        ))}
      </fieldset>
      <label className="block space-y-1 text-sm">
        <span className="font-medium">{t("Etiquetas internas do bot (ficam fora das listas na vista simples)")}</span>
        <input
          type="text"
          value={internas}
          onChange={(e) => setInternas(e.target.value)}
          className="min-h-11 w-full rounded-md border border-border-control bg-background px-3"
        />
        <span className="block text-muted-foreground">
          {t("Separe por vírgula. Termine com * para valer por prefixo: bc-* esconde bc-saludo-enviado.")}
        </span>
      </label>
      <Button type="button" size="sm" disabled={isPending} onClick={salvar}>
        {t("Salvar vista do Inbox")}
      </Button>
    </Card>
  );
}
