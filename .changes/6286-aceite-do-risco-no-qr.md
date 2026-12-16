---
impacto: capacidade_nova
secao: adicionado
titulo: Aceite opcional do risco antes de ligar um número por QR Code
---

Quem administra a instalação agora pode exigir que a pessoa marque “Li e aceito” o aviso de risco antes de ver o QR Code ou gerar o código de pareamento, tanto em Conexões quanto no onboarding. A opção fica em `/admin/sistema`, nasce desligada e tem texto editável; desligada, o fluxo de pareamento continua exatamente como antes. A API oficial da Meta não passa por esse fluxo.

Com a opção ligada, a caixa marcada e o aceite precisam existir antes de o QR e o código aparecerem, e as rotas do QR e do código também recusam o pedido sem o registro. Cada aceite é gravado em `api_audit_log` como `channel.qr_risk_accepted`, com pessoa, organização, sessão e o texto aceito mais a versão SHA-256 dele — trocar o aviso depois não reescreve o que alguém aceitou. Nenhuma ação para quem roda a VPS.

Contribuição de @webtecnica, a partir da proposta de @julioptdev na issue #6286.
