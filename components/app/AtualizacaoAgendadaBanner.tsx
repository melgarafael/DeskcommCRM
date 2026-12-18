"use client";

import { Wrench } from "lucide-react";

import { useAtualizacaoAgendada } from "@/hooks/system/useAtualizacaoAgendada";
import { useHorarioLocal } from "@/hooks/system/useHorarioLocal";
import { useRelogio } from "@/hooks/system/useRelogio";
import { useT } from "@/hooks/i18n/useT";
import { AvisoFechavel } from "@/components/ui/AvisoFechavel";

/** Faltando mais que isto para o início, a faixa ainda diz o horário; depois, "em instantes". */
const MARGEM_PARA_DIZER_O_HORARIO_MS = 10 * 60 * 1000;

/**
 * A faixa do topo enquanto há uma atualização do sistema agendada ou começando.
 *
 * O dono da instalação marca o horário em Configurações › Atualização; daí em
 * diante TODO usuário logado, de qualquer organização, vê esta faixa até a
 * atualização terminar (o servidor devolve `aviso: null` quando o run fecha). O
 * modal (`AtualizacaoAgendadaModal`) é o primeiro aviso; a faixa é o que fica.
 *
 * Fechável por sessão, e a versão da dispensa é `fase + início`: trocar o horário
 * ou passar de "agendada" para "em andamento" faz a faixa voltar, porque aí o
 * aviso é outro. Sem nenhuma resposta do servidor ainda não há faixa; depois da primeira, uma
 * falha de rede mantém o último aviso conhecido.
 */
export function AtualizacaoAgendadaBanner() {
  const t = useT();
  const horario = useHorarioLocal();
  const { data } = useAtualizacaoAgendada();
  // Erro de refetch ou rede parada NÃO apagam o aviso: `data` guarda a última
  // resposta boa, e quem some com a faixa é o servidor (`aviso: null`).
  const aviso = data?.aviso ?? null;
  // O relógio anda sempre que há aviso: a frase de uma faixa que fica horas na tela
  // não pode envelhecer ("vai começar" depois de ter começado).
  const agora = useRelogio(Boolean(aviso));

  if (!aviso) return null;

  const inicio = Date.parse(aviso.inicio_previsto);
  const quando = horario(aviso.inicio_previsto);
  const faltaMs = inicio - agora;

  let texto: string;
  if (aviso.fase === "agendada" || faltaMs > MARGEM_PARA_DIZER_O_HORARIO_MS) {
    // Sem horário legível (data inválida, antes da montagem) a frase com horário
    // ficaria furada: não há o que prometer.
    if (!quando) return null;
    texto = t(
      "Atualização do sistema agendada para {quando}, com previsão de 15 a 30 minutos para retorno.",
    ).replace("{quando}", () => quando);
  } else if (faltaMs > 0) {
    texto = t(
      "A atualização do sistema vai começar em instantes, com previsão de 15 a 30 minutos para retorno.",
    );
  } else {
    texto = t(
      "A atualização do sistema está em andamento, com previsão de 15 a 30 minutos para retorno.",
    );
  }

  return (
    <AvisoFechavel
      chave="atualizacao-agendada"
      versao={`${aviso.fase}:${aviso.inicio_previsto}`}
      role="status"
      className="border-b border-sky-300 bg-sky-50 px-4 py-2 text-sm text-sky-950 dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-50"
      conteudoClassName="flex-wrap justify-between gap-x-3 gap-y-1"
    >
      <div className="flex min-w-0 items-start gap-2" data-testid="faixa-atualizacao-agendada">
        <Wrench aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span className="break-words">{texto}</span>
      </div>
    </AvisoFechavel>
  );
}
