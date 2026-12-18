"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { destinosDaInterface } from "@/lib/navigation/interface";
import { type NovidadesParaMostrar, selecionarNovidades } from "@/lib/novidades/selecionar";
import type { ArquivoDeNovidades } from "@/lib/novidades/tipos";

/** A chave do "já vi": uma por pessoa, porque o navegador pode ser de mais de uma. */
export const chaveDasNovidadesVistas = (userId: string): string => `novidades-vistas:${userId}`;

/** Qualquer diálogo aberto da aplicação, o do agendador inclusive. */
const DIALOGO_ABERTO =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

function haOutroDialogoAberto(): boolean {
  return document.querySelector(DIALOGO_ABERTO) !== null;
}

/**
 * O que mudou depois da atualização, mostrado UMA vez a cada pessoa.
 *
 * A decisão de quem vê o quê é de `selecionarNovidades`; aqui ficam só as três
 * coisas que dependem do navegador:
 *
 * 1. O "já vi" é gravado AO ABRIR, não ao fechar. Gravar ao fechar faz o modal
 *    voltar a cada recarga de quem navegou direto pelo link, sem clicar em
 *    "Entendi", e é exatamente quem mais vê a tela de novo.
 * 2. Só abre com a tela livre. Outro diálogo aberto (o do agendador, uma
 *    confirmação) ganha a vez; um `MutationObserver` reavalia quando ele fecha.
 *    Dois modais empilhados roubariam o foco um do outro.
 * 3. Não abre diante do cadastro obrigatório de MFA: a pessoa ainda não entrou.
 *    O `cadastroDeMfaPendente` é TRAVADO na primeira renderização, porque a Server
 *    Action do cadastro revalida a rota e o servidor passa a dizer "já
 *    cadastrado" no meio do fluxo — sem a trava o modal abriria por cima da
 *    tela de códigos de recuperação.
 *
 * Quem monta decide o resto: em impersonação e em sessão de suporte ele nem é
 * montado (quem está olhando é a equipe, e gravar "visto" por outra pessoa seria
 * apagar a novidade dela).
 */
export function NovidadesModal({
  arquivo,
  versaoInstalada,
  cadastroDeMfaPendente,
}: {
  arquivo: ArquivoDeNovidades;
  versaoInstalada: string | null | undefined;
  cadastroDeMfaPendente: boolean;
}) {
  const t = useT();
  const idioma = useIdioma();
  const { user, activeOrg } = useAuth();
  const [mfaPendente] = useState(() => cadastroDeMfaPendente);
  const [selecao, setSelecao] = useState<NovidadesParaMostrar | null>(null);
  const [aberto, setAberto] = useState(false);

  const destinos = destinosDaInterface(
    activeOrg?.interface_settings,
    user.is_platform_admin && !user.support,
    activeOrg?.role ?? null,
    activeOrg?.modulos_ligados ?? [],
    activeOrg?.capacidades_ligadas ?? [],
  );
  const jaDecidiu = useRef(false);
  // Abre no máximo uma vez por carga: fechar não pode devolver o modal.
  const jaAbriu = useRef(false);

  // Decide UMA vez, quando a página carrega. Refazer a conta depois seria um
  // defeito: o "já vi" gravado ao abrir faria a segunda leitura devolver nada, e
  // o modal sumiria da frente de quem está lendo. O que muda depois (o idioma, o
  // menu) vale na próxima carga.
  useEffect(() => {
    if (jaDecidiu.current || mfaPendente || user.support) return;
    jaDecidiu.current = true;
    let vista: string | null;
    try {
      vista = window.localStorage.getItem(chaveDasNovidadesVistas(user.id));
    } catch {
      return; // Armazenamento bloqueado: sem como lembrar, melhor não insistir.
    }
    setSelecao(
      selecionarNovidades({
        arquivo,
        versaoInstalada,
        vistaAte: vista,
        agora: new Date(),
        idioma,
        destinos,
      }),
    );
  }, [arquivo, versaoInstalada, user.id, user.support, mfaPendente, idioma, destinos]);

  useEffect(() => {
    if (!selecao || jaAbriu.current) return;

    const tentar = (): boolean => {
      if (haOutroDialogoAberto()) return false;
      try {
        window.localStorage.setItem(chaveDasNovidadesVistas(user.id), selecao.versao);
      } catch {
        return true; // Não dá para lembrar: não abre, e não fica tentando.
      }
      jaAbriu.current = true;
      setAberto(true);
      return true;
    };

    if (tentar()) return;
    const observador = new MutationObserver(() => {
      if (tentar()) observador.disconnect();
    });
    observador.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-state", "role"],
    });
    return () => observador.disconnect();
  }, [selecao, user.id]);

  if (!selecao) return null;

  return (
    <Dialog open={aberto} onOpenChange={setAberto}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Novidades")}</DialogTitle>
          <DialogDescription>
            {t("O que mudou na versão que acabou de ser instalada.")}
          </DialogDescription>
        </DialogHeader>
        <ul className="grid gap-3">
          {selecao.itens.map((item) => (
            <li key={`${item.tela}:${item.texto}`} className="grid gap-1 text-sm">
              <span>{item.texto}</span>
              <Link
                href={item.tela}
                onClick={() => setAberto(false)}
                // `min-h-11 lg:min-h-0`: 44 px de alvo de toque no celular, como os campos.
                className="inline-flex min-h-11 w-fit items-center text-sm font-medium text-primary underline-offset-4 hover:underline lg:min-h-0"
              >
                {t("Abrir {tela}").replace("{tela}", () => t(item.rotulo))}
              </Link>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button onClick={() => setAberto(false)}>{t("Entendi")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
