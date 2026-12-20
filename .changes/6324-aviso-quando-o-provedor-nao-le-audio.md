---
impacto: nada_mudou
secao: corrigido
titulo: A tela de Provedores avisa no ponto "Ouvir o áudio do cliente" quando a escada de transcrição não lê áudio
---

Quando a escada de transcrição termina em `nada` e o provedor escolhido para o padrão não tem leitura de áudio, o ponto "Ouvir o áudio do cliente" passa a mostrar o aviso, explicando que notas de voz do cliente não serão transcritas e que falta uma chave de transcrição utilizável (OpenAI ou ElevenLabs). O aviso também aparece no cartão do Modelo padrão enquanto a escolha na tela é a mesma que está gravada — o texto sai da escada já resolvida pelo servidor, e não de uma régua de provedor, então quem transcreve pelo serviço da instalação ou por uma chave OpenAI não vê o aviso.

A assinatura do ChatGPT (`openai-assinatura`) não é anunciada como quem transcreve: o transcritor que o degrau 4 monta para ela fala a Responses API, que recusa a parte de áudio antes da chamada sair da máquina. Com a assinatura como provedor e sem chave de transcrição, a escada fecha em `nada` e o motivo aparece na tela.
