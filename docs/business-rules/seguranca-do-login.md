# Segurança do login

Regras da issue #4743. O mapa é `docs/architecture/limite-de-tentativas-de-login.architecture.json`.

## Conta trancada

- Vinte senhas erradas em 24 horas corridas trancam a conta. A contagem vale para o login, a troca da senha provisória e o aceite de convite, e, onde os ganchos do serviço de login estão ligados, também para quem chama o serviço direto.
- A trava mora em `auth_falhas_de_login`, pelo hash do e-mail apresentado. Sobrevive a reinício e vale igual para e-mail sem conta: a resposta não diz se a conta existe.
- A trava é da senha. A entrada com Google continua funcionando.
- Ela não vence sozinha. Sai quando a pessoa redefine a senha pelo e-mail ou quando alguém destranca.

## Quem destranca

- O administrador da organização, em Equipe, quando a pessoa tem acesso ativo **só ali** e não administra a instalação.
- A conta é uma só na instalação, e destrancar zera também os bloqueios curtos. Por isso quem tem acesso ativo em outra organização, ou administra a instalação, só é destrancado pelo administrador da instalação ou por si mesmo. Senão o administrador de um cliente alternaria erros e destrancamentos contra a senha de quem administra tudo.
- Nesse caso Equipe mostra o selo sem o botão e diz quem destranca, e a API recusa sem dizer quais são as outras organizações. Se a consulta do vínculo ou do papel falhar, também recusa.
- O administrador da instalação destranca qualquer conta em `/admin/users`. Em Equipe, também, desde que tenha provado o segundo fator na sessão, se tiver um, e não esteja acompanhando a empresa.
- O administrador que se trancou e segue conectado em outro aparelho destranca a si mesmo.
- Sem envio de e-mail e sem outra sessão aberta, a saída é o `reset-password.sh` do kit.

Quem sabe só o e-mail de alguém consegue trancar a senha dessa pessoa. É o preço da trava longa, e as saídas acima existem por isso.

## Avisos

- **Conta trancada:** e-mail ao dono (uma vez por trava) e um aviso na Central para cada administrador de cada organização em que a pessoa tem acesso ativo. Destrancar, por qualquer caminho, resolve o aviso. Quando a conta só é destrancada pelo administrador da instalação, o aviso diz isso.
- **Pico de senhas erradas:** mais de 20 em 10 minutos, somando pelo menos duas contas da mesma empresa. Avisa os administradores no máximo uma vez por hora. E-mail que não é de ninguém da empresa não entra na conta.
- **Navegador novo:** e-mail ao dono. O primeiro navegador de cada pessoa só é registrado, então ninguém recebe e-mail por causa da atualização.
- **WhatsApp:** desligado de fábrica, em IA › Aviso no WhatsApp. Usa o número da equipe já configurado ali e só conexão que aceite texto livre.
- Sem envio de e-mail configurado, só o e-mail deixa de sair. A Central avisa e o administrador destranca.

## Últimos acessos

Configurações › Segurança mostra ao administrador as entradas e as senhas erradas de cada pessoa ativa da empresa: últimos 30 dias, a partir da entrada dela na empresa, com data, IP e navegador. A fonte é `api_audit_log`. Vale a mesma regra de quem destranca: os acessos de quem tem acesso ativo em outra organização, ou administra a instalação, só aparecem para a própria pessoa e para o administrador da instalação.

## Verificação humana (captcha)

- Desligada de fábrica. Quem administra a instalação liga em `/admin/sistema`, com Cloudflare Turnstile ou hCaptcha. A tela só grava depois que o desafio é resolvido ali, com as chaves digitadas, porque uma chave errada trancaria quem chegasse à terceira falha.
- É pedida na tela de login depois de 3 senhas erradas na mesma conta (dia UTC) ou no mesmo IP (uma hora). Vale igual para e-mail sem conta.
- Quem confere o token é o app, com falha fechada: provedor fora do ar recusa a tentativa de quem já passou das 3 falhas. Redefinir a senha pelo e-mail zera a contagem da conta.
- Tentativa recusada pela verificação não conta como senha errada.
- **O captcha do próprio serviço de login (GoTrue) fica desligado.** Ele exige token em toda entrada por senha, cadastro e recuperação, sem esperar falhas, e o token só vale uma vez. Se alguém o ligar, a tela de login avisa e ninguém entra por senha.
- A verificação protege a tela. Quem chama o serviço de login direto não passa por ela: ali valem o limite por conta e a trava de vinte falhas.

## Segundo fator dos administradores

- O padrão continua sendo não exigir. Configurações › Segurança avisa o administrador que entra só com a senha.
- O passo da equipe, na primeira configuração da empresa, pergunta se os administradores devem ter a verificação em duas etapas. A caixa vem desmarcada. Marcada, vale a mesma regra de Configurações › Segurança, com 7 dias de carência, para ninguém cair num bloqueio logo depois de configurar a empresa.
