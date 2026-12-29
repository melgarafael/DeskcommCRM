# Conversa flutuante do operador

A pessoa abre o Assistente do CRM pelo botão nas telas de `/app`. O layout monta a janela para gestores de empresas com a capacidade `assistente_do_crm` ligada. A instalação e a ativação por empresa usam o módulo dos editores. O suporte somente leitura mantém a chamada bloqueada.

| Pergunta do operador | Leitura autorizada | Resultado |
| --- | --- | --- |
| Como uso esta tela? | Entrada da tela no catálogo e, quando disponível, a aula da versão instalada. | Orientação por texto. O chat indica a fonte quando a busca encontra conteúdo. |
| O que aconteceu com a última entrada desta conversa da Inbox? | O servidor usa a sessão, a empresa ativa e o ID da conversa aberta. Confere conversa operacional, entrada, execução ligada a essa entrada e saída vinculada à execução. | Situação e horários disponíveis. Acesso insuficiente às execuções, falta de registro e falha de leitura são resultados distintos. |

A rota `POST /api/v1/assistente-gerencial/conversa` confere módulo, sessão da aba, papel e limite compartilhado antes de chamar a IA. As ferramentas de leitura usam o cliente Supabase da sessão. A consulta da Inbox exclui contatos pessoais e usa IDs vinculados à entrada e à saída para distinguir os turnos. O texto das mensagens dos clientes fica fora das consultas. A chamada ao modelo passa por `gerencial_chat` em IA › Provedores, com a credencial, o orçamento e o registro de consumo da empresa.

O botão é peça do rodapé (`lib/ui/rodape-ocupado.tsx`): as telas descontam a faixa dele, e o Inbox, os editores e o aviso de proposta ficam acima. No celular, a conversa aberta em tela cheia cobre o botão, como cobre a barra de abas; ali a entrada é o ícone do Assistente na barra da conversa, ao lado de «Ficha», e a pergunta sai com a conversa aberta como contexto. A janela acompanha a navegação. Uma resposta conserva a tela e a conversa que originaram a pergunta. Para uma nova solicitação o contexto enviado usa apenas as mensagens daquela tela e daquele registro. A memória da janela tem até 12 mensagens, expira em 24 horas e se encerra ao recarregar o documento ou trocar de sessão. O operador pode iniciar uma nova conversa pelo cabeçalho.

Os chats de follow-up e automação continuam responsáveis pelas propostas de edição nos respectivos rascunhos. Na conversa global, o modelo pode consultar e preparar uma tarefa para revisão. O Studio de mapas e o funil inicial têm entregas próprias.

## Prova da consulta na Inbox

Na prova em navegador, a pergunta “Por que esta mensagem não chegou?” foi repetida com três estados controlados da mesma saída. A rota usou a ferramenta de diagnóstico e o teste comparou o resultado com a consulta direta. O modelo foi substituído por uma resposta determinística para que cada cenário medisse os registros, sem depender de uma credencial de IA. Os três resultados na imagem correspondem, na ordem, a falha em modo de teste, entrega com recibo e envio sem recibo.

![Janela do operador mostrando os três resultados em uma conversa fictícia](../../evidence/conversa-do-operador/diagnostico.png)

## Perguntar, orientar e preparar uma tarefa

A janela não exige seleção de modo. O modelo interpreta cada mensagem no contexto da tela. Ensina quando a pessoa quer aprender e consulta os registros permitidos para investigar um problema. Se houver uma operação disponível e dúvida entre ensinar e preparar, pergunta qual ajuda a pessoa prefere. Um pedido direto pode levar à revisão sem repetir a pergunta. Uma resposta no chat não autoriza a gravação.

A conversa recebe o caminho da tela e até 12 mensagens recentes do mesmo contexto. Ao trocar de tela ou de conversa na Inbox, a proposta anterior sai de circulação. O modelo pode pedir um detalhe e oferecer até três sugestões editáveis. A pessoa também pode digitar livremente. Se o modelo solicitar um esclarecimento e sugerir uma tarefa no mesmo turno, a pergunta tem prioridade.

A pedido, o modelo pode propor uma tarefa avulsa. A rota verifica a permissão de tarefas e entrega título, detalhes, data, horário e atribuição à própria pessoa quando solicitada. O formulário nativo permite corrigir a proposta ou cancelar. O botão **Salvar** usa a criação nativa, com chave de idempotência, auditoria e nova conferência de usuário, empresa, módulo e permissão. A janela relê a tarefa pelo ID e confere a empresa. Se a criação tiver sucesso mas a releitura falhar, orienta conferir a lista, sem sugerir salvar novamente.

Este recorte não resolve contatos, negócios ou outros responsáveis pelo nome. Pedir algo sempre que um negócio mudar de etapa descreve uma automação. A janela pode explicar como montar a regra. A criação dessa regra fica fora desta contribuição.

### Prova no aplicativo com IA e Supabase de teste

Na prova sem seletor, o Edge abriu o aplicativo local com um administrador fictício. O modelo foi selecionado no ponto de conversa da própria empresa. O assistente desligado recusou a chamada e ficou oculto. A pessoa ativou e desativou a conversa pela configuração da empresa.

| Percurso | Evidência e conferência |
| --- | --- |
| Orientar | A resposta sobre como criar uma tarefa usou o manual. Nenhuma tarefa foi gravada. |
| Perguntar | No celular, a IA pediu o título que faltava. No computador, perguntou se a pessoa queria aprender ou receber o formulário pronto. Ofereceu duas respostas editáveis e aceitou uma resposta diferente. [Desktop](../../evidence/conversa-do-operador/pergunta-1280.png) e [celular](../../evidence/conversa-do-operador/pergunta-375.png). |
| Cancelar em 375 px | A pessoa editou os detalhes no [formulário](../../evidence/conversa-do-operador/formulario-375.png) e cancelou. O banco continuou sem tarefa desse usuário. |
| Confirmar em 1280 px | Antes de salvar havia zero tarefas do usuário. Após a confirmação, a API retornou 201 e a leitura pelo ID encontrou uma tarefa. Conferimos título, detalhes editados, responsável, prazo e horário no banco. [Recibo](../../evidence/conversa-do-operador/recibo-1280.png). |
| Distinguir uma regra | Ao pedir uma ligação no dia seguinte sempre que um negócio chegasse a Orçamento, a IA orientou configurar uma automação. A contagem de tarefas permaneceu em uma. |

O teste terminou com remoção do usuário e da tarefa temporários e restauração das preferências. Os testes de componente cobrem também a edição das sugestões antes do envio. As capturas são da janela e do formulário, com dados fictícios.
