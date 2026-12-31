/**
 * O que outras partes do módulo mandam para a tela e que não dá para ler do código desta base: elas
 * são escritas em paralelo. Quando chegarem, a varredura do teste já as encontra sozinha.
 */
export const DE_OUTRAS_PARTES = {
  /** Por que o teste não comparou uma pergunta. */
  vereditos: ["limite_de_custo", "verba_esgotada", "limite_do_mes", "tarefa_cancelada"],
  frases: [
    "Código errado ou vencido. Peça outro no servidor, com o comando de conectar a conta.",
    "Muitas tentativas. Espere meia hora e tente com um código novo.",
    "Esta tarefa não pode olhar além do que a tarefa principal olha.",
    "O texto desta tarefa foi apagado junto com os dados de um cliente. Crie uma tarefa nova.",
    "Só tarefas do tipo contribuir com o sistema têm pedido e resultado.",
    "O texto desta tarefa já foi apagado.",
    "Esta tarefa está ligada a outra tarefa ou a um registro da empresa, ou um trabalhador já a executou. Para proteger seus clientes, crie uma tarefa nova só com o pedido.",
    "Não foi possível saber o país da empresa, e sem ele não dá para procurar documentos no texto. Confira o país em Configurações › Empresa e tente de novo.",
    "O texto da tarefa parece ter telefone, e-mail ou documento. Crie outra tarefa com um exemplo inventado no lugar.",
    "Esta chave já foi usada com outro pedido.",
    "O primeiro envio ainda está em andamento.",
    "Este número é da empresa inteira, não de um canal.",
  ],
};
