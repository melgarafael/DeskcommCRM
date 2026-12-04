---
impacto: nada_mudou
secao: corrigido
titulo: O botão "Entrar com Google" some do login e do cadastro quando o Google está desligado na instalação
---

Numa instalação sem o provedor Google configurado, as telas de entrar e de criar
conta mostravam o botão "Entrar com Google" mesmo assim. Quem clicava só então
lia que o Google não está habilitado e precisava voltar para o e-mail e a senha.

Agora as duas telas perguntam à instalação, antes de mostrar o botão, se a
entrada com Google está ligada. Quando a resposta é que está desligada, o botão
não aparece, e no cadastro some junto a frase sobre o plano padrão de quem entra
com Google. Quando não dá para saber (o serviço de autenticação demorou ou não
respondeu), o botão continua aparecendo, como antes, e o clique segue avisando
se o Google não estiver disponível.

O formulário de e-mail e senha não espera essa pergunta: ele aparece na hora, e
só o botão do Google surge um instante depois, quando a resposta chega.

Quem tem o Google ligado não vê diferença, e nada precisa ser configurado.

Contribuição de @uaiads-company, a partir da issue #5504.
