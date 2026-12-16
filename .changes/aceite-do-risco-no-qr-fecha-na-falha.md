---
impacto: nada_mudou
secao: corrigido
titulo: O aceite do risco no QR fecha quando a configuração não pôde ser lida
---

Com o aceite do risco no QR ligado, a exigência agora fecha quando a configuração da instalação não pôde ser lida: as rotas do QR Code (Conexões e onboarding), a do código de pareamento e a de registrar o aceite respondem 503 com o código `unavailable`, em vez de tratar a leitura que falhou como "não exige" e deixar parear sem o aceite. A falha vai para o log do servidor. Quando a configuração é lida e a exigência está ausente ou desligada, que é o padrão, o fluxo segue exatamente como antes. Nenhuma ação para quem roda a VPS.

A partir do #6384, contribuição de @webtecnica.
