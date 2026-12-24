"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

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
import { useAtualizacaoAgendada } from "@/hooks/system/useAtualizacaoAgendada";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { destinosDaInterface } from "@/lib/navigation/interface";
import {
  linhaDeBaseAGravar,
  type NovidadesParaMostrar,
  selecionarNovidades,
} from "@/lib/novidades/selecionar";
import type { ArquivoDeNovidades } from "@/lib/novidades/tipos";

/** A chave do "já vi": uma por pessoa, porque o navegador pode ser de mais de uma. */
export const chaveDasNovidadesVistas = (userId: string): string => `novidades-vistas:${userId}`;

/** Chave descartável: só prova, uma vez por carga, que o armazenamento aceita gravação. */
const CHAVE_DO_TESTE_DE_GRAVACAO = "novidades-teste-de-gravacao";

/** Quanto o modal espera por uma tela livre; depois disso desiste nesta carga de página. */
export const TETO_DA_ESPERA_MS = 30_000;

/**
 * Diálogo aberto, de qualquer tipo. Quais deles SEGURAM o modal é decidido por
 * `ehModal`: o `DialogContent` do Radix não põe `aria-modal`, e o `Popover` do
 * mesmo Radix também tem `role="dialog"`.
 */
const DIALOGOS_ABERTOS =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';
/** Todo conteúdo posicionado do Radix (Popover, Select, Dropdown…) mora dentro deste invólucro. */
const INVOLUCRO_DE_POPPER = "[data-radix-popper-content-wrapper]";

/**
 * Um diálogo MODAL: o `alertdialog`, o que declara `aria-modal="true"` e o
 * `Dialog` do Radix (que não declara, mas também não mora num invólucro de
 * popper). O `Popover` aberto tem `role="dialog"` e NÃO trava a tela: segurar o
 * modal por causa dele adiaria a novidade para sempre.
 */
function ehModal(el: Element): boolean {
  if (el.getAttribute("role") === "alertdialog") return true;
  const declarado = el.getAttribute("aria-modal");
  if (declarado === "true") return true;
  if (declarado === "false") return false;
  return el.closest(INVOLUCRO_DE_POPPER) === null;
}

function haDialogoModalAberto(): boolean {
  return Array.from(document.querySelectorAll(DIALOGOS_ABERTOS)).some(ehModal);
}

/** `subscribe` de quem nunca muda: o snapshot é fixo pela carga da página. */
const nuncaMuda = (): (() => void) => () => {};

/** O que o navegador guardou, lido UMA vez por carga de página. */
type Carga =
  | { estado: "pendente" }
  | { estado: "sem-armazenamento" }
  | { estado: "pronta"; vista: string | null };

/** Snapshot do servidor (e da hidratação): o navegador ainda não foi consultado. */
const PENDENTE: Carga = { estado: "pendente" };
const SEM_ARMAZENAMENTO: Carga = { estado: "sem-armazenamento" };

/**
 * O "já vi", memoizado: a decisão é UMA por carga. Refazer a conta
 * depois seria um defeito: o "já vi" gravado ao abrir faria a segunda leitura
 * devolver nada, e o modal sumiria da frente de quem está lendo. Só o "já vi"
 * é fixo: a seleção reage na hora ao idioma e ao menu (`useMemo` abaixo).
 *
 * `habilitada` é falsa em sessão de suporte e diante do cadastro de MFA: nesses
 * casos o armazenamento nem é tocado.
 *
 * Armazenamento que não lê ou não grava vale como "sem como lembrar": melhor
 * não abrir do que abrir a cada carga.
 */
class CargaDaPagina {
  private memo: Carga | null = null;
  /** A pessoa fechou o aviso nesta carga: um componente remontado não o reabre. */
  private fechadaNestaCarga = false;
  foiFechada = (): boolean => this.fechadaNestaCarga;
  marcarFechada = (): void => {
    this.fechadaNestaCarga = true;
  };

  constructor(
    private readonly userId: string,
    private readonly habilitada: boolean,
  ) {}

