---
impacto: nada_mudou
secao: corrigido
titulo: Kanban — a exclusão de um card avulso pergunta com "¿" em espanhol
---

A confirmação de excluir um card avulso do quadro passou a montar a pergunta pelo catálogo, como
uma frase inteira com o título por parâmetro (`Excluir "{titulo}"?`). Em espanhol ela sai
**¿Eliminar "Proposta da ACME"?**, com o **¿** de abertura; antes o componente colava o verbo
traduzido num `"?"`, e a tela ficava só com o fechamento. Em português o texto continua idêntico.
Mesma forma da confirmação em lote (#5385). Conserto de @webtecnica.
