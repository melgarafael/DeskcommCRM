---
impacto: nada_mudou
secao: corrigido
titulo: Assinatura do ChatGPT ouve áudio do cliente e a tela de Provedores avisa quando o provedor escolhido não lê áudio
---

Com a assinatura do ChatGPT, o agente não ouvia as notas de voz do cliente: a escada de transcrição não reconhecia o provedor `openai-assinatura` e, sem chave de API da OpenAI ou do ElevenLabs, terminava em `nada`. Agora o degrau da organização reconhece o provedor da assinatura e transcreve pelo serviço conectado.

A tela de Provedores passou a mostrar um aviso no ponto de configuração quando o provedor escolhido não tem leitura de áudio, sem bloquear a escolha; o ponto "Ouvir o áudio do cliente" também explica que notas de voz não serão transcritas enquanto faltar uma chave de transcrição. Nenhuma chave nova é exigida de quem já usa a assinatura.
