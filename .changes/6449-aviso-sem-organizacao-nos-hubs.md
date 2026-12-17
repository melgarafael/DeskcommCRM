---
impacto: nada_mudou
secao: corrigido
titulo: Conta sem empresa vê o aviso e o link "Configurar minha organização" também em Configurações
---

Quem entrava em `/app` sem organização (a confirmação de e-mail não passou por `/auth/confirm`, quase sempre por causa do template de e-mail padrão do Supabase) via Configurações, CRM, Agente de IA e Análise só com o título, sem explicação. Essas telas agora mostram o mesmo aviso da Caixa de entrada, com o link "Configurar minha organização" para `/get-started`. O guia de instalação na VPS (`docs/deploy-selfhost/README.md`, seção de e-mails de auth) ganhou uma linha com esse caminho.

Nenhuma ação necessária na VPS.
