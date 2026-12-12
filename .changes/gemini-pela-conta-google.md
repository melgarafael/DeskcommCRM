---
impacto: nada_mudou
secao: adicionado
titulo: O Gemini pela conta Google entra como provedor por assinatura
---

Gemini pela conta Google (Cloud Code Assist) como provedor próprio, `google-assinatura`: a conta se conecta por OAuth no painel de Credenciais e o agente usa a cota do Code Assist. Fica desligado sem `GOOGLE_CODE_ASSIST_CLIENT_ID`/`GOOGLE_CODE_ASSIST_CLIENT_SECRET` — o app OAuth é de cada instalação. A assinatura AI Pro do aplicativo continua não rendendo cota de API: quem precisa de volume usa a chave do AI Studio (provedor `google`).
