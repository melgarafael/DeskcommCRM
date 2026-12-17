# Conversa flutuante do operador

A pessoa abre o Assistente do CRM pelo botão nas telas de `/app`. O layout monta a janela para gestores de empresas com a capacidade `assistente_do_crm` ligada. A instalação e a ativação por empresa usam o módulo dos editores. O suporte somente leitura mantém a chamada bloqueada.

| Pergunta do operador | Leitura autorizada | Resultado |
| --- | --- | --- |
| Como uso esta tela? | Entrada da tela no catálogo e, quando disponível, a aula da versão instalada. | Orientação por texto. O chat indica a fonte quando a busca encontra conteúdo. |
| O que aconteceu com a última entrada desta conversa da Inbox? | O servidor usa a sessão, a empresa ativa e o ID da conversa aberta. Confere conversa operacional, entrada, execução ligada a essa entrada e saída vinculada à execução. | Situação e horários disponíveis. Acesso insuficiente às execuções, falta de registro e falha de leitura são resultados distintos. |

A rota `POST /api/v1/assistente-gerencial/conversa` confere módulo, sessão da aba, papel e limite compartilhado antes de chamar a IA. As ferramentas de leitura usam o cliente Supabase da sessão. A consulta da Inbox exclui contatos pessoais e usa IDs vinculados à entrada e à saída para distinguir os turnos. O texto das mensagens dos clientes fica fora das consultas. A chamada ao modelo passa por `gerencial_chat` em IA › Provedores, com a credencial, o orçamento e o registro de consumo da empresa.

O botão é peça do rodapé (`lib/ui/rodape-ocupado.tsx`): as telas descontam a faixa dele, e o Inbox, os editores e o aviso de proposta ficam acima. No celular, a conversa aberta em tela cheia cobre o botão, como cobre a barra de abas; ali a entrada é o ícone do Assistente na barra da conversa, ao lado de «Ficha», e a pergunta sai com a conversa aberta como contexto. A janela acompanha a navegação. Uma resposta conserva a tela e a conversa que originaram a pergunta. Para uma nova solicitação o contexto enviado usa apenas as mensagens daquela tela e daquele registro. A memória da janela tem até 12 mensagens, expira em 24 horas e se encerra ao recarregar o documento ou trocar de sessão. O operador pode iniciar uma nova conversa pelo cabeçalho.

Os chats de follow-up e automação continuam responsáveis pelas propostas de edição nos respectivos rascunhos. As ferramentas da conversa global desta entrega apenas consultam. O Studio de mapas e o funil inicial têm entregas próprias.

## Prova da consulta na Inbox

Na prova em navegador, a pergunta “Por que esta mensagem não chegou?” foi repetida com três estados controlados da mesma saída. A rota usou a ferramenta de diagnóstico e o teste comparou o resultado com a consulta direta. O modelo foi substituído por uma resposta determinística para que cada cenário medisse os registros, sem depender de uma credencial de IA. Os três resultados na imagem correspondem, na ordem, a falha em modo de teste, entrega com recibo e envio sem recibo.

![Janela do operador mostrando os três resultados em uma conversa fictícia](../../evidence/conversa-do-operador/diagnostico.png)
