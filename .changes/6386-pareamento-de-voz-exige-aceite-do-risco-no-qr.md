---
impacto: nada_mudou
secao: corrigido
titulo: O pareamento de chamada de voz também exige o aceite do risco no QR Code
---

Com a opção "Exigir aceite do risco no pareamento por QR Code" ligada em `/admin/sistema`, o pareamento de **chamada de voz** agora entra na mesma exigência das rotas de canal: a tela de Conexões mostra o aviso e a caixa "Li e aceito o aviso de risco acima" antes do botão "Parear chamada de voz", e o botão só é liberado depois do aceite gravado no servidor com o hash do texto exibido.

A rota `POST /api/v1/voice/sessions/pair` recusa o pedido sem o aceite (409 `qr_risk_acceptance_required`) e fecha com 503 quando não consegue ler a configuração da instalação — antes de chamar o WaCalls. O aceite é registrado por `POST /api/v1/voice/sessions/qr-risk-acceptance` em `api_audit_log` como `voice.qr_risk_accepted`, com pessoa, organização, o texto aceito e o SHA-256 dele; trocar o aviso depois não reescreve o que alguém aceitou. Com a opção desligada, que é o padrão, o pareamento de voz continua exatamente como antes. Nenhuma ação para quem roda a VPS.
