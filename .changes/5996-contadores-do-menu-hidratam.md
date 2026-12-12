---
impacto: nada_mudou
secao: corrigido
titulo: Os contadores do menu e a bolinha de conexão param de divergir na hidratação
---
Os três contadores da barra (fila, casos e tarefas) e a bolinha de saúde das conexões são alimentados por react-query e, no servidor, valem zero — mas eram os únicos nós do shell que ainda pintavam dado antes de a hidratação terminar. Quando a resposta chegava durante a hidratação, o HTML do servidor não tinha o número (ou tinha outra cor) e o cliente tinha, e o React refazia a árvore com o erro #418 ("Hydration failed because the server rendered HTML didn't match the client"): a página recarregava a árvore inteira uma vez por carga, e o aviso aparecia no console de quem abria o Inbox. O #3736 já tinha fechado as abas do Inbox com a mesma marca (`useDepoisDeMontar`); estes quatro ficaram abertos. Agora o primeiro render do cliente é idêntico ao do servidor por construção, e o número (ou a cor da bolinha) entra na re-renderização seguinte. Nada muda para quem já estava com a página aberta.
