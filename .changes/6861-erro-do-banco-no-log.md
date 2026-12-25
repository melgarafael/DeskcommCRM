---
impacto: nada_mudou
secao: corrigido
titulo: O erro 500 que vem do banco agora diz a causa no log
---

Quando uma tela recebia erro 500 porque o banco estava atrás da versão do app (a migration da versão não tinha sido aplicada), o log só dizia «api: resposta de erro sem log da rota». Agora a mesma linha traz o erro do banco, por exemplo a coluna que falta, e a dica: re-aplicar o `supabase/baseline.sql`, como o `update.sh` faz, ou instalar o módulo. A Central de avisos, o caso da issue, já entrega a causa. A tela e a resposta da API não mudam. Crédito: @pynbox.

Refs #6861.
