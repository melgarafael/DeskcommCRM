import type { ChaveDeMetrica, RetratoDeMetrica } from "../contratos";

/** Frases fechadas, sem número nem nome: a tela traduz pela própria frase (`traduzir`). */
export const DEFINICAO: Record<ChaveDeMetrica, { unidade: RetratoDeMetrica["unidade"]; texto: string }> = {
  atendimentos: { unidade: "contagem", texto: "Conversas em que o cliente mandou mensagem no período. Grupos não contam." },
  passados_para_pessoa: {
    unidade: "contagem",
    texto: "Vezes em que o atendimento automático passou a conversa para uma pessoa no período. A mesma conversa pode contar mais de uma vez.",
  },
  negocios_criados: { unidade: "contagem", texto: "Negócios criados no período, sem os não comerciais e sem os que só trocaram de funil." },
  ganhos_no_periodo: { unidade: "contagem", texto: "Negócios fechados como ganhos no período." },
  perdidos_no_periodo: { unidade: "contagem", texto: "Negócios fechados como perdidos no período. Troca de funil não é perda." },
  conversao_dos_criados: { unidade: "proporcao", texto: "Dos negócios criados no período, quantos estão ganhos hoje." },
  taxa_de_fechamento: { unidade: "proporcao", texto: "Dos negócios fechados no período, quantos foram ganhos." },
  espera_por_resposta_p90: {
    unidade: "segundos",
    texto: "Tempo em que nove de cada dez mensagens de clientes foram respondidas, pela IA ou por uma pessoa.",
  },
  clientes_aguardando: { unidade: "contagem", texto: "Conversas abertas em que o cliente espera uma pessoa há mais tempo do que a espera longa configurada." },
  negocios_sem_proximo_passo: {
    unidade: "contagem",
    texto: "Negócios abertos sem tarefa pendente, sem horário marcado e sem retorno em andamento.",
  },
  faltas_na_agenda: { unidade: "contagem", texto: "Horários do período marcados como falta." },
  responderam_no_grupo: { unidade: "proporcao", texto: "Das pessoas do grupo, quantas mandaram mensagem no prazo depois da mudança." },
  agendaram_no_grupo: { unidade: "proporcao", texto: "Das pessoas do grupo, quantas marcaram um horário no prazo depois da mudança." },
  descadastros_no_grupo: { unidade: "proporcao", texto: "Das pessoas do grupo, quantas pediram para não receber mensagens no prazo depois da mudança." },
};

export const RESSALVA = {
  periodo_em_andamento: "O período ainda não terminou: o número pode mudar.",
  retrato_do_momento: "É a situação do momento em que foi calculado, não do período.",
  leitura_cortada: "Há registros demais neste período para calcular. Peça um período menor.",
  registro_comecou_depois: "Este registro começou depois do início do período: a parte anterior não foi medida.",
  registro_nao_existia: "Este registro ainda não existia no período.",
  sem_base: "Não há registros suficientes no período para calcular.",
  sem_pessoais: "Contatos marcados como pessoais ficaram de fora.",
  com_pessoais: "Contatos marcados como pessoais entraram na conta.",
  sem_resposta_fora: "Mensagem que não teve resposta não entra na conta.",
  recente_tende_a_menor: "Negócio criado há pouco tempo ainda pode ser ganho: período recente tende a mostrar taxa menor.",
  nao_separa_funil: "Este número é da empresa inteira, não de um funil.",
  nao_separa_canal: "Este número é da empresa inteira, não de um canal.",
  so_do_recorte: "Conta só quem tem negócio no funil ou conversa no canal escolhido. Cliente com dados apagados fica de fora.",
  so_no_horario: "Só conta o tempo dentro do horário de atendimento.",
  sem_desfecho: "Horário passado sem resultado marcado não entra na conta.",
  grupo_encolheu: "Parte do grupo saiu do cadastro, ou teve a mudança desfeita, antes da medição.",
  sem_causa: "Mostra o que aconteceu depois da mudança. Não prova que foi ela que causou.",
  grupo_pequeno: "O grupo é pequeno demais para tirar conclusão.",
  sem_comparacao: "Não há período anterior para comparar.",
  sem_teste: "Com este número não dá para dizer se a diferença é só acaso. Compare o antes e o depois.",
  pode_ser_acaso: "Com tão poucos casos, isto pode ser só acaso.",
  nao_deu_para_medir: "Não foi possível calcular este número depois da mudança.",
} as const;
export type Ressalva = keyof typeof RESSALVA;

/** As que explicam por que não há conclusão: a tela as mostra sem precisar abrir nada. */
export const SEM_CONCLUSAO: ReadonlySet<string> = new Set(
  (["registro_comecou_depois", "sem_base", "grupo_pequeno", "sem_comparacao", "sem_teste", "pode_ser_acaso"] as const).map((r) => RESSALVA[r]),
);
