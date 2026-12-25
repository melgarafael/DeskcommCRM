---
impacto: nada_mudou
secao: corrigido
titulo: O /health não deixa mais erro no log do Postgres a cada consulta
---

O `/api/v1/health` perguntava a uma tabela que passa por uma política de
segurança que o papel anônimo não pode executar — de propósito. O banco
responda que está de pé, mas o log do Postgres acumulava um erro de permissão
por consulta (com um monitor de 5 minutos, ~12 por hora), e o ruído pode
esconder erro real ou disparar alerta de quem vigia o log por código.

Agora a sonda pergunta a uma função mínima criada para ela
(`fn_health_ping()`), que o papel anônimo executa sem erro nenhum. O que a
sonda prova não muda: conexão, PostgREST e API key no ar. Instalação que
ainda não rodou a migration segue com a pergunta antiga, sem virar falso
"banco caído". Nada a fazer do seu lado.
Crédito: @tadatrolai.
