---
impacto: nada_mudou
secao: corrigido
titulo: A sincronização do feed do catálogo para de baixar as mesmas fotos e de dar como sem estoque o item que veio sem quantidade
---

Quando o feed não muda, a sincronização deixa de baixar e regravar as fotos dos produtos a cada rodada: o produto conta como inalterado e o bucket não ganha uma cópia nova por foto. Trocar a ordem das fotos (a capa) reaproveita os arquivos já guardados, e só a foto nova é baixada. Na primeira rodada depois de atualizar, as fotos que o feed gravou antes são baixadas mais uma vez; daí em diante ficam. Uma imagem trocada mantendo a mesma URL não é percebida: para trocar a foto, publique-a com outro endereço.

O produto que o feed cria sem quantidade nasce sem controle de estoque, e a busca do agente deixa de dizer que ele está sem estoque. Quantidade zero enviada pelo feed continua valendo zero. Quando o feed passa a mandar a quantidade de um item que nasceu sem ela, o controle de estoque é ligado. Os produtos que já existem não mudam: o feed sem quantidade não mexe no estoque deles.

Crédito: @samirhvbr, que relatou e mediu os dois casos.
