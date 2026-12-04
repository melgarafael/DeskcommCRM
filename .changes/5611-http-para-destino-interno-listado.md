---
impacto: capacidade_nova
secao: alterado
titulo: Whisper local e motor de prospecção local na rede interna funcionam em produção sem https
---

Um serviço de transcrição (TRANSCRIPTION_BASE_URL) ou um motor de prospecção local (PROSPECTING_LOCAL_HTTP_URL) rodando ao lado do app costuma responder em http puro. Mesmo com o endereço liberado em Administração › Destinos internos, ele era recusado em produção com o motivo "precisa de https". Agora, para endereços configurados pela instalação, o http é aceito quando o endereço é um IP, ou o nome de um serviço da própria instalação sem ponto (como `whisper`), e todo endereço para o qual ele aponta é interno e está na lista. Nome com ponto (como `whisper.suaempresa.com`) e endereço público continuam exigindo https, e o endereço que uma empresa escolhe no painel dela não muda. Com a lista vazia, que é o padrão, nada muda. Nenhuma ação é necessária na atualização.

Descoberta de @Villa-Nova-Cont (#5611).
