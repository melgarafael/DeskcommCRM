---
impacto: capacidade_nova
secao: adicionado
titulo: A Central avisa quando a busca do agente procura e não acha nada
---

Antes, uma busca que não encontrava nada era registrada só na trilha de auditoria: o painel de capacidades mostrava "N falhas", mas ninguém era avisado e "procurou e não achou" continuava indistinguível de "não usou" para quem não abre o painel.

Agora a Central abre um aviso — "A busca do agente não achou «termo»" — com a capacidade que buscou e o que fazer (cadastrar o item, quando ele existe). O aviso aponta para o agente e não se repete enquanto o do mesmo termo estiver aberto. Somente buscas que DECLARAM o vazio e o termo avisam: lista de pedidos vazia e agenda vazia seguem sendo resposta, não alarme.

No painel de uso das capacidades, os termos que não acharam aparecem com o número de buscas sem resultado, ao lado dos mesmos totais de antes — o aviso não muda nenhuma contagem.
