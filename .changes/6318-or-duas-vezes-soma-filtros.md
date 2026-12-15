---
impacto: nada_mudou
secao: corrigido
titulo: O simulador de banco dos testes soma dois filtros `.or()` em vez de guardar só o último
---

O adaptador de teste que imita o Supabase sobre o Postgres agora junta as cláusulas de dois `.or()` seguidos com AND, como o PostgREST faz. Antes, só a última cláusula valia, e uma consulta com dois filtros era medida como se tivesse apenas um. O conserto é só no instrumento de teste: nada muda para quem usa o sistema.
