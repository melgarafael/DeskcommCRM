---
impacto: nada_mudou
secao: corrigido
titulo: A autorização para de consultar as agências do Supabase a cada requisição
---

Toda requisição autenticada (o documento, os prefetches do RSC e cada chamada da API) lia a tabela de agências do Supabase para responder quais agências a pessoa administra — mesmo quando a resposta não podia ser outra. Duas defesas entram na frente da consulta: com o módulo **Agências** desligado, quem responde "nenhuma" é o mesmo interruptor de módulo usado no resto do produto, e a tabela não é lida; com o módulo ligado, a resposta "não administro agência nenhuma" passa a valer por uma janela curta entre requisições, como o resto da cadeia de autorização. A lista de agências que a pessoa administra volta exatamente como antes quando existe — essa não é guardada, para que uma revogação valha na hora —, e uma falha de leitura continua tratada como lista vazia, com o mesmo aviso no log. Nada a fazer na atualização.