  private ler(): Carga {
    if (!this.habilitada) return SEM_ARMAZENAMENTO;
    const chave = chaveDasNovidadesVistas(this.userId);
    try {
      const vista = window.localStorage.getItem(chave);
      // Prova que dá para gravar (a gravação de verdade vem ao abrir) numa chave
      // só de teste, sem tocar o "já vi" guardado.
      window.localStorage.setItem(CHAVE_DO_TESTE_DE_GRAVACAO, "1");
      window.localStorage.removeItem(CHAVE_DO_TESTE_DE_GRAVACAO);
      return { estado: "pronta", vista };
    } catch {
      return SEM_ARMAZENAMENTO;
    }
  }

  // Funções de seta: o React as recebe soltas, sem `this`.
  getSnapshot = (): Carga => (this.memo ??= this.ler());
  getServerSnapshot = (): Carga => PENDENTE;
}

/**
 * Registro no escopo do módulo: no navegador, recarregar o documento zera o módulo, então o
 * registro dura exatamente uma carga de página, que é a vida da decisão. Quem
 * obtém um store só cria e guarda o objeto (nada do navegador é lido aqui); as
 * leituras ficam em `getSnapshot` e `subscribe`, que rodam só no cliente.
 */
const cargasPorPessoa = new Map<string, CargaDaPagina>();

function cargaDaPagina(userId: string, habilitada: boolean): CargaDaPagina {
  // No servidor (SSR) nada é guardado: um store novo por chamada não acumula
  // entradas no processo Node, que vive muito além de uma carga de página.
  if (typeof window === "undefined") return new CargaDaPagina(userId, habilitada);
  let carga = cargasPorPessoa.get(userId);
  if (!carga) {
    // `habilitada` vale como estava na primeira renderização: a decisão é uma por carga.
    carga = new CargaDaPagina(userId, habilitada);
    cargasPorPessoa.set(userId, carga);
  }
  return carga;
}

type Ocupacao = "ocupada" | "liberada" | "desistiu";

/**
 * A espera por uma tela livre. Outro diálogo modal aberto (o do agendador, uma
 * confirmação) ganha a vez: dois modais empilhados roubariam o foco um do outro.
 *
 * A tela só é olhada num quadro de animação pedido pelo `subscribe`, nunca durante
 * a renderização: a resposta do aviso de atualização faz o modal do agendador
 * renderizar no mesmo lote que este, e o portal do Radix só monta no re-render
 * seguinte ao layout effect. Quem olhasse o DOM renderizando veria a tela livre e
 * empilharia os dois.
 *
 * Tela livre nesse quadro libera sem criar observador; ocupada, o
 * `MutationObserver` existe só enquanto há o que esperar, e se desliga ao liberar,
 * ao desmontar e ao estourar o teto de 30 s. As checagens
 * são agrupadas por quadro de animação: um diálogo que anima dispara dezenas de
 * mutações. `childList` só no `body` (os portais do Radix são filhos diretos
 * dele); só `data-state` é observado nos atributos.
 *
 * O snapshot é uma TRAVA que só anda para frente: liberada uma vez, fica
 * liberada, e depois do teto fica desistida. Sem isso, um diálogo que abrisse
 * por cima do modal já aberto o fecharia, e ele reabriria ao fechar o outro.
 */
class EsperaPorTelaLivre {
  private liberada = false;
  private desistiu = false;
  private limite: number | null = null;

  reiniciar(): void {
    this.liberada = false;
    this.desistiu = false;
    this.limite = null;
  }

  private avaliar(): void {
    if (!this.liberada && !this.desistiu && !haDialogoModalAberto()) this.liberada = true;
  }

  getSnapshot = (): Ocupacao =>
    this.liberada ? "liberada" : this.desistiu ? "desistiu" : "ocupada";

  getServerSnapshot = (): Ocupacao => "ocupada";

  subscribe = (avisar: () => void): (() => void) => {
    if (this.liberada || this.desistiu) return () => {};

    let quadro: number | null = null;
    let teto: number | null = null;
    let observador: MutationObserver | null = null;

    const encerrar = () => {
      observador?.disconnect();
      if (teto !== null) window.clearTimeout(teto);
      if (quadro !== null) window.cancelAnimationFrame(quadro);
      quadro = null;
    };

    const observar = () => {
      // O prazo é contado da primeira espera, e não de cada nova assinatura.
      this.limite ??= Date.now() + TETO_DA_ESPERA_MS;
      observador = new MutationObserver(() => {
        if (quadro !== null) return;
        quadro = window.requestAnimationFrame(() => {
          quadro = null;
          this.avaliar();
          if (this.liberada) encerrar();
          avisar();
        });
      });
      teto = window.setTimeout(
        () => {
          this.desistiu = true;
          encerrar();
          avisar();
        },
        Math.max(0, this.limite - Date.now()),
      );

      observador.observe(document.body, { childList: true });
      observador.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-state"],
        subtree: true,
      });
    };

    quadro = window.requestAnimationFrame(() => {
      quadro = null;
      this.avaliar();
      if (this.liberada) avisar();
      else observar();
    });
    return encerrar;
  };
}

