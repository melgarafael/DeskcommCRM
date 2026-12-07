---
impacto: nada_mudou
secao: corrigido
titulo: Com o módulo Agências desligado, a autorização para de consultar as agências a cada requisição
---

Com o módulo **Agências** desligado, a autorização deixa de ler a tabela de agências do Supabase: a consulta já devolvia vazio por regra do banco, e era uma ida a mais em toda requisição autenticada — inclusive em cada prefetch e em cada chamada da API. A decisão agora passa pelo mesmo interruptor de módulo usado no resto do produto, com a mesma janela curta de confiança; ligar o módulo volta a lista de agências que a pessoa administra exatamente como antes, e uma falha de leitura continua tratada como lista vazia, com o mesmo aviso no log. Nada a fazer na atualização.
