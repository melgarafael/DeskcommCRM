---
impacto: capacidade_nova
secao: corrigido
titulo: Áudio e vídeo são transcritos pelo serviço de transcrição da instalação mesmo sem chave de IA cadastrada
---

Numa instalação com serviço de transcrição próprio (`TRANSCRIPTION_BASE_URL`), a
organização que não tinha chave de IA para o provedor escolhido ficava sem texto
nas notas de voz: a leitura da credencial falhava antes de o áudio chegar ao
serviço, e a mídia inteira parava.

Agora áudio e vídeo seguem para o serviço de transcrição da instalação mesmo sem
essa chave. No vídeo fica só a transcrição: os quadros, que precisariam do
modelo de imagem, ficam de fora. Imagem continua pedindo a chave de IA, como
antes. Um erro passageiro, como o banco fora do ar, continua sendo tentado de
novo.

Nada a fazer na atualização.

Contribuição de @Villa-Nova-Cont, no PR #5611.
