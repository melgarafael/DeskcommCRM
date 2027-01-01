"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { updateModuloDaEmpresa } from "@/app/actions/settings/updateModuloDaEmpresa";
import { Badge } from "@/components/ui/badge";
import { GrupoDeAjustes, LinhaDeAjuste } from "@/components/ui/linha-de-ajuste";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";
import type {
  EmpresaDosModulos,
  EstadoDoModuloNaEmpresa,
  ModuloNaEmpresa,
} from "@/lib/instalacao/modulos-por-empresa";

import { MODULOS_NA_TELA } from "./_form";

/** O valor do Select para "nenhuma empresa escolhida" — o Radix não aceita string vazia. */
const NENHUMA = "nenhuma";

/**
 * O BLOCO "POR EMPRESA" (#3868) — a exceção de UMA empresa sobre o módulo da
 * instalação.
 *
 * Três estados, e o do meio é o do produto até hoje:
 *
 *   - `Herda` (sem linha): a empresa segue o interruptor da instalação. Quem nunca
 *     mexer aqui não sente diferença — é o padrão;
 *   - `Ligado`: a empresa tem o módulo (se a instalação também tiver);
 *   - `Desligado`: a empresa não tem, mesmo com a instalação ligada. E NADA é
 *     apagado: os dados do módulo continuam lá e voltam ao religar.
 *
 * A instalação é TETO: módulo desligado na aba Módulos não se liga para
 * ninguém, e a linha explica isso em vez de oferecer um interruptor que não faz
 * nada (`bloqueadoPelaInstalacao`).
 *
 * A escolha salva no clique e volta no erro, como os cartões vizinhos — e o
 * registro de quem trocou fica na auditoria (`organization.modulo_updated`).
 */