const espera = new EsperaPorTelaLivre();

/** Só para teste: esquece o que a carga de página decidiu, como um recarregamento faria. */
export function __zerarRegistroDasNovidadesParaTeste(): void {
  cargasPorPessoa.clear();
  espera.reiniciar();
}

/** Clique simples: sem ctrl, meta, shift ou alt, e só o botão principal. */
const cliqueSemModificador = (e: React.MouseEvent): boolean =>
  e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;

/**
 * O que mudou depois da atualização, mostrado UMA vez a cada pessoa.
 *
 * A decisão de quem vê o quê é de `selecionarNovidades`; aqui ficam só as três
 * coisas que dependem do navegador:
 *
 * 1. O "já vi" é gravado AO ABRIR, não ao fechar. Gravar ao fechar faz o modal
 *    voltar a cada recarga de quem navegou direto pelo link, sem clicar em
 *    "Entendi", e é exatamente quem mais vê a tela de novo.
 * 2. Só abre com a tela livre. Outro diálogo modal aberto ganha a vez; o
 *    `useSyncExternalStore` da espera reavalia quando ele fecha. A espera só
 *    começa depois que o aviso de atualização agendada respondeu (ou falhou, ou a
 *    rede parou): o modal dele chega com essa resposta e tem a precedência. A
 *    consulta é a mesma da faixa (`useAtualizacaoAgendada`), sem requisição nova.
 * 3. Não abre diante do cadastro obrigatório de MFA: a pessoa ainda não entrou.
 *    O `cadastroDeMfaPendente` é TRAVADO na primeira renderização, porque a Server
 *    Action do cadastro revalida a rota e o servidor passa a dizer "já
 *    cadastrado" no meio do fluxo — sem a trava o modal abriria por cima da
 *    tela de códigos de recuperação.
 *
 * Sem registro e sem nada a mostrar (instalação nova, versão sem novidades), a
 * versão instalada é gravada EM SILÊNCIO, sem esperar tela livre: é a linha de
 * base que faz a próxima atualização aparecer. Suporte, MFA pendente,
 * armazenamento indisponível e versão que não é `X.Y.Z` não gravam nada.
 *
 * Sem `setState` em efeito: o "já vi" vem de um store externo
 * memoizado por carga, a seleção é um `useMemo`, a espera é outro store, e o
 * único efeito só grava o "já vi" (ou a linha de base). `fechou` muda só por ação da pessoa e fica
 * guardado no store da carga, para um remonte não reabrir o aviso.
 *
 * Quem monta decide o resto: em impersonação e em sessão de suporte ele nem é
 * montado (quem está olhando é a equipe, e gravar "visto" por outra pessoa seria
 * apagar a novidade dela).
 */
