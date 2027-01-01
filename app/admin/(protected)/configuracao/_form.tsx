"use client";

import Link from "next/link";

import { CampoEditavel, Origem } from "@/components/admin/CampoDaInstalacao";
import { AbasNaUrl } from "@/components/ui/abas-na-url";
import { Button } from "@/components/ui/button";
import { GrupoDeAjustes, LinhaDeAjuste } from "@/components/ui/linha-de-ajuste";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { MotivoDeDiagnostico } from "@/lib/instalacao/catalogo";

import type { LinhaDaTela } from "./page";

export interface GrupoDaTela {
  grupo: string;
  titulo: string;
  resumo: string;
  linhas: LinhaDaTela[];
  /**
   * Para onde foi o que NÃO está aqui. Quem procura o envio de e-mail neste grupo
   * precisa achar a porta, senão conclui que a opção sumiu (DEC-009).
   */
  ponteiro?: { href: string; rotulo: string; texto: string; botao: string };
}

export interface AbaDeConfiguracao {
  id: string;
  rotulo: string;
  grupos: GrupoDaTela[];
}

const MOTIVO_CURTO: Record<MotivoDeDiagnostico, string> = {
  de_partida: "Necessária para o sistema ligar",
  chave_mestra: "É a chave que protege as outras",
  gravada_na_montagem: "Gravada quando o programa foi montado",
  pareada_com_conteiner: "Tem um par em outro programa do servidor",
  lida_no_boot_de_outro_processo: "Lida por outro programa ao ligar",
};

/** Valor que só o servidor troca: a linha diz onde e por quê, sem campo que aceitaria e não faria nada. */
function CampoDeDiagnostico({ linha, idioma }: { linha: LinhaDaTela; idioma: Idioma }) {
  const t = (s: string) => traduzir(s, idioma);
  const { definicao, estado } = linha;

  return (
    <LinhaDeAjuste
      rotulo={t(definicao.rotulo)}
      estado={<Origem fonte={estado.fonte} idioma={idioma} />}
      descricao={t(definicao.explicacao)}
      controle={
        estado.configurado && definicao.natureza === "segredo" ? (
          <span className="font-mono text-sm text-text-muted">••••{estado.last4 ?? ""}</span>
        ) : null
      }
    >
      {definicao.comoTrocar ? (
        <details className="text-sm text-text-muted">
          {/* `py-1.5`: sem ele o alvo de toque fica abaixo de 24px no celular (medido no e2e). */}
          <summary className="w-fit cursor-pointer rounded-sm py-1.5 text-accent hover:underline">
            {definicao.motivo ? t(MOTIVO_CURTO[definicao.motivo]) : t("Não se troca por aqui")}
          </summary>
          <p className="max-w-3xl">{t(definicao.comoTrocar)}</p>
        </details>
      ) : null}
    </LinhaDeAjuste>
  );
}

function Grupo({ g, idioma }: { g: GrupoDaTela; idioma: Idioma }) {
  const t = (s: string) => traduzir(s, idioma);
  return (
    <GrupoDeAjustes titulo={t(g.titulo)} descricao={t(g.resumo)}>
      {g.linhas.map((linha) =>
        linha.definicao.controle === "edita" ? (
          <CampoEditavel key={linha.definicao.chave} linha={linha} idioma={idioma} />
        ) : (
          <CampoDeDiagnostico key={linha.definicao.chave} linha={linha} idioma={idioma} />
        ),
      )}
      {g.ponteiro ? (
        <LinhaDeAjuste
          rotulo={t(g.ponteiro.rotulo)}
          descricao={t(g.ponteiro.texto)}
          controle={
            <Button asChild size="sm" variant="outline">
              <Link href={g.ponteiro.href} data-testid={`ponteiro-${g.grupo}`}>
                {t(g.ponteiro.botao)}
              </Link>
            </Button>
          }
        />
      ) : null}
    </GrupoDeAjustes>
  );
}

export function PainelDeConfiguracao({
  abas,
  idioma,
}: {
  abas: AbaDeConfiguracao[];
  idioma: Idioma;
}) {
  const t = (s: string) => traduzir(s, idioma);
  return (
    <AbasNaUrl
      rotulo={t("Configuração da instalação")}
      abas={abas.map((aba) => ({
        id: aba.id,
        rotulo: t(aba.rotulo),
        painel: aba.grupos.map((g) => <Grupo key={g.grupo} g={g} idioma={idioma} />),
      }))}
    />
  );
}
