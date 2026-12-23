---
impacto: nada_mudou
secao: alterado
titulo: Limite de tentativas de senha e de verificação em duas etapas no serviço de login do servidor único
---

Quem erra a senha ou o código de verificação várias vezes seguidas espera alguns minutos para tentar de novo. No servidor único (CRM e Supabase na mesma VPS), o serviço de login usa a mesma régua da tela: 5 erros de senha pedem 5 minutos de espera, 10 no mesmo dia pedem 30, e 3 códigos errados pedem 1 minuto. Trocar a senha por «Esqueci a senha» libera a conta na hora. O kit cuida disso sozinho.

No servidor único, o link dos e-mails de confirmação e de redefinição de senha vale por 1 hora. Depois disso, use «Esqueci a senha» ou faça o cadastro de novo para receber outro.

O código de recuperação tem limite de tentativas, e cada código recusado aparece na auditoria.

Com o Supabase na nuvem, veja a recomendação «Limite de tentativas de login» em `docs/deploy-selfhost/README.md`. Você não precisa fazer nada para continuar usando o sistema.
