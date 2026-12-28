---
impacto: nada_mudou
secao: corrigido
titulo: As contagens das abas do Inbox deixam de ficar lentas quando o volume de conversas cresce
---

Com algumas centenas de conversas ou mais, o Postgres passava a compilar a
consulta das contagens (JIT) a cada chamada, e a compilação demorava mais do que
a contagem. Agora essa função roda sem JIT. Num banco de teste com 3 mil
conversas, a chamada caiu de cerca de 1,2 s para 0,07 s. Os números das abas não
mudam. A correção chega com a atualização do banco, sem nada para configurar.
