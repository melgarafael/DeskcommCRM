---
impacto: nada_mudou
secao: corrigido
titulo: Sonda de locale e sabotagem de RLS medem de verdade e não deixam rastro
---

Os testes que provam a conferência de isolamento da atualização voltaram a medir. A sonda de locale monta listas sintéticas, que um locale UTF-8 ordena diferente de `LC_ALL=C`, em vez de depender das regras do baseline do dia — com as regras reais nenhum locale deste host embaralhava a ordenação, e o caso de sabotagem saía cedo sem medir nada.

O caso de sabotagem da leitura de contatos, que recria a regra de escrita como `for all` para contar as chamadas por linha, termina em `rollback` e confere que a regra original voltou. Antes ele confirmava a transação, e a regra sabotada ficava no banco de teste para os casos e arquivos seguintes.

Comentários que ainda descreviam `contacts` e `organizations` com uma única regra `for all` passam a dizer o que existe hoje: as regras separadas de INSERT, UPDATE e DELETE.
