---
impacto: nada_mudou
secao: corrigido
titulo: Banco travado ao atender ligação de voz encerra a chamada em 5 s, em vez de deixar em silêncio
---

Com o banco de dados travado (conexão aceita e resposta que não vem), a ligação de voz atendida pelo `voice-agent` ficava em silêncio — seguro a cada 20 ms pelo silêncio da linha — até o limite padrão do `fetch` do Node (cerca de 300 s no undici, não medido neste caminho). Agora a fase de leitura no banco ao atender tem prazo de 5 s: estourou, a ligação é encerrada (`socket.end()`), o silêncio para e o worker registra o motivo no log (`[audiosocket] prazo do banco ao atender <uuid> (5000 ms) — encerrando`), sem abrir a ponte nem a sessão de voz e sem gravar o `connected` quando a linha não foi lida. Se o prazo vencer depois de a ligação já ter sido marcada como atendida, ela é registrada como não atendida (`timeout`), e a recebida gera o aviso de ligação perdida uma vez só. Uma falha ou leitura atrasada que chegue depois do prazo é contida e não derruba o processo.

A leitura que responde dentro do prazo continua igual, e o prazo vale só para a fase de banco do atendimento de voz: o `fetch` dos clients de servidor (`lib/supabase/fetch-do-servidor.ts`) continua sem prazo global.

Refs #6799.
