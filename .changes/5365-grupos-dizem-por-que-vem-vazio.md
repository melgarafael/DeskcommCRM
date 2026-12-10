---
impacto: capacidade_nova
secao: adicionado
titulo: Conexões › Grupos: a lista vazia explica a hipótese e oferece "Liberar a leitura de grupos"
---

A aba **Conexões › Grupos** não conclui mais que "o número não está em grupo nenhum" só porque a lista veio vazia, e agora o conserto pode ser feito de dentro do CRM.

- **O aviso só aparece quando pode ser verdade.** Quando a conexão está configurada para ignorar grupos e, ao mesmo tempo, guarda o acervo do histórico, a aba explica que essa combinação pode estar escondendo os grupos e mostra o passo a passo. Ignorar grupos sozinho é o padrão de toda conexão e não esconde nada, então nesse caso não há aviso. O texto fala em hipótese, porque a causa dentro do canal ainda não foi medida.
- **Nova ação na aba: "Liberar a leitura de grupos".** Ela mostra o mesmo aviso de volume de ligar o primeiro grupo, libera a leitura de grupos naquela conexão e guarda essa escolha no CRM. Conectar, reativar ou reconectar o número mantém a liberação; antes, a reconexão voltava a ignorar grupos e desfazia o conserto.
- Desligar o último grupo ligado desfaz a liberação, e o número volta a ignorar grupos.
- Se a lista vier vazia fora daquela combinação, ou se o canal não responder, a aba mostra só "Nenhum grupo encontrado", sem causa inventada.
- A liberação vale só para a conexão da sua organização e fica registrada na auditoria.

O que segue aberto: ainda não foi medido, nesta versão do canal de WhatsApp, que liberar a leitura faz os grupos voltarem a aparecer quando o acervo guardado já está vazio.

Crédito: @webtecnica.
