"use client";

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/hooks/i18n/useT";
import { useAtualizacaoAgendada } from "@/hooks/system/useAtualizacaoAgendada";
import { useHorarioLocal } from "@/hooks/system/useHorarioLocal";

/** O início do último aviso que este navegador já mostrou nesta sessão. */
export const CHAVE_DO_MODAL_VISTO = "atualizacao-agendada-modal-visto";

function lerVisto(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(CHAVE_DO_MODAL_VISTO);
  } catch {
    return null;
  }
}

function gravarVisto(inicio: string) {
  try {
    window.sessionStorage.setItem(CHAVE_DO_MODAL_VISTO, inicio);
  } catch {
    // Sem sessionStorage o aviso volta na próxima abertura — o lado seguro: o
    // aviso importa mais que a preferência de não ser lembrado.
  }
}

/**
 * O primeiro aviso de uma atualização agendada: só na ENTRADA, uma vez por sessão,
 * por horário.
 *
 * "Na entrada" é a primeira resposta bem-sucedida do aviso depois que a página
 * montou (o login ou um recarregamento). Se o aviso já estava ali, o modal abre
 * para aquele `inicio_previsto`. Se ele só aparece depois — o admin agendou no meio
 * do uso, ou o horário foi trocado —, o modal NÃO interrompe o trabalho: fica só a
 * faixa, e o modal vem na próxima carga de página.
 *
 * Guarda em `sessionStorage` o `inicio_previsto` que a pessoa já viu; o MESMO
 * horário não reabre. Só na fase `agendada` — quando a atualização já está
 * começando, a faixa basta. Sessão de suporte e impersonação ficam de fora: quem
 * está ali atende o cliente de outra pessoa e não é o público do aviso.
 *
 * Se o cadastro de MFA estava pendente na primeira renderização (`mfaPendente`),
 * o modal não abre durante toda a vida da página.
 *
 * Erro de refetch ou rede parada não fecham o modal: `data` guarda a última
 * resposta boa. Marca como visto ao FECHAR, não ao abrir: recarregar a página com
 * o modal aberto o mostra de novo, que é o erro tolerável (o oposto perderia o aviso).
 */
export function AtualizacaoAgendadaModal({
  suporte,
  mfaPendente = false,
}: {
  suporte: boolean;
  mfaPendente?: boolean;
}) {
  const t = useT();
  // Quem entrou com o cadastro obrigatório de MFA por fazer não recebe o modal
  // nesta página: a decisão trava no primeiro render. Ao confirmar o cadastro, a
  // Server Action revalida o layout e `mfaPendente` vira `false`; sem a trava, o
  // modal abriria por cima dos códigos de recuperação. A faixa segue avisando e o
  // modal pode vir na próxima carga de página.
  const [travadoPeloMfa] = useState(() => mfaPendente);
  const horario = useHorarioLocal();
  const { data } = useAtualizacaoAgendada();
  // O componente só desenha depois que a consulta chega (no navegador), então a
  // leitura do storage na montagem não cria diferença de hidratação.
  const [visto, setVisto] = useState<string | null>(lerVisto);
  // O início do aviso da PRIMEIRA resposta (`null` = ela veio sem aviso); `undefined`
  // enquanto nenhuma resposta chegou.
  const [daEntrada, setDaEntrada] = useState<string | null | undefined>(undefined);
  if (data && daEntrada === undefined) setDaEntrada(data.aviso?.inicio_previsto ?? null);
  const entendi = useRef<HTMLButtonElement>(null);
  const aviso = data?.aviso ?? null;
  const quando = horario(aviso?.inicio_previsto);

  if (!aviso || suporte || travadoPeloMfa) return null;
  if (aviso.fase !== "agendada" || !quando) return null;
  if (daEntrada !== aviso.inicio_previsto) return null;
  const aberto = visto !== aviso.inicio_previsto;
  const texto = t(
    "Atualização do sistema agendada para {quando}, com previsão de 15 a 30 minutos para retorno.",
  ).replace("{quando}", () => quando);

  const dispensar = () => {
    gravarVisto(aviso.inicio_previsto);
    setVisto(aviso.inicio_previsto);
  };

  return (
    <Dialog open={aberto} onOpenChange={(abrir) => !abrir && dispensar()}>
      <DialogContent
        onOpenAutoFocus={(evento) => {
          // O foco vai para o único botão de ação, e não para o "X" do canto.
          evento.preventDefault();
          entendi.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("Aviso de manutenção")}</DialogTitle>
          <DialogDescription>{texto}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button ref={entendi} onClick={dispensar}>
            {t("Entendi")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
