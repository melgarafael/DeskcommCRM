---
impacto: capacidade_nova
secao: adicionado
titulo: A Central avisa quando a busca do agente procura e não acha nada
---

Antes, uma busca que não encontrava nada era registrada só na trilha de auditoria: o painel de capacidades mostrava "N falhas", mas ninguém era avisado e "procurou e não achou" continuava indistinguível de "não usou" para quem não abre o painel.

Agora a Central abre um aviso — "A busca do agente não achou «termo»" — com a capacidade que buscou e o que fazer (cadastrar o item, quando ele existe). O aviso aponta para o agente, e o termo vai normalizado (minúsculas, espaços colapsados), então "Pizza" e "pizza" são o mesmo aviso. Ele não se repete enquanto o do mesmo termo estiver aberto ou marcado como visto, só abre quando aquele termo voltou vazio 3 vezes nos últimos 7 dias e não reabre um aviso já resolvido dentro dessa janela — o piso evita a Central cheia de avisos sobre item que a loja simplesmente não vende. Somente buscas que DECLARAM o vazio e o termo avisam: lista de pedidos vazia e agenda vazia seguem sendo resposta, não alarme.

No painel de uso das capacidades, os termos que não acharam aparecem com o número de buscas sem resultado — agrupados pela mesma regra do aviso, então «Pizza» e «pizza» são uma linha só —, ao lado dos mesmos totais de antes — o aviso não muda nenhuma contagem.

Crédito: @webtecnica.
