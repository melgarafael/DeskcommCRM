---
impacto: nada_mudou
secao: corrigido
titulo: Os sete rótulos do detalhe da auditoria falam o idioma da tela
---

No detalhe de um registro da Auditoria, o quadro de dados extras e o cartão «Quem fez» mostravam sete rótulos em inglês com a tela em português ou espanhol: «Resource Type», «Resource ID», «Bypassed RLS», «Actor IP», «User Agent», «User ID» e «Email». Agora saem por `t()` — «Tipo de recurso», «ID do recurso», «Ignorou o RLS», «IP de quem fez», «Navegador», «ID do usuário» e «E-mail» em pt-BR; «Tipo de recurso», «ID del recurso», «Ignoró el RLS», «IP de quien lo hizo», «Navegador», «ID del usuario» e «Correo» em espanhol. Só o rótulo mudou: os valores, o link do recurso, o mascaramento do e-mail (`maskEmail`) e a regra de «Ignorou o RLS» continuam iguais. As três issues (#5941, #5942 e #5943) foram juntadas num PR só porque são o mesmo quadro da mesma tela e mexeriam no mesmo arquivo, no mesmo teste e nas mesmas chaves do dicionário.

Crédito: @webtecnica.
