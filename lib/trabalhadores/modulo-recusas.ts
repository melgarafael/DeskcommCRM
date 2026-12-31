/** O que toda recusa de regra do módulo carrega: a porta comum responde por estes campos. */
export interface Recusa {
  readonly codigo: string;
  readonly status: number;
  readonly frase: string;
  readonly detalhes?: Record<string, unknown>;
}
export const ehRecusa = (erro: unknown): erro is Error & Recusa =>
  erro instanceof Error && "codigo" in erro && "frase" in erro && "status" in erro && typeof erro.status === "number" && erro.status < 500;

/** Cada recusa do módulo: situação HTTP e a frase de quem usa. O código da API é `trabalhadores_<chave>`. */
export const RECUSAS = {
  achado_redigido: [422, "O texto deste achado foi apagado a pedido do cliente. Não dá para criar uma tarefa com ele."],
  acao_indisponivel: [409, "Esta ação não está disponível na situação atual da tarefa."],
  acao_invalida: [422, "Ação desconhecida."],
  ainda_parando: [409, "A execução ainda está parando. Tente de novo em instantes."],
  alvo_fora: [422, "Um dos itens ligados à tarefa não existe ou não pode ser usado aqui."],
  autonomia_maior_que_a_da_mae: [422, "Esta tarefa não pode ter mais autonomia que a tarefa principal."],
  autor_sem_acesso: [403, "Só gerentes e administradores usam os trabalhadores."],
  codigo_invalido: [422, "Código errado ou vencido. Peça outro no servidor, com o comando de conectar a conta."],
  combinacao_invalida: [422, "Este programa não funciona com esta forma de conexão."],
  comentario_invalido: [422, "Este tipo de comentário não é aceito aqui."],
  conta_de_outra_pessoa: [403, "Este trabalhador usa a conta de outra pessoa, e só quem conectou a conta pode fazer isso. Escolha outro trabalhador."],
  conta_ja_ligada: [409, "Quem entrou nesta conta no servidor já a ligou em outro nome ou empresa. Entre com a sua conta no servidor e use o código novo."],
  conta_sem_login: [409, "O servidor ainda não tem uma conta conectada para este programa."],
  dependencia_em_ciclo: [422, "Uma tarefa não pode depender de si mesma."],
  dependencia_inexistente: [422, "Uma das tarefas anteriores não existe mais."],
  em_execucao: [409, "A tarefa está em execução. Pause antes de trocar o trabalhador."],
  empresa_desligada: [409, "Os trabalhadores estão desligados nesta empresa."],
  execucao_encerrada: [409, "A execução já terminou."],
  ferramenta_fora_da_mae: [422, "Esta tarefa não pode usar mais ferramentas que a tarefa principal."],
  filhas_demais: [422, "A tarefa principal já tem o máximo de partes."],
  fora_do_alcance_da_mae: [422, "Esta tarefa não pode olhar além do que a tarefa principal olha."],
  gatilho_invalido: [422, "Escolha o dia da semana da rotina semanal."],
  limite_apagado: [409, "O canal ou o funil desta tarefa foi apagado. Crie outra tarefa e escolha outro."],
  mandato_so_da_pessoa: [403, "Só uma pessoa, na tela, pode autorizar mudanças sem revisão."],
  modelo_sem_preco: [422, "Não sabemos o preço deste modelo de IA, e sem ele o limite de gasto não funciona. Escolha outro."],
  outro_tipo: [409, "Só tarefas do tipo contribuir com o sistema têm pedido e resultado."],
  pedido_vazio: [422, "Descreva o que a equipe deve fazer."],
  chave_indisponivel: [422, "Esta chave não pode ser usada com este programa. Confira em Provedores de IA."],
  pergunta_inexistente: [422, "A pergunta não existe mais."],
  periodo_invalido: [422, "Confira o período: a data final precisa ser igual ou posterior à inicial."],
  profundidade_maxima: [422, "Não dá para dividir mais esta tarefa."],
  recorte_inexistente: [422, "O canal ou o funil escolhido não existe mais. Escolha outro."],
  rotina_mudou: [409, "A rotina mudou depois que você abriu esta tela. Recarregue e confira antes de salvar."],
  revisao_mudou: [409, "Outra pessoa mudou este trabalhador. Atualize a tela e confira antes de salvar."],
  sem_trabalhador: [422, "Nenhum trabalhador ativo da equipe faz este tipo de tarefa."],
  tarefa_encerrada: [409, "A tarefa já foi encerrada."],
  tarefa_redigida: [409, "O texto desta tarefa foi apagado junto com os dados de um cliente. Crie uma tarefa nova."],
  tentativas_demais: [429, "Muitas tentativas. Espere meia hora e tente com um código novo."],
  texto_vazio: [422, "Escreva alguma coisa antes de enviar."],
  trabalhador_indisponivel: [422, "Este trabalhador está pausado ou foi arquivado."],
  verba_maior_que_a_da_mae: [422, "O valor passa do que resta na tarefa principal."],
  verba_obrigatoria: [422, "Informe o valor reservado para esta parte da tarefa."],
} as const satisfies Record<string, readonly [number, string]>;

/** `tarefa_inexistente`, `rotina_inexistente` e os demais "não achei" respondem 404 sem código próprio. */
export type CodigoDeRecusa = keyof typeof RECUSAS | "nao_encontrado" | "tarefa_inexistente" | "rotina_inexistente";