export function NovidadesModal({
  arquivo,
  versaoInstalada,
  cadastroDeMfaPendente,
  empresaConfiguradaEm,
}: {
  arquivo: ArquivoDeNovidades;
  versaoInstalada: string | null | undefined;
  cadastroDeMfaPendente: boolean;
  /** `organizations.onboarded_at` (ISO) da organização ativa, ou `null`. */
  empresaConfiguradaEm: string | null;
}) {
  const t = useT();
  const idioma = useIdioma();
  const { user, activeOrg } = useAuth();
  const { isPending, fetchStatus } = useAtualizacaoAgendada();
  // Erro conta como resposta; rede parada não segura o modal para sempre.
  const avisoRespondido = !isPending || fetchStatus === "paused";
  const [mfaPendente] = useState(() => cadastroDeMfaPendente);
  // Arquivo vazio também lê o armazenamento: é aí que a linha de base é gravada.
  const carga = cargaDaPagina(user.id, !cadastroDeMfaPendente && !user.support);
  // O fechamento vale pela carga inteira (fica no store do módulo): remontar o
  // componente sem recarregar o documento não devolve o aviso.
  const [fechou, setFechou] = useState(carga.foiFechada);
  const fechar = () => {
    carga.marcarFechada();
    setFechou(true);
  };

  const leitura = useSyncExternalStore(nuncaMuda, carga.getSnapshot, carga.getServerSnapshot);

  const ehAdminDaPlataforma = user.is_platform_admin && !user.support;
  const interfaceDaOrg = activeOrg?.interface_settings;
  const papel = activeOrg?.role ?? null;
  const modulos = activeOrg?.modulos_ligados;
  const capacidades = activeOrg?.capacidades_ligadas;
  const destinos = useMemo(
    () =>
      destinosDaInterface(
        interfaceDaOrg,
        ehAdminDaPlataforma,
        papel,
        modulos ?? [],
        capacidades ?? [],
      ),
    [interfaceDaOrg, ehAdminDaPlataforma, papel, modulos, capacidades],
  );

  const semSuporte = !user.support;
  const selecao = useMemo<NovidadesParaMostrar | null>(() => {
    if (leitura.estado !== "pronta" || mfaPendente || !semSuporte) return null;
    return selecionarNovidades({
      arquivo,
      versaoInstalada,
      vistaAte: leitura.vista,
      empresaConfiguradaEm,
      idioma,
      destinos,
    });
  }, [
    leitura,
    mfaPendente,
    semSuporte,
    arquivo,
    versaoInstalada,
    empresaConfiguradaEm,
    idioma,
    destinos,
  ]);

  // Só há o que esperar (e o observador só existe) quando há o que mostrar.
  // O aviso só segura o COMEÇO da espera (a assinatura): uma nova consulta depois de
  // um erro volta a ficar pendente, e não pode tirar o modal da frente de quem lê.
  const ocupacao = useSyncExternalStore(
    selecao && avisoRespondido ? espera.subscribe : nuncaMuda,
    // Sem o que mostrar, nem se consulta a tela: a trava não pode soltar à toa.
    selecao ? espera.getSnapshot : espera.getServerSnapshot,
    espera.getServerSnapshot,
  );
  const aberto = selecao !== null && ocupacao === "liberada" && !fechou;

  // Gravar ao ABRIR (e não ao fechar): ver o item 1 acima. Sem o que mostrar, grava
  // a linha de base, se for o caso.
  const linhaDeBase =
    leitura.estado === "pronta" && !mfaPendente && semSuporte
      ? linhaDeBaseAGravar({ versaoInstalada, vistaAte: leitura.vista, selecao })
      : null;
  const versaoAGravar = aberto ? (selecao?.versao ?? null) : linhaDeBase;
  useEffect(() => {
    if (versaoAGravar === null) return;
    try {
      window.localStorage.setItem(chaveDasNovidadesVistas(user.id), versaoAGravar);
    } catch {
      // A carga já provou que dá para gravar; se falhar agora, só se perde o "já vi".
    }
  }, [versaoAGravar, user.id]);

  if (!selecao) return null;

  return (
    <Dialog open={aberto} onOpenChange={(abrir) => !abrir && fechar()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Novidades")}</DialogTitle>
          <DialogDescription>{t("O que mudou na versão instalada.")}</DialogDescription>
        </DialogHeader>
        <ul className="grid gap-3">
          {selecao.itens.map((item) => (
            <li key={`${item.versao}:${item.tela}:${item.texto}`} className="grid gap-1 text-sm">
              <span>{item.texto}</span>
              <Link
                href={item.tela}
                onClick={(e) => {
                  // Ctrl/Cmd/Shift/Alt abrem a tela em outra aba ou janela: o modal
                  // fica onde está, porque quem clicou ainda está lendo.
                  if (cliqueSemModificador(e)) fechar();
                }}
                // `min-h-11 lg:min-h-0`: 44 px de alvo de toque no celular, como os campos.
                className="inline-flex min-h-11 w-fit items-center text-sm font-medium text-primary underline-offset-4 hover:underline lg:min-h-0"
              >
                {t("Abrir {tela}").replace("{tela}", () => t(item.rotulo))}
              </Link>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button onClick={fechar}>{t("Entendi")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
