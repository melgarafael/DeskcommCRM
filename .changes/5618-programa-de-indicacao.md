---
impacto: capacidade_nova
secao: adicionado
titulo: Programa de indicação — link por empresa-cliente e comissão por assinatura paga
---

Quem revende o DeskcommCRM ganhou o programa de indicação que a comunidade pediu (#5618): cada **empresa-cliente** tem o seu link (`SEU-ENDERECO/signup?indica=CODIGO`, código derivado do próprio cadastro, sem tela para gerar e sem tabela nova) e quem se cadastra por ele nasce **ligado a quem indicou**. A atribuição fica gravada em `organizations.settings.indicacao` no nascimento da empresa nova e vale o **primeiro toque**: um segundo link, ou um recadastro, não rouba a indicação de quem chegou antes. Empresa indicando a si mesma é recusada, indicação de empresa suspensa não vale, e falha na atribuição nunca derruba o cadastro — perde-se a comissão, não a conta.

O **a receber** de cada indicador sai pronto: só **assinatura paga** rende (estado ativo **e** pagamento já recebido), com **20% do preço do plano** por padrão, em centavos e somado **por moeda** — teste grátis, atraso e cancelamento aparecem na lista com zero, para o sistema não prometer o que não entrou. O pagamento da comissão continua **fora do sistema**, como a issue decidiu. Quem cria a conta **pelo Google** não leva a indicação (o código não atravessa a ida e volta do provedor de login) e empresa que já existia não ganha atribuição retroativa; nada muda em quem não usa indicação.

Contribuição de @webtecnica (#5618).
