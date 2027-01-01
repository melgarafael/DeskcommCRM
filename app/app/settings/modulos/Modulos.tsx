"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { definirModuloDaEmpresa } from "@/app/actions/settings/definir-modulo-da-empresa";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import type { CapacidadeDeModuloDeTabela } from "@/lib/organizacao/capacidades";

export type ModuloDestaEmpresa = {
  capacidade: CapacidadeDeModuloDeTabela;
  /** `true` = a empresa usa; `false` = desligou explicitamente. */
  ativa: boolean;
};

/**
 * Módulo que a empresa liga NA TELA DELE, não aqui: a hotelaria nasce desligada
 * (só `settings.hotelaria.ativa = true` liga) e ligar exige cadastrar o hotel e
 * conferir o tradutor. A mesa mostra o estado e leva à tela própria — um
 * segundo interruptor aqui seria uma segunda porta de escrita na mesma chave,
 * sem a auditoria e o funil que `/api/v1/hotelaria/configuracao` grava.
 */
export type ModuloComTelaPropria = {
  modulo: "hotelaria" | "trabalhadores";
  ativa: boolean;
};

/**
 * O rótulo da TELA — o nome do produto, não o slug do módulo.
 *
 * ⚠️ O literal fica em CADA ramo. Um mapa `capacidade → string` chamado por
 * `t(ROTULO[capacidade])` é chave montada em runtime: `traduzir()` não acha a
 * entrada no dicionário e o espanhol cai no português. O gate
 * `tests/unit/i18n-espanhol-cobre-a-tela.test.ts` recusa exatamente isso.
 */
function rotuloDaCapacidade(capacidade: CapacidadeDeModuloDeTabela, t: (texto: string) => string) {
  switch (capacidade) {
    case "honorarios":
      return t("Honorários");
    case "comandas":
      return t("Comandas");
    case "servicos":
      return t("Serviços");
  }
}

/**
 * A MESA DE INTERRUPTORES DA EMPRESA (#5178).
 *
 * Cada linha é um módulo que a INSTALAÇÃO tem; o switch é a decisão da EMPRESA.
 * Desligar não apaga nada: some do menu, a tela e as rotas respondem 404 e as
 * ferramentas do agente deixam de responder — e religar devolve tudo, porque as
 * tabelas do módulo nunca saíram do lugar (o LGPD do titular continua
 * alcançando os dados, #1902).
 *
 * A gravação é otimista como no bloco de módulos por empresa de
 * `/admin/sistema`: o switch anda no clique e volta no erro, com o motivo.
 */
export function Modulos({
  instalados,
  comTelaPropria = [],
}: {
  instalados: readonly ModuloDestaEmpresa[];
  comTelaPropria?: readonly ModuloComTelaPropria[];
}) {
  const t = useT();
  const router = useRouter();
  const [estados, setEstados] = useState<ReadonlyMap<CapacidadeDeModuloDeTabela, boolean>>(
    () => new Map(instalados.map((m) => [m.capacidade, m.ativa])),
  );
  const [salvando, setSalvando] = useState<CapacidadeDeModuloDeTabela | null>(null);
  const [, startTransition] = useTransition();

  function trocar(capacidade: CapacidadeDeModuloDeTabela, ativa: boolean) {
    const anterior = estados.get(capacidade) ?? true;
    setSalvando(capacidade);
    setEstados((atual) => new Map(atual).set(capacidade, ativa));
    startTransition(async () => {
      const resultado = await definirModuloDaEmpresa({ capacidade, ativa });
      setSalvando(null);
      if (!resultado.ok) {
        setEstados((atual) => new Map(atual).set(capacidade, anterior));
        toast.error(
          resultado.error === "modulo_nao_instalado"
            ? t("Este módulo não está instalado nesta instalação.")
            : t("Não foi possível salvar a configuração."),
        );
        return;
      }
      router.refresh();
      toast.success(t("Configuração salva."));
    });
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <h1 className="text-xl font-semibold">{t("Módulos desta empresa")}</h1>
      <p className="text-sm text-text-muted">
        {t(
          "O que a instalação tem, esta empresa pode desligar. Módulo que a instalação não tem não aparece aqui.",
        )}
      </p>
      {instalados.length === 0 && comTelaPropria.length === 0 ? (
        <Card className="p-6">
          <p className="text-sm text-text-muted">
            {t("Nenhum módulo desta lista está instalado nesta instalação.")}
          </p>
        </Card>
      ) : instalados.length === 0 ? null : (
        <Card className="divide-y divide-border">
          {instalados.map(({ capacidade }) => {
            const ativa = estados.get(capacidade) ?? true;
            return (
              <div key={capacidade} className="flex flex-wrap items-center justify-between gap-4 p-6">
                <div className="space-y-1">
                  <label htmlFor={`modulo-${capacidade}`} className="block font-medium">
                    {rotuloDaCapacidade(capacidade, t)}
                  </label>
                  <p className="text-sm text-text-muted">
                    {t(
                      "Desligar esconde a tela e as rotas desta empresa sem apagar nada; religar devolve tudo.",
                    )}
                  </p>
                </div>
                <Switch
                  id={`modulo-${capacidade}`}
                  checked={ativa}
                  disabled={salvando === capacidade}
                  onCheckedChange={(novo) => trocar(capacidade, novo)}
                />
              </div>
            );
          })}
        </Card>
      )}
      {comTelaPropria.length > 0 && (
        <Card className="divide-y divide-border">
          {comTelaPropria.map(({ modulo, ativa }) => (
            <div
              key={modulo}
              data-testid={`modulo-com-tela-propria-${modulo}`}
              className="flex flex-wrap items-center justify-between gap-4 p-6"
            >
              <div className="space-y-1">
                <p className="font-medium">{modulo === "hotelaria" ? t("Hotelaria") : t("Trabalhadores de IA")}</p>
                <p className="text-sm text-text-muted">
                  {ativa ? t("Ligada nesta empresa.") : t("Desligada nesta empresa.")}{" "}
                  {modulo === "hotelaria"
                    ? t("Liga e desliga na tela da hotelaria, onde também se cadastra o hotel.")
                    : t("Liga e desliga na tela dela, onde também se conecta a conta.")}
                </p>
              </div>
              <Link href={`/app/settings/${modulo}`} className="text-sm font-medium text-primary underline">
                {modulo === "hotelaria" ? t("Abrir a configuração da hotelaria") : t("Abrir a configuração dos trabalhadores")}
              </Link>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