export function FormularioDeModulosPorEmpresa({
  empresas,
  empresaId,
  modulos,
}: {
  /** `null` = a lista não pôde ser lida; o seletor fica travado em vez de mentir. */
  empresas: readonly EmpresaDosModulos[] | null;
  empresaId: string | null;
  /** `null` = nenhuma empresa escolhida, ou a leitura dela falhou. */
  modulos: readonly ModuloNaEmpresa[] | null;
}) {
  const t = useT();
  const router = useRouter();
  const [estados, setEstados] = useState<ReadonlyMap<string, EstadoDoModuloNaEmpresa>>(
    () => new Map((modulos ?? []).map((m) => [m.modulo, m.estado])),
  );
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, startTransition] = useTransition();
  const [trocandoDeEmpresa, startTroca] = useTransition();

  function trocarEmpresa(valor: string) {
    const alvo = valor === NENHUMA ? null : valor;
    startTroca(() => {
      router.push(
        alvo ? `/admin/sistema?aba=empresas&empresa=${alvo}` : "/admin/sistema?aba=empresas",
        { scroll: false },
      );
    });
  }

  function trocar(modulo: ModuloNaEmpresa["modulo"], valor: string) {
    if (!empresaId) return;
    const estado = valor as EstadoDoModuloNaEmpresa;
    const anterior = estados.get(modulo) ?? "herda";
    setErro(null);
    setEstados((atual) => new Map(atual).set(modulo, estado));
    startTransition(async () => {
      const r = await updateModuloDaEmpresa({ organizationId: empresaId, modulo, estado });
      if (!r.ok) {
        // Volta explícita: deixar a tela dizendo "ligado" com a gravação recusada
        // mostraria um módulo que a empresa não tem.
        setEstados((atual) => new Map(atual).set(modulo, anterior));
        setErro(
          t(
            ehRecusaDeEscrita(r.error)
              ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
              : r.error === "modulo_desligado_na_instalacao"
                ? "Este módulo está desligado nesta instalação. Ligue-o na aba Módulos antes de dar a alguma empresa."
                : r.error === "organizacao_inexistente"
                  ? "Esta empresa não existe mais. Recarregue a página."
                  : r.error === "modulo_ainda_nao_disponivel"
                    ? "Este módulo ainda não pode ser ligado nesta versão."
                    : "Não deu para salvar. Tente de novo em instantes.",
          ),
        );
      }
    });
  }

  return (
    <GrupoDeAjustes
      id="modulos-por-empresa"
      data-testid="modulos-por-empresa"
      titulo={t("Módulos por empresa")}
      descricao={t(
        "Tire um módulo de uma empresa sem mexer nas outras. Quem fica em “Herdar da instalação” acompanha a aba Módulos.",
      )}
      rodape={
        modulos !== null || erro ? (
          <>
            {erro && (
              <p className="text-error-fg" role="alert">
                {erro}
              </p>
            )}
            <p className="text-text-muted">
              {t(
                "Desligar tira o módulo do menu desta empresa, mas uma rotina interna ainda pode usá-lo. Cobrança dos seus clientes, login do Codex, Honorários e Comandas têm tela própria e não entram aqui.",
              )}
            </p>
          </>
        ) : null
      }
    >
      <LinhaDeAjuste
        controleLargo
        rotulo={t("Empresa")}
        htmlFor="empresa-dos-modulos"
        descricao={
          empresas === null ? (
            <p className="text-error-fg" role="alert">
              {t("Não deu para ler a lista de empresas agora. Recarregue a página em instantes.")}
            </p>
          ) : (
            t("Escolha a empresa para ver e mudar os módulos dela.")
          )
        }
        controle={
          <Select
            value={empresaId ?? NENHUMA}
            onValueChange={trocarEmpresa}
            disabled={trocandoDeEmpresa || empresas === null}
          >
            <SelectTrigger id="empresa-dos-modulos" className="sm:w-72" aria-label={t("Empresa")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NENHUMA}>{t("Escolha uma empresa")}</SelectItem>
              {(empresas ?? []).map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.ativa ? e.nome : `${e.nome} (${t("não está ativa")})`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />

      {empresaId !== null && modulos === null && (
        <p className="px-5 py-4 text-sm text-error-fg" role="alert">
          {t("Não deu para ler os módulos desta empresa agora. Recarregue a página em instantes.")}
        </p>
      )}

      {modulos !== null &&
        MODULOS_NA_TELA.map((linha) => {
          const m = modulos.find((x) => x.modulo === linha.modulo);
          if (!m) return null;
          const estado = estados.get(m.modulo) ?? m.estado;
          return (
            <LinhaDeAjuste
              key={m.modulo}
              controleLargo
              data-testid={`modulo-da-empresa-${m.modulo}`}
              rotulo={t(linha.rotulo)}
              htmlFor={`empresa-${m.modulo}`}
              estado={
                m.bloqueadoPelaInstalacao ? (
                  <Badge variant="neutral">{t("Desligado nesta instalação")}</Badge>
                ) : estado === "desligado" ? (
                  <Badge variant="warning">{t("Desligado para esta empresa")}</Badge>
                ) : null
              }
              descricao={
                m.bloqueadoPelaInstalacao
                  ? t("Para usar, ligue primeiro na aba Módulos.")
                  : estado === "desligado"
                    ? t("Nada foi apagado: os dados voltam quando você religar.")
                    : undefined
              }
              controle={
                <Select
                  value={estado}
                  onValueChange={(valor) => trocar(m.modulo, valor)}
                  disabled={pendente || m.bloqueadoPelaInstalacao}
                >
                  <SelectTrigger
                    id={`empresa-${m.modulo}`}
                    className="sm:w-56"
                    aria-label={t(linha.rotulo)}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="herda">{t("Herdar da instalação")}</SelectItem>
                    <SelectItem value="ligado">{t("Ligado")}</SelectItem>
                    <SelectItem value="desligado">{t("Desligado")}</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
          );
        })}
    </GrupoDeAjustes>
  );
}
