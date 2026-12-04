---
impacto: capacidade_nova
secao: alterado
titulo: Whisper local e motor de prospecção local na rede interna funcionam em produção sem https
---

Um serviço de transcrição (TRANSCRIPTION_BASE_URL) ou um motor de prospecção local (PROSPECTING_LOCAL_HTTP_URL) rodando ao lado do app costuma responder em http puro. Mesmo com o endereço liberado em Administração › Destinos internos, ele era recusado em produção com o motivo "precisa de https". Agora, para endereços configurados pela instalação, o http é aceito quando todo endereço para o qual o nome aponta é interno e está na lista. Endereço público continua exigindo https, e o endereço que uma empresa escolhe no painel dela não muda. Com a lista vazia, que é o padrão, nada muda. Nenhuma ação é necessária na atualização.

Descoberta de @Villa-Nova-Cont (#5611).
