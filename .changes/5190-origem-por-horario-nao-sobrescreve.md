---
impacto: nada_mudou
secao: corrigido
titulo: A origem deduzida pelo horário do clique não troca mais a origem de contato importado nem vira conversão na Meta
---

Vale para quem ligou a opção "Deduzir a origem do site pelo horário do clique"
(Configurações › Conversões), que vem desligada.

Um contato que já estava na base (importado, cadastrado à mão ou criado pela
API) e mandava a primeira mensagem até 10 minutos depois de um clique sem dono
recebia a origem daquele clique: a origem "importação" virava "site", com a
campanha de outra pessoa. Agora só entra na dedução o contato criado depois do
clique, que é quem pode ter nascido dele. Quem chega com o código do link no
texto continua recebendo a origem, porque aí há prova.

Além disso, a origem deduzida deixou de contar como anúncio para as conversões.
Antes, se o clique tinha `utm_source` da Meta, a etapa e a venda desse contato
eram informadas à Meta como se ele tivesse vindo do anúncio. A dedução continua
aparecendo na ficha e nos relatórios, marcada como provável.

Contatos que já receberam a origem deduzida antes desta versão não são
alterados; eles só deixam de gerar conversão.

Contribuição de @felipebarbosavasconcelos13-coder, a partir da issue #5190.
