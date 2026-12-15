---
impacto: nada_mudou
secao: corrigido
titulo: Duas importações simultâneas não apagam mais a etiqueta uma da outra
---

Quando duas importações CSV acrescentavam etiquetas ao mesmo contato existente ao mesmo tempo, as duas respondiam com sucesso e contavam a etiqueta nova, mas a gravação que terminava por último substituía a lista inteira e fazia a etiqueta da outra importação desaparecer do contato. Agora a gravação confere se o contato mudou desde a leitura e, se outra importação chegou antes, relê a lista atual e refaz a união antes de gravar, preservando as etiquetas das duas. Não há ação para quem opera a VPS nem mudança no formulário de importação.
