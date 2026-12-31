# Segurança do login

Regras da issue #4743. O mapa é `docs/architecture/limite-de-tentativas-de-login.architecture.json`.

## Conta trancada

- Vinte senhas erradas em 24 horas corridas trancam a conta. A contagem vale para o login, a troca da senha provisória e o aceite de convite, e, onde os ganchos do serviço de login estão ligados, também para quem chama o serviço direto.
- A trava mora em `auth_falhas_de_login`, pelo hash do e-mail apresentado. Sobrevive a reinício e vale igual para e-mail sem conta: a resposta não diz se a conta existe.
- A trava é da senha. A entrada com Google continua funcionando.
- Ela não vence sozinha. Sai quando a pessoa redefine a senha pelo e-mail ou quando alguém destranca.

## Quem destranca

- O administrador de qualquer organização em que a pessoa tem acesso **ativo**, em Equipe. A conta é uma só na instalação, então destrancar vale para todas as organizações dela.
- Vale também quando a pessoa administra a instalação. Destrancar não dá acesso a ninguém: devolve o direito de tentar a senha.
- O administrador da instalação destranca qualquer conta em `/admin/users`.
- O administrador que se trancou e segue conectado em outro aparelho destranca a si mesmo.
- Sem envio de e-mail e sem outra sessão aberta, a saída é o `reset-password.sh` do kit.

Quem sabe só o e-mail de alguém consegue trancar a senha dessa pessoa. É o preço da trava longa, e as saídas acima existem por isso.
