"use client";

import { useT } from "@/hooks/i18n/useT";
import { Note } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { abrirRecados, useRecados, useRecusaVista } from "./dados";
import { ID_DO_ICONE_DE_RECADOS } from "./FaixaDeRecado";
import { GavetaDeRecados } from "./GavetaDeRecados";
import { chavesNaTela, ehCritico, pontoDoIcone } from "./regras";

/**
 * O ícone de recados do cabeçalho, e a gaveta que ele abre. Só é montado para
 * quem `recadosNoCabecalho` (servidor) disse que vê: montar e esconder faria o
 * navegador de quem atende pedir as rotas à toa.
 */
export function RecadosNoCabecalho() {
  const t = useT();
  const { data: painel } = useRecados();
  const recusaVista = useRecusaVista();

  const ponto = painel ? pontoDoIcone(painel, recusaVista) : null;
  const novos = painel?.recados.filter((r) => !r.visto) ?? [];
  const nome = novos.some(ehCritico)
    ? t("Aviso de segurança. Abrir recados.")
    : ponto === "erro"
      ? t("Um arquivo de recados foi recusado. Abrir recados.")
      : novos.length === 1
        ? t("1 recado novo. Abrir recados.")
        : novos.length > 1
          ? t("{n} recados novos. Abrir recados.").replace("{n}", () => String(novos.length))
          : t("Recados da equipe que mantém este sistema");

  // Desligou tudo agora há pouco (pela faixa de estreia, por um recado): o
  // ícone sai na hora, sem esperar o servidor refazer o cabeçalho — e volta
  // com o "Desfazer". A gaveta segue montada, no mesmo lugar da árvore, para
  // não perder o "Desfazer" que está aberto dentro dela.
  const chaves = painel ? chavesNaTela(painel.preferencias) : null;
  const tudoDesligado = chaves !== null && !chaves.avisos && !chaves.oportunidades;

  return (
    <>
      {!tudoDesligado && (
        <button
          id={ID_DO_ICONE_DE_RECADOS}
          type="button"
          aria-label={nome}
          title={t("Recados da equipe que mantém este sistema. Quem atende não vê.")}
          onClick={() =>
            // Sem o painel ainda (ou antes de a apresentação ter sido vista), a
            // primeira coisa que a pessoa lê é o que são os recados.
            abrirRecados(painel?.estreia.apresentacao_vista ? { tipo: "lista" } : { tipo: "apresentacao" })
          }
          // Abaixo de 360px não cabe: a porta que sobra é Configurações › Recados.
          className="relative inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-[359px]:hidden lg:h-9 lg:w-9"
        >
          <Note size={18} aria-hidden />
          {ponto && (
            <span
              aria-hidden
              data-ponto={ponto}
              className={cn(
                "absolute right-1.5 top-1.5 size-2.5 rounded-full ring-2 ring-background lg:size-2",
                ponto === "erro" && "bg-error",
                ponto === "cheio" && "bg-accent",
                // Vazado e não mais claro: a diferença não pode depender só de cor.
                ponto === "vazado" && "border-2 border-accent bg-background",
              )}
            />
          )}
        </button>
      )}
      <GavetaDeRecados />
    </>
  );
}
