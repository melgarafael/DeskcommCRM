# Cobrar os seus clientes

Com a **Stripe**, o **Asaas**, o **Efi Bank** ou o **Polar** conectados, o próprio DeskcommCRM cobra cada empresa-cliente,
avisa quem atrasou, suspende quem não paga e libera quem pagou. A cobrança vem **desligada**
em toda instalação: quem não revende nunca a vê.

Sem provedor conectado (Pix direto, transferência), ligue a cobrança mesmo assim e confirme cada
pagamento com **Registrar pagamento** ([abaixo](#dar-prazo-isentar-e-acompanhar)); o
[caminho manual](#caminho-manual), no fim, é para quem não liga a cobrança.

O desenho e as decisões estão na spec
[`../superpowers/specs/2026-09-29-cobranca-do-revendedor-design.md`](../superpowers/specs/2026-09-29-cobranca-do-revendedor-design.md)
e na [ADR-0004](../adr/0004-cobranca-do-revendedor.md).

## Stripe, Asaas, Efi Bank ou Polar

| | Stripe (conta Brasil) | Asaas |
|---|---|---|
| Desde a versão | 1.78.0 | 1.79.0 |
| Como o cliente paga | Cartão recorrente, cobrado sozinho todo mês. É o único meio testado no sistema. Não tem Pix | **Pix, boleto ou cartão**, escolhido na fatura a cada cobrança. Não é débito automático: o cliente paga cada fatura |
| O que o cliente informa | Os dados do cartão, na página da Stripe | O **CPF ou CNPJ** de quem paga, antes de assinar. Vai direto para o Asaas e não fica guardado no sistema |
| Trocar cartão e ver faturas | Botão **Gerenciar pagamento** (portal da Stripe) | Não há portal: o cliente abre a fatura de cada mês |
| Nota fiscal | O DeskcommCRM não emite | O DeskcommCRM não emite; a emissão, se você quiser, é no painel do Asaas |
| Preço mínimo do plano | R$ 5,00 | R$ 5,00 |

**Efi Bank.** Boleto **recorrente** com link de pagamento do próprio Efi, que também aceita Pix e
cartão na página dele. O cliente paga cada fatura; não é débito automático. Diferenças que
importam: o Efi **não tem cadastro de cliente** (o pagador é informado na página dele, a cada
fatura), **não tem portal** (gerenciar é abrir a fatura aberta) e **não aplica troca de plano** na
assinatura — a troca passa a valer no próximo ciclo assistido, e a tela diz isso. O aviso de
pagamento **não é cadastrado no painel do Efi**: a URL e o token viajam em cada cobrança criada
por esta instalação, então não há passo manual e não há o que colar no painel dele. **Ele cobra só em
real**: com o Efi conectado, plano em dólar ou euro é recusado na criação, como no Asaas.

**Polar.** Cartão recorrente **em dólar**, cobrado sozinho todo mês, para quem vende a empresas
fora do Brasil. O Polar é o *merchant of record*: a venda é dele, e é ele quem emite o recibo e
cuida dos impostos. Diferenças que importam: o sistema **só cria plano em dólar** com o Polar
conectado (plano em real ou euro é recusado na criação); cada plano vira um **produto privado** no
Polar, criado no primeiro **Assinar** e mantido com o preço do plano; **Gerenciar pagamento** abre o
portal do cliente do Polar; e o Polar **não deixa expirar** um link de pagamento pela API — ele
vence sozinho 24 h depois de criado (veja [Trocar de plano](#trocar-de-plano)). O e-mail do
cliente é único dentro da organização do Polar: se o administrador de uma empresa já é cliente de
**outra** empresa desta instalação no Polar, a assinatura é recusada em vez de misturar as duas.

Vende para pequena empresa brasileira que paga no Pix ou no boleto? **Asaas** (fatura avulsa) ou
**Efi Bank** (boleto recorrente). Cliente que
prefere cartão no automático? **Stripe.** Cliente fora do Brasil, pagando em dólar? **Polar.** Uma instalação trabalha com um provedor por vez.
Trocar de provedor só é possível enquanto nenhuma empresa paga de verdade pelo provedor atual:
depois disso a tela recusa, para não deixar essas assinaturas sem leitura.

## Antes de começar

- O sistema num endereço **https público**. Os provedores só avisam pagamento num
  endereço assim; com o domínio errado, a tela da Conexão avisa e não deixa conectar. O
  endereço vem da instalação (`NEXT_PUBLIC_APP_URL` no `.env`), não do navegador.
- O **envio de e-mail** configurado (painel › E-mail). Sem ele, os avisos de atraso aparecem
  só dentro do sistema.
- A chave de cifra do servidor (`AI_CRED_AES_KEY`), que o instalador já gera. Sem ela a
  Conexão recusa, porque a chave do provedor é guardada cifrada.

## Ligar e conectar

1. **Ligar.** Painel › **Recursos opcionais** › **Cobrança dos seus clientes**. O item
   **Cobrança** aparece no menu do painel. As empresas que já existem ficam **isentas**:
   você escolhe quem passa a pagar.
2. **Conectar.** **Cobrança** › aba **Conexão** › campo **Provedor**. Comece **sempre pela
   chave de teste**.

### Stripe

1. Na Stripe, em **Desenvolvedores › Chaves de API**, copie a chave de teste (`sk_test_` ou
   `rk_test_`).
2. Cole em **Chave secreta** e clique em **Testar e conectar**.
3. Aparecem o selo **MODO DE TESTE** e "Os avisos de pagamento chegam em …". O sistema
   cadastra o aviso de pagamento (o webhook) na Stripe sozinho.

Uma chave restrita (`rk_`) precisa de escrita em **produtos**, clientes, assinaturas, checkout,
portal e avisos (webhooks), e de leitura de faturas. O "Testar e conectar" lê clientes e cadastra
o portal e o aviso de pagamento, mas não toca em produtos: uma chave sem **produtos** conecta, e o
erro só aparece quando o primeiro cliente clica em **Assinar**, porque é no checkout que o sistema
cria o produto do plano na Stripe.

### Asaas

1. Comece pela conta de **sandbox** do Asaas (a conta de testes, em que nenhum pagamento é real). Em **Integrações › Chaves de API**, copie a
   chave: a de sandbox começa com `$aact_hmlg_` e a de produção com `$aact_prod_`. É pelo
   começo da chave que o sistema sabe se é teste.
2. Cole em **Chave de API do Asaas** e clique em **Testar e conectar**.
3. Aparecem o selo **MODO DE TESTE**, "Chave conectada" com só os 4 últimos caracteres e
   "Os avisos de pagamento chegam em …". Normalmente o sistema cadastra o aviso no Asaas
   sozinho, pela API.
4. Se aparecer o quadro **"Falta um passo: cadastre o aviso de pagamento no Asaas"**, siga-o:
   no Asaas, **Integrações › Webhooks** › **Adicionar** (ou edite o aviso que já tiver o mesmo
   endereço e troque só o token), preencha os campos como o quadro mostra, cole a **URL do
   aviso** e o **Token de autenticação**, marque os eventos listados e clique em **Pronto, já
   cadastrei**. O token aparece **uma vez só**: se sair da tela sem copiá-lo, conecte de novo.

### Efi Bank

1. No painel do Efi, em **Aplicações**, abra (ou crie) a aplicação e habilite a **API de Cobranças**.
   Homologação e produção são **pares diferentes** de Client-Id/Client-Secret: a credencial de
   homologação só vale no ambiente de teste, e vice-versa.
2. Monte a credencial no formato `ambiente:client_id:client_secret` — por exemplo
   `teste:1a2b3c4d5e6f:9f8e7d6c5b4a` — e cole em **Credencial do Efi**.
3. Clique em **Testar e conectar**. O sistema autentica em `/v1/authorize` (OAuth2) e mostra o selo
   **MODO DE TESTE** com só os 4 últimos caracteres do segredo.
4. Aparece o quadro **"O aviso de pagamento no Efi"** com a URL e o token: **não há nada a cadastrar
   no painel do Efi**. Eles são levados em cada cobrança criada por esta instalação, e o token fica
   guardado para conferir quem chamou.

Se a credencial estiver errada, o Efi responde 401 e a tela diz para conferir o par
(Client-Id/Client-Secret) daquele ambiente — os outros provedores seguem intactos.

### Polar

1. Comece pelo **sandbox** do Polar (`sandbox.polar.sh`), que é uma conta **separada** da de
   produção: crie a organização lá também. Nas configurações da organização, em **Access Tokens**
   (o token de **organização**, que começa com `polar_oat_`), crie um token com estes acessos:
   - leitura e escrita em `customers`, `products`, `checkouts`, `subscriptions`,
     `customer_sessions` e `webhooks`;
   - leitura em `orders`.
2. Em **Provedor**, escolha **Polar**; em **Ambiente**, **Sandbox**. O token de teste e o de
   produção começam do mesmo jeito, então é este campo que diz ao sistema onde ele vale.
3. Cole em **Token de organização do Polar** e clique em **Testar e conectar**. Aparecem o selo
   **MODO DE TESTE** e "Os avisos de pagamento chegam em …": o sistema cadastra o aviso de
   pagamento (o webhook) no Polar sozinho e guarda o segredo dele cifrado.

Se o token for de um ambiente e o campo **Ambiente** disser o outro, o Polar recusa o token e a tela
diz para conferir os dois. O **Testar e conectar** lê clientes e cadastra o aviso de pagamento, mas
não toca em produtos nem em checkout: um token sem esses acessos conecta, e o erro só aparece
quando o primeiro cliente clica em **Assinar** — como na chave restrita da Stripe.

**O checkout no idioma da empresa.** O sistema pede ao Polar o checkout na língua da empresa
(espanhol, português ou inglês), e o Polar guarda essa língua no cliente para o portal. Só funciona
com a tradução ligada no Polar: **Settings › Preview Features › Localized Checkout**. Desligada, o
checkout sai em inglês, seja qual for o idioma da empresa.

**Os dias de teste grátis.** O Polar conta o teste em dias inteiros, a partir do pagamento: o
sistema manda os dias que faltam do teste da empresa, arredondados para cima (o plano de 7 dias,
com o link gerado na hora, chega como 7).

**Os e-mails do Polar saem em inglês.** Ele traduz o checkout e o portal, mas não os e-mails dele. O
que mais importa é o do fim do teste: 3 dias antes da primeira cobrança, o sistema manda o seu, no
idioma da empresa, com o dia, o valor e como cancelar (e deixa o mesmo aviso na Central). Com ele no
ar, desligue o do Polar em **Settings › Customer Notifications**, no item da conversão do teste, para o
cliente não receber dois. Os recibos continuam sendo os do Polar: é ele o vendedor.

Quem avisa o pagador é a régua do sistema, e ele pede ao Asaas que não mande os avisos dele.
Mesmo assim, quem paga pode receber também o aviso padrão do Asaas: na conta de testes, a
configuração de avisos do cliente continuou ligada (8 de 8 avisos com algum canal, em
`evidence/cobranca-asaas/smoke-asaas.txt`), e se o aviso chega mesmo não foi medido. Se
incomodar, desligue os avisos desse cliente no painel do Asaas.

## Planos

Aba **Planos**:

| Campo | O que saber |
|---|---|
| Nome do plano | Até 60 caracteres |
| Preço (R$) | A partir de R$ 5,00 |
| Intervalo de cobrança | Mensal ou Anual |
| Dias de teste grátis | De 0 a 90; o padrão é 14. **0 = entrada paga:** a empresa que nasce nesse plano fica suspensa até o provedor confirmar o primeiro pagamento |
| Máximo de pessoas | Vazio = sem limite |
| Máximo de números conectados | Vazio = sem limite |
| Teto de uso de IA por mês (US$) | O gasto com as duas chaves entra na soma do mês. Ao atingir o teto, só param as chamadas com a chave da instalação |

- **Salvar plano** grava. Depois, no plano que quem se cadastra sozinho deve ganhar, clique em
  **Usar no cadastro** (o plano padrão).
- Com a cobrança ligada, **toda empresa nova nasce com plano**: o que a pessoa escolhe na tela de
  cadastro (a lista mostra os planos visíveis às empresas e já vem marcada no padrão) ou, sem
  escolha (entrada pelo Google, integração), o padrão.
- **Sem plano padrão, mas com planos visíveis às empresas:** o "Entrar com Google" some da tela
  de cadastro, o cadastro sem plano é recusado e a integração (`/api/v1/tenants/provision`)
  recebe `409 plano_obrigatorio`. A aba Planos avisa quando você está nessa situação. Quem
  entra pela primeira vez com o Google pela tela de login escolhe o plano na tela seguinte.
- **Sem plano nenhum** (nenhum padrão e nenhum visível às empresas): tudo como antes da cobrança
  por plano — quem se cadastra sozinho fica **isento** (usa de graça e sem limite) e o Google
  aparece.
- O preço e o intervalo de um plano **travam** quando alguém o assina. Para mudar, arquive e crie
  outro.
- Plano negociado com um só cliente: **Esconder das empresas**. Ele ganha o selo "Só você
  atribui", e a empresa não o vê nem o escolhe.

### Modelos de IA nos planos

**Qual chave o agente usa?** A cada chamada, o sistema verifica o provedor do modelo escolhido.
Se a empresa tem uma chave própria (BYOK) ativa e validada para esse provedor, o agente usa essa
chave. Caso contrário, usa a chave da instalação para o mesmo provedor, se disponível.
Não é preciso esgotar uma chave para começar a usar a outra.

**Exemplo com teto de US$ 10 por mês.** A empresa cadastrou uma chave da Anthropic e usa a
OpenAI com a chave da instalação. Neste mês, gastou US$ 7 com a Anthropic e US$ 3 com a OpenAI.
A soma atingiu o teto de US$ 10. Até virar o mês, o plano bloqueia as próximas chamadas à
OpenAI com a chave da instalação. As chamadas à Anthropic com a chave da empresa continuam.

A lista **Modelos de IA incluídos nos planos** (em **Cobrança › Planos**) é **única para todos os
planos**. Ela controla quais modelos as empresas podem escolher usando a chave de IA da sua
instalação:

- **Nenhum modelo marcado:** não há limite — as empresas podem escolher qualquer modelo que a chave
  da instalação alcance.
- **Exemplo prático:** você marca só os modelos mais econômicos (por exemplo, `GPT-5.6 Luna` ou
  equivalente barato) na lista dos planos. Todas as empresas com plano ativo usam esses modelos com
  a sua chave, dentro do **Teto de uso de IA por mês (US$)** de cada plano.
- **O que a empresa vê quando tenta outro modelo:** no seletor do agente, os modelos fora da lista
  aparecem com o selo **"Pede chave própria"**, e tentar publicar um agente com modelo fora da lista
  (sem chave própria) é recusado.
- **Três saídas quando uma empresa precisa de outro modelo:**
  1. Escolher um modelo da lista incluída nos planos.
  2. A empresa cadastrar uma chave própria daquele provedor. Com essa chave, ela pode usar
     modelos fora da lista. O gasto entra na soma do mês, mas o teto do plano não bloqueia
     essas chamadas.
  3. Você liberar o modelo só para aquela empresa em **Empresas › [Empresa]**, no quadro
     **Modelos de IA só para esta empresa**. A sua chave paga e o gasto entra no teto de uso de IA
     do plano dela (com um modelo mais caro, o teto chega antes).
- **O que fica fora da regra:** o modelo padrão de nascimento do produto, empresas sem plano
  (isentas) e instalações com a cobrança desligada.
- **Prazo de transição (01/02/2027):** agentes que já estavam atendendo com um modelo fora da lista
  antes de **30/12/2026** seguem funcionando, com aviso na Central, até **01/02/2027**. A partir
  dessa data, precisam usar um modelo incluído, ter liberação extra na empresa ou cadastrar chave
  própria.

### Página de vendas e link de cadastro

O caminho que já funciona: a página de vendas fica no domínio principal
(`https://SEUDOMINIO.com`) e o CRM num subdomínio (`https://crm.SEUDOMINIO.com`). Em cada
plano, o botão da página de vendas aponta para o cadastro já com o plano escolhido, pelo
endereço absoluto do CRM: `/signup?plano=ID_DO_PLANO`.

Para pegar esse link sem abrir o banco, use **Copiar link de cadastro**, ao lado de cada plano
em **Cobrança › Planos**. O botão copia o endereço absoluto do cadastro com o id daquele plano
(o mesmo que o botão do site usa). O botão só aparece em plano oferecido às empresas e não
arquivado, que são os únicos que o cadastro aceita. Quem abre o link cai em `/signup` com o plano já marcado no
seletor; o próprio `?plano=` escolhe a moeda do plano, então não é preciso juntar `?moeda=` —
`/signup?moeda=USD` continua servindo para filtrar pela moeda sem escolher plano.

## Vender pelo seu site, antes do cadastro (Polar)

Com o **Polar** conectado, o botão do seu site pode ir **direto ao pagamento**. A pessoa põe o cartão,
começa o teste grátis do plano e a conta nasce sozinha:

1. Em **Planos**, deixe o plano **visível às empresas** e clique em **Copiar link de compra**. É esse
   link que vai no botão do site. Se houver um só plano visível (ou um padrão visível), basta
   `https://SEU-DOMINIO/comprar`.
2. Quem clica cai no checkout do Polar, no idioma do navegador, com os dias de teste do plano. No teste
   nada é cobrado no dia: a primeira cobrança sai quando ele acaba, se a pessoa não cancelar.
3. Com o cartão confirmado, o sistema cria a empresa (idioma, moeda e fuso pelo país do pagamento),
   liga a assinatura e manda um **e-mail para criar a senha**. A pessoa entra e cai no assistente que
   conecta o WhatsApp e monta o atendente.

O que saber:

- **Pagar não abre a conta sozinho.** O Polar não confere se o e-mail digitado é mesmo de quem pagou,
  então a entrada é sempre pelo e-mail. Se ele não sair (instalação sem e-mail configurado), a tela
  manda a pessoa para **Criar minha senha**.
- **Fechou a aba depois de pagar?** O aviso do Polar cria a conta do mesmo jeito.
- **O e-mail já tem conta aqui:** o sistema não cria outra empresa nem liga o pagamento sozinho. O aviso
  aparece como erro na **Visão geral**. Para ligar, no Polar, abra o cliente e ponha em **External ID**
  o id da empresa (está no endereço do painel dela, em Tenants); depois, reenvie o aviso da assinatura
  em **Settings › Webhooks**.
- **Só quer entrar quem paga?** Ponha o cadastro em **só por convite**: a tela de cadastro passa a
  oferecer **Começar meu teste grátis**, que leva ao pagamento.
- **Só plano visível se compra por link.** O que está em "Só você atribui" responde que o link não está
  disponível, mesmo com o id certo.
- **Anuncia na Meta?** O pagamento acontece no Polar, então o pixel do seu site só vê o clique no botão.
  Acrescente ao link os cookies do pixel, `?fbc=<_fbc>&fbp=<_fbp>` (ou `&fbc=…` se o link já tem
  `?plano=`): eles seguem nos metadados da assinatura e das faturas do Polar (`meta_fbc`, `meta_fbp` e
  `navegador`). Com um webhook do Polar apontado para o seu site, você avisa a Meta do teste iniciado e
  da primeira cobrança, ligados ao anúncio certo. Sem esses parâmetros, nada da pessoa é guardado.

## Testar e publicar

1. Crie uma empresa de teste com outro e-mail seu e, em **Plano de cobrança**, escolha um plano.
2. Abra o convite numa janela anônima, vá em **Configurações › Plano e cobrança** e assine:
   - **Stripe:** clique em **Assinar** e pague com o cartão de teste `4242 4242 4242 4242`,
     qualquer validade futura e qualquer CVC.
   - **Asaas:** preencha **CPF ou CNPJ de quem paga** (sem documento válido o botão fica
     desligado), clique em **Assinar** e depois em **Abrir a fatura**. Confirme o pagamento de
     teste pelo sandbox, volte e clique em **Já paguei**: Pix confirma em minutos, boleto em
     até 1 dia útil.
   - **Efi Bank:** clique em **Assinar**, escolha **boleto** (ou cartão) na página do Efi e pague
     no ambiente de homologação; volte e clique em **Já paguei**. O boleto de homologação não é
     liquidado automaticamente, então use o simulador do próprio Efi ou o cartão de teste dele.
   - **Polar:** clique em **Assinar** e pague na página do Polar com o cartão de teste
     `4242 4242 4242 4242` (ou a opção de banco do sandbox). O teste grátis do plano vira o *trial*
     do Polar, em dias inteiros, e o Polar registra um pedido de US$ 0 que **não** conta como pagamento.
3. Em **Cobrança › Visão geral**, a lista "Primeira cobrança: o que falta" mostra o que ainda
   falta.
4. Deu certo? Volte à **Conexão** e troque pela credencial de produção (`sk_live_`/`rk_live_`,
   `$aact_prod_`, `producao:client_id:client_secret` ou, no Polar, o token da organização de
   produção com **Ambiente** em **Produção**). Até lá, clientes reais **não conseguem pagar**, e uma faixa avisa disso. Se
   alguma empresa assinou em teste, a tela avisa que ela volta para o teste grátis; confirme em
   **Publicar mesmo assim**.

A compra de teste pela tela foi provada contra a Stripe de verdade, em modo de teste. Com o
Asaas, ela foi provada contra a conta de testes do Asaas por programa e, pela tela, contra um
simulador do Asaas; a compra **pela tela** contra a conta de testes de verdade ainda não foi
feita. (Para quem audita: o teste de tela da Stripe passou em 08/10/2026, commit `f2a65a7ae`; o
do Asaas é `scripts/smoke-asaas.ts` e `tests/e2e/cobranca-asaas.spec.ts`.) Com o Polar, o
adaptador foi provado contra o sandbox de verdade por programa em 21/12/2026 (`scripts/smoke-polar.ts`:
aviso, cliente, produto privado, checkout com teste grátis pago, troca agendada, portal, ajuste avulso
e cancelamento no fim) e, pela tela, contra um simulador do Polar (`tests/e2e/cobranca-polar.spec.ts`).
O aviso do próprio Polar também chegou a uma instalação com https público, conferido pela
assinatura; a primeira cobrança de um cartão real, no fim do teste, ainda não foi medida.

## A régua

Aba **Régua** › **Dias de tolerância** (de 5 a 30, padrão 7) › **Salvar régua**.

| Quando | O que acontece |
|---|---|
| Dia 0 | Aviso de pagamento não identificado, com o link para pagar |
| Dia da tolerância menos 2 | Aviso final, com a data da suspensão |
| Dia da tolerância, e pelo menos 48 h depois do aviso final | A empresa é suspensa |
| Pagou | Volta a funcionar sozinha, na hora, sem disparar o que ficou parado |

Também sai um aviso 3 dias antes do fim do teste grátis, e a empresa suspensa que continua
devendo recebe um lembrete por semana. Teste grátis vencido sem pagamento entra na régua como
atraso. Os avisos vão por e-mail, com a **marca da empresa-cliente**, para cada administrador
dela, aparecem na Central e numa faixa no topo do sistema. Quem não administra a empresa vê só
um aviso para chamar quem administra.

Suspender **cala** a IA e os envios da empresa. As mensagens que chegam continuam guardadas, e
ao reativar nada sai em rajada.

## Trocar de plano

A troca vale para a empresa (Configurações › Plano e cobrança › **Trocar de plano**) e para
você (Tenants › empresa › card Cobrança › **Trocar plano**). As regras:

- **No teste grátis**, a troca vale na hora.
- **Depois do teste, a empresa sobe de plano:** ela paga na hora a diferença proporcional aos
  dias que faltam no período. O plano novo e os limites dele valem quando o provedor confirma
  esse pagamento (Pix e cartão: minutos; boleto: até 1 dia útil), e a data da renovação não muda.
  A cobrança da diferença vale até o fim do período em que foi feita: não paga até lá, ela é
  cancelada no provedor; paga depois disso, o plano novo só vale a partir da próxima renovação
  paga. Diferença abaixo de R$ 5,00 (perto do fim do período) não é cobrada: a troca fica
  agendada para a renovação.
- **Com uma diferença esperando pagamento**, escolher outro plano cancela essa cobrança no
  provedor. Se ela já foi paga, a troca é recusada por alguns minutos, enquanto o plano pago é
  aplicado.
- **Descer de plano** fica **agendado** e vira na próxima cobrança paga, sem crédito do que
  sobrou. A próxima fatura já sai com o preço novo.
- **Você (o dono) trocando o plano depois do teste**, para cima ou para baixo, também fica
  agendado: plano negociado não paga diferença.
- **Em atraso**, ou com o teste vencido sem assinatura, a troca é recusada: regularize antes.
- **No Efi Bank**, a troca **não é aplicada na assinatura** (o Efi só edita assinatura de cartão, e
  aqui o checkout é link): o preço novo passa a valer no próximo ciclo assistido pela régua, e a
  Visão geral registra `preco_no_provedor: recusado` na auditoria do ciclo.
- **No Polar**, a troca fica gravada na assinatura e vale na **próxima renovação**, sem cobrança
  proporcional do Polar (a diferença de quem sobe de plano é cobrada pelo sistema, como nos
  outros). A Visão geral confere o preço da troca agendada, não o do período atual.
- **No Asaas**, com a mensalidade do período ainda em aberto, a troca é recusada até o pagamento
  ser confirmado.
- **Só entre planos com o mesmo intervalo.** Mensal para anual (ou o contrário) é recusado:
  cancele e assine o plano novo.
- **Com um link de pagamento ainda em aberto** no teste grátis, o sistema expira o link antigo no
  provedor e a troca vale; se não conseguir expirá-lo, recusa até o link ser pago ou vencer. No
  **Polar** isso é a regra, não a exceção: ele não expira link pela API, então a troca é recusada
  até o link ser pago ou vencer (24 h depois de criado).
- **Uso acima do plano novo** (pessoas ou números a mais) é recusado, com a lista do que remover.
- A empresa só escolhe planos oferecidos a ela; o plano negociado, só você atribui.

## Mandar o link de pagamento para a empresa

Quando a empresa não vai entrar no sistema para assinar (o cliente pediu "me manda o Pix"), gere
o link por ela: **Tenants** › empresa › card **Cobrança** › **Gerar link de pagamento**, e mande
pelo WhatsApp com **Copiar link de pagamento**. O botão aparece em toda assinatura que ainda não
está **Em dia**: no teste grátis, em atraso ou cancelada. Empresa isenta não tem o botão
(atribua um plano antes).

- **No Asaas**, a primeira vez pede o **CPF ou CNPJ de quem paga**, já preenchido com o CNPJ do
  cadastro quando ele confere. O documento vai direto ao Asaas e não fica guardado no sistema.
- **O cliente no provedor nasce com o e-mail do administrador mais antigo da empresa**, nunca o
  seu nem o de outro dono da instalação, mesmo que você ainda apareça como administrador dela
  (empresas criadas antes de 12/09). Na primeira vez, empresa sem outro administrador com e-mail
  é recusada. São dois casos:
  - **a empresa que você acabou de criar para outra pessoa:** até o convite ser aceito, o único
    administrador dela é você, de forma provisória. Gere o link depois do aceite;
  - **a empresa em que o único administrador é você mesmo:** a recusa não passa sozinha.
    Convide um administrador da empresa em Equipe e gere o link depois que ele aceitar.

  Depois que o cliente existe no provedor, o e-mail não é mais pedido e a recusa não acontece.
- **Clicar de novo devolve o mesmo link** enquanto ele vale. Com a fatura já aberta no
  provedor, o botão devolve o link dela, sem criar outra assinatura. No Asaas, depois do aviso
  do provedor, a empresa vê o mesmo link em Configurações › Plano e cobrança › **Pagar agora**.
  Na Stripe ela não vê o link: o **Assinar** dela abre a mesma sessão enquanto ela vale.
- **Na Stripe e no Polar, o link vale 24 horas.** Passou disso, gere de novo.
- **Trocar o plano no teste grátis** expira o link aberto: gere outro depois da troca. No Polar o
  link não expira pela API, então a troca espera ele ser pago ou vencer.
- **Não crie link de checkout fixo por plano no painel do provedor** (no Polar, *Checkout Links*):
  ele não diz qual empresa pagou, e o sistema não tem como liberá-la sozinho. O link certo é o
  que o sistema gera, um por empresa. Para vender a quem ainda não tem conta, use o **Copiar link
  de compra** (seção acima).
- **O link gerado com a chave de teste morre ao publicar.** Gere de novo depois de trocar pela
  chave de produção.
- **Quem paga pela Stripe volta para a tela de login** do sistema, e não para uma página de
  "pagamento recebido". O pagamento não depende dessa volta: a confirmação vem do aviso do
  provedor. Avise o cliente para fechar a aba depois de pagar.

## Dar prazo, isentar e acompanhar

Em **Tenants** › empresa › card **Cobrança**:

- **Registrar pagamento** (só sem provedor conectado): valor recebido, dia do pagamento e
  referência opcional. A assinatura fica ativa até o fim do período do plano (um mês ou um ano);
  pagar antes do vencimento soma a partir do vencimento atual, e o mesmo pagamento registrado duas
  vezes não soma de novo. Quando o período acaba, a régua avisa e suspende como num atraso.
- **Dar prazo até** [data] › **Dar prazo**: até 60 dias.
- **Tornar isenta**: a empresa não paga e não tem limites.

Os três reativam na hora uma empresa suspensa por falta de pagamento.

Em **Cobrança › Visão geral**, "Situação da cobrança" mostra o último aviso do provedor e a
última leitura, e "Problemas para resolver" aponta casos como chave que parou de funcionar ou
cliente com duas assinaturas ativas. O agendador relê cada assinatura a cada 6 horas; leitura
com mais de 7 horas mostra "Confira se o agendador está rodando". A aba **Clientes** tem uma
linha por empresa que paga, com **Copiar link de pagamento**.

**Desligar** a cobrança faz os limites dos planos deixarem de valer e libera as empresas
suspensas por falta de pagamento (a tela mostra quantas). Nada é cancelado no provedor.

## Programa de indicação

Quem revende pode deixar as próprias **empresas-clientes** indicarem o sistema e ganhar
comissão por isso. O link é de cada empresa-cliente, não da instalação: cada uma tem o seu
endereço, e quem se cadastra por ele nasce ligado a quem indicou.

- **O link.** É `SEU-ENDERECO/signup?indica=CODIGO`, onde o código é `IND` mais 10 caracteres
  derivados da empresa que indica. Não há nada a cadastrar nem tabela de links: o link sai do
  próprio cadastro da empresa (`lib/cobranca/indicacao.ts`, `linkDeIndicacao`) e aparece para
  ela em Configurações › Plano e cobrança, com a cobrança ligada. Quem indica repassa o link;
  quem chega por ele cria a conta no caminho de cadastro de sempre.
- **A atribuição.** No cadastro da empresa nova fica gravado `settings.indicacao` (código, a
  empresa que indicou e a data) no momento em que ela nasce, e só com o módulo **Cobrança**
  ligado na instalação. **O primeiro toque manda**: um segundo link, ou um recadastro, não
  troca a empresa que indicou. Indicação de empresa suspensa não vale; quem revende confere
  as indicações antes de pagar.
- **A comissão.** Só **assinatura paga** rende: estado ativo **e** com pagamento já recebido.
  Teste grátis, atraso e cancelamento aparecem na lista com zero — a pessoa vê a indicação
  dela sem o sistema prometer o que não entrou. O padrão é **20% do preço do plano**; o valor
  é calculado em centavos e somado **por moeda** (real, dólar e euro não se misturam).
- **Plano anual.** O valor mostrado é sempre o **do mês**, então a comissão do ano é dividida
  por 12: um plano de R$ 1.200,00 por ano, a 20%, rende R$ 20,00 por mês enquanto a assinatura
  estiver paga, e não R$ 240,00 todo mês. Cada parcela é arredondada no centavo, e a soma das doze
  pode diferir da comissão do ano em até 6 centavos por assinatura. Se a assinatura é cancelada
  antes do fim do ano, as parcelas param quando ela deixa de estar ativa.
- **O pagamento da comissão fica fora do sistema.** O DeskcommCRM calcula o **a receber** de
  cada indicador (`relatorioDoIndicador`) e o mostra na tela da empresa-cliente, com as
  empresas que ela indicou, se a assinatura de cada uma está paga e a comissão — sem o dono
  de nenhuma empresa. A relação completa (indicadora, indicada, o dono de cada uma, se a
  assinatura está paga e a comissão) fica na aba **Indicações** da área de cobrança, só para
  quem revende. Pagar é do revendedor, que confere ali antes de pagar. Cada indicação gravada
  também entra no registro de auditoria do cadastro (`tenant.created_by_signup`).
- **O repasse feito fica registrado (#6464, saída 2).** Quando o revendedor paga, ele marca na
  aba **Indicações** a indicadora, o mês e a moeda como pagos, com valor e data
  (`indicacao_repasses`, chave única por indicadora, competência e moeda). Repetir o mesmo
  mês na mesma moeda não duplica nem reescreve o valor: a primeira gravação manda. Um
  lançamento errado recebe **estorno auditado** (`cobranca.indicacao_estornada`): a linha
  original fica no histórico com `estornado_em`/`estornado_por`, e o mês e a moeda voltam a
  aceitar um lançamento corrigido. O histórico **não some** quando a empresa indicadora é
  excluída: a linha guarda o nome dela (`indicadora_nome`) e o `organization_id` vira `null`
  (`on delete set null`). O campo de quem marcou (`marcado_por`) e o de quem estornou
  (`estornado_por`) também são `on delete set null`: se o usuário for apagado, a coluna vira
  `null` e o repasse permanece. O painel separa o que está **a pagar neste mês** do que já foi
  **pago neste mês** e mostra o histórico e o total já repassado por indicadora; cada marcação
  nova entra na auditoria como `cobranca.indicacao_paga`. O sistema continua sem mover
  dinheiro — a confirmação do indicador e o aviso na tela dele ficam para as saídas seguintes
  da issue.

Quem chega pelo link **criando a conta com o Google** não leva a indicação: o código não
atravessa a ida e volta do provedor de login. Para valer, o cadastro tem de ser o de e-mail.
Uma empresa que já existia não ganha indicação retroativa — a atribuição é do nascimento.

## Nota fiscal

O DeskcommCRM **não emite nota fiscal**, com nenhum dos dois provedores. Emitir é obrigação
sua, como prestador do serviço. O Asaas oferece emissão de nota de serviço na conta dele;
confira com o seu contador antes de ligar.

## Caminho manual

Para quem usa outro provedor ou não ligou a cobrança automática:

1. No provedor, crie para cada cliente uma assinatura ou um link de pagamento.
2. Controle numa planilha: empresa, plano, valor, vencimento, forma de pagamento, situação,
   último pagamento, aviso enviado.
3. Combine a régua no contrato ([`contrato-e-lgpd.md`](contrato-e-lgpd.md)) e avise pelo
   WhatsApp, no mesmo horário todo mês.
4. Não pagou no prazo: painel › Tenants › empresa › **Suspender tenant**, com o motivo (mínimo
   de 10 caracteres). Pagou: **Reativar tenant**.

A régua automática não mexe na suspensão que você faz à mão: ela não avisa nem reativa essa
empresa.
