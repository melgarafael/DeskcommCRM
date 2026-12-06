---
impacto: capacidade_nova
secao: adicionado
titulo: A importação de empresas e pessoas aplica a etiqueta de contato novo e avisa as automações
---
Se a sua empresa configurou a etiqueta de contato novo (Configurações › Tags), os contatos que a importação de empresas e pessoas cria agora já nascem com ela, como os que chegam por uma conversa. Ao terminar o lote, depois de definir o dono dos contatos, o sistema anuncia "contato ganhou uma tag" para cada contato criado. Com isso uma automação do tipo "Quando um contato ganhar uma tag" pode, por exemplo, criar a tarefa "Ligar para o contato" para quem importou a lista. A importação continua sem criar card, conversa ou tarefa: o que fazer com o contato novo é decisão da sua automação. Sem a etiqueta configurada, nada muda. Atenção: se você já tem uma regra de "contato ganhou uma tag" com a mesma etiqueta, ela passa a valer também para os contatos importados, e um lote grande (até 2.000 contatos) é processado pela fila de automações aos poucos, a cerca de 50 por minuto.
