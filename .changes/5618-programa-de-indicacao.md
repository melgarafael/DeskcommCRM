---
impacto: capacidade_nova
secao: adicionado
titulo: Programa de indicação — link por empresa-cliente e comissão por assinatura paga
---

Quem revende o DeskcommCRM ganhou o programa de indicação que a comunidade pediu (#5618): cada **empresa-cliente** tem o seu link (`SEU-ENDERECO/signup?indica=CODIGO`, código derivado do próprio cadastro, sem tabela nova; o link aparece na tela de plano e cobrança dela) e quem se cadastra por ele nasce **ligado a quem indicou**. A atribuição fica gravada em `organizations.settings.indicacao` no nascimento da empresa nova e vale o **primeiro toque**: um segundo link, ou um recadastro, não rouba a indicação de quem chegou antes. O programa só vale com o módulo **Cobrança** ligado, indicação de empresa suspensa não vale, e falha na atribuição nunca derruba o cadastro — perde-se a comissão, não a conta.

A comissão é calculada sobre **assinatura paga** (estado ativo **e** pagamento já recebido), com **20% do preço do plano** por padrão, em centavos e somada **por moeda** — teste grátis, atraso e cancelamento aparecem na lista com zero, para o sistema não prometer o que não entrou. O **a receber** aparece na tela da empresa-cliente, com as empresas que ela indicou, se cada assinatura está paga e a comissão, sem o dono de nenhuma empresa. A relação completa, com a indicadora, a indicada, o dono de cada uma e a comissão de cada assinatura, fica na aba **Indicações** da área de cobrança, só para quem revende, e cada indicação gravada entra no registro de auditoria do cadastro. O pagamento da comissão continua **fora do sistema**: quem revende confere antes de pagar. Quem cria a conta **pelo Google** não leva a indicação (o código não atravessa a ida e volta do provedor de login) e empresa que já existia não ganha atribuição retroativa; nada muda em quem não usa indicação.

Contribuição de @webtecnica (#5618).
