# Pagamentos na conversa — desenho

*16/12/2026. Pedido do dono no chat, com quatro decisões dele no mesmo dia (doc de decisão 524).
Decisão estrutural na [ADR-0009](../../adr/0009-a-empresa-cobra-o-cliente-na-conversa.md). Código
lido na `main` em `92cecc78cf`. Continua a #3509 (degrau 1, já na `main`) e a #4058. Prova
na conta de teste do Asaas em 17/12/2026 (seção 15).*

> **Como ler.** As seções 1 a 5 dizem o que é e por quê. As seções 6 a 12 são o contrato do recurso
> inteiro. A seção 13 corta a entrega e diz de quem é cada parte; a **13.1 diz exatamente o que
> entra na primeira** — quem vai construí-la começa por ela. A seção 16 separa o que foi lido em
> documentação do que foi provado.
>
> **Sobre os nomes.** Na #4058 e nos PRs #4093 e #4241, "fatia 1" é a credencial por empresa e
> "fatia 2" é a parte que cobra. Aqui as duas juntas são a **Entrega 1**. Este documento só usa
> "Entrega", para não haver duas numerações.

## 1. Intenção

A empresa cobra **dentro da conversa** e o sistema **sabe sozinho quando o cliente pagou**.

Hoje a atendente gera o link no aplicativo do meio de pagamento, cola na conversa, confere o extrato
e move o negócio à mão (#3509). O degrau 1 tirou a conferência para um provedor (InfinitePay), em
modo manual e sem tela. Falta o resto do caminho:

1. Cada empresa conecta a **própria conta de recebimento** (Asaas primeiro).
2. Uma pessoa da equipe — e depois o agente de IA — gera a cobrança sem sair da conversa.
3. O **sistema** entrega o link e o Pix copia e cola, limpos.
4. O gateway avisa, o CRM **confere no gateway** e marca pago.
5. O "pago" alimenta a conversa, a linha do tempo, o negócio, os lembretes, as automações, o aviso
   à equipe, uma tela de pagamentos e os números.

É para qualquer ramo que vende por conversa: clínica cobrando consulta, loja cobrando pedido,
serviço cobrando sinal. Não é recurso de nicho, mas mexe com dinheiro: nasce desligado.

## 2. Decisões que valem

Do dono do produto, já registradas:

| Quando | Decisão | Onde está |
|---|---|---|
| 29/10 | O ponto é núcleo e o provedor é parte opcional; segredo do aviso nunca é da instalação; reler no provedor antes de marcar pago assim que houver credencial | doc 232, #3590 |
| 05/11 | A credencial por empresa entra **junto com quem a usa**, como módulo opcional desligado; **sem herdar a conta da instalação** — empresa sem conta própria não cobra, e a tela diz | doc 280, #4093 |
| 11/11 | Quem configura é o administrador da empresa; comprovante enviado pelo cliente não dá baixa sozinho; baixa manual só de gerente ou administrador, com motivo e auditoria; valor mínimo é o do gateway | #4241 |
| 21/11 | Venda registrada é núcleo, e o Valor do negócio passa a ser a soma das vendas | doc 396, #5087 |
| **16/12** | **1.** Este desenho é publicado como a especificação da parte "conectar a conta e cobrar pela conversa", que segue com @webtecnica; a parte da IA é nossa. O registro é **uma tabela só** | doc 524 |
| **16/12** | **2.** A IA cobra sozinha **só o que tem preço cadastrado**; valor combinado na conversa vira sugestão para uma pessoa aprovar | doc 524 |
| **16/12** | **3.** Quando o pagamento é conferido no gateway, o cliente recebe um aviso fixo, pelas travas de envio. Isso **revoga** a regra "quem envia é uma pessoa, sempre" (seção 14) | doc 524 |
| **16/12** | **4.** Começa pelo Pix do gateway; o Pix montado com a chave da empresa vem logo depois, rotulado "confirmação manual" | doc 524 |

A regra "o corpo do aviso de pagamento nunca é guardado" nasceu no eixo do revendedor; este eixo a
adota (ADR-0009, D4).

A resposta de 11/11 dizia "prova de pagamento é só o aviso do gateway". Ela continua valendo no que
queria dizer — comprovante de cliente não baixa nada — e ganha precisão: em conta conectada, o aviso
**acorda a conferência**, e quem prova é a leitura no gateway. Por isso o "pago" também pode chegar
sem aviso, pela conferência periódica.

## 3. O que já existe na `main`

- **Módulo** `link_de_pagamento` (flag da instalação, desligado de fábrica, hoje sem porta no menu e
  fora de `MODULOS_POR_EMPRESA`).
- **Tabela de núcleo** `pagamento_recebimentos`: `organization_id`, `conversation_id`, `lead_id`,
  `provedor` (só confere a forma: provedor novo não é migration), `external_id`, `aviso_token_hash`,
  `valor_cents`, `moeda`, `status` (`pendente | paga | expirada | cancelada | estornada`; só as duas
  primeiras são escritas hoje), `pago_em`. A sessão lê e **só o servidor escreve** (há invariante).
- **Código** em `lib/pagamentos/`: `registrarRecebimento` (vincula o negócio só quando o contato tem
  exatamente um aberto), `confirmarPagamento` (compare-and-set a partir de `pendente`, valor idêntico
  em centavos, ganho por `encerraDemanda` com trava otimista, atividade `payment_confirmed`),
  `verificarOrigem` (segredo **por recebimento**, só o hash no banco).
- **Rotas**: `POST /api/v1/conversations/[id]/pagamentos` (registra) e
  `POST /api/v1/webhooks/pagamento/[provedor]` (aviso). O "pago" vem do aviso, sem releitura; o
  cabeçalho da rota já reserva o lugar dela: "a releitura entra ANTES do compare-and-set e esta rota
  não muda de forma".
- **O modo manual só conhece a InfinitePay**: a lista de provedores e a de nomes de evento são
  fechadas nela, e foi com um aviso real dela que o degrau 1 foi medido.
- **Não existe**: tela, botão, `contact_id`, descrição, vencimento, link, Pix, credencial, evento,
  aviso à equipe, cancelamento, expiração, estorno.
- **Do outro eixo** (o dono da instalação cobrando as empresas, `lib/cobranca/`), serve de molde e
  nunca de instância: o transporte do Asaas (`criarAdaptadorAsaas`, com chave injetada), o erro sem
  corpo (`ErroDoProvedor`) e o caminho "o aviso só acorda a releitura" (`cobrancaSinalHandler` →
  `sincronizar`). O **registro** de adaptadores de lá cai na chave da instalação quando ninguém
  injeta outra: este eixo não o importa. Tabelas, credenciais e `webhook_events_log` **não se
  compartilham**: o índice de deduplicação de lá é global por provedor.

## 4. Objetivos, não-objetivos e anti-objetivos

**Objetivos**

1. Conta de recebimento por empresa, conectada na tela, com a lista do que falta para cobrar.
2. Cobrança criada no gateway a partir da conversa, por pessoa e, depois, por IA.
3. Entrega do link e do código pelo sistema, com o código sozinho na mensagem.
4. Um registro por cobrança, preso a contato e negócio, com situação que muda sozinha.
5. "Pago" conferido no gateway, com rede de segurança para aviso perdido.
6. Tudo o que não é caminho feliz aparece: pago a menos, a mais, em dobro, fora do prazo, devolvido.
7. Lembretes pelo prazo, gatilho de follow-up, automações e webhook de saída.
8. Tela de pagamentos de clientes com cinco números, por pessoa e por IA.
9. Porta de adaptadores para a comunidade trazer outro gateway.

**Não-objetivos (primeira versão)**

- Cartão, boleto e parcelamento: a primeira entrega cobra por **Pix**. Os outros meios entram com os
  estados que exigem (em análise, contestada).
- Juros, multa e desconto controlados pelo CRM; assinatura e recorrência.
- Lançamento no caixa, conciliação de extrato, nota fiscal.
- Devolver dinheiro a partir do CRM (o estorno é feito no gateway; o CRM acompanha).
- "O CRM chama qualquer API que a empresa descrever" — recusado na seção 5.
- Botão nativo de copiar Pix do WhatsApp (seção 16).
- Cobrança criada por token de API ou cliente MCP externo.
- Cobrar a partir do negócio, fora de uma conversa: entregar exige uma conversa e um canal. Fica
  para depois, como atalho que abre a conversa.
- Outras moedas além de BRL na criação.

**Anti-objetivos (seria fracasso mesmo funcionando)**

- Dinheiro que entra e a tela nega — ou lembrete cobrando quem já pagou.
- Cobrança viva no gateway que o cliente nunca recebeu, sem ninguém saber.
- O cliente convencer a IA a cobrar menos do que a empresa cobra.
- Código Pix que chega com o nome do atendente, quebrado em duas bolhas ou lido em voz.
- Pagamento de uma empresa marcado em outra, ou venda caindo na conta de quem hospeda.
- Trocar a conta de recebimento sem deixar rastro.
- Instalação que não cobra vendo tela, ferramenta ou aviso de pagamento.

## 5. Abordagens consideradas

| | Abordagem | Veredito |
|---|---|---|
| A | Provedor como módulo de terceiro (código fora do repositório) | Recusada. A doutrina de extensões não dá a uma extensão credencial, webhook nem autoridade para movimentar dinheiro; a ADR-0005 não carrega código de terceiro no processo; o registro de adaptadores é estático |
| B | Segunda tabela para a cobrança (`cobrancas_avulsas`, #4241) ao lado de `pagamento_recebimentos` | Recusada. Duas respostas para "este cliente pagou?"; a pergunta "como juntar os dois" está aberta desde 05/11. O desenho do #4241 entra na tabela única (seção 13.1) |
| C | O CRM descreve uma chamada HTTP genérica e a executa com a chave da empresa ("personalizado") | Recusada. Criar cobrança pede um contrato por gateway de qualquer jeito, e o aviso de um gateway desconhecido não tem como ser conferido |
| D | A IA digita o link e o código na resposta | Recusada. O texto do agente passa por formatação, estilo, apresentação, rodapé, voz, divisão em bolhas e assinatura; a #6441 mostra uma delas estragando o código |
| **E** | **Ponto no núcleo (uma tabela, um serviço, um sinal) + porta de adaptadores no repositório + entrega pelo sistema** | **Escolhida** |

Dentro de E, três escolhas de forma:

- **Uma cobrança = um instrumento.** O que cada gateway sabe fazer varia por instrumento (cobrança
  com CPF, Pix avulso, link) e não por gateway; mandar "link e Pix" de instrumentos diferentes seriam
  dois títulos pagáveis para a mesma dívida.
- **O aviso só acorda a conferência** em toda conta conectada; o modo manual de hoje continua
  valendo, com um nível de prova menor e sem os efeitos novos (seção 8.4).
- **Lembrete pelo prazo é da cobrança**, não uma inscrição de follow-up: o motor tem uma vaga por
  contato e cancela a inscrição quando a conversa é encerrada. O gatilho de follow-up existe à parte,
  para fluxo próprio (seção 11).

## 6. Vocabulário

Um nome por coisa, porque "cobrança" e "link de pagamento" já nomeiam o outro eixo em tela, pasta e
coluna.

| Coisa | No código | Na tela |
|---|---|---|
| O eixo | `lib/pagamentos/`, "recebimento" | — |
| O registro | linha de `pagamento_recebimentos` | "cobrança" em frase corrida ("Cobrança enviada"); nunca como nome de tela |
| A conta da empresa no gateway | linha de `organization_payment_gateways` | "conta de recebimento" |
| A ação | serviço de criação (seção 8.3) | botão **Cobrar** |
| Tela de configurar | — | **Receber pagamentos** |
| Tela de acompanhar | — | **Pagamentos de clientes** |
| Ferramenta da IA | `crm_solicitar_pagamento` | "Cobrar o cliente" (capacidade do agente) |
| Aviso à equipe | item na Central, com aviso no celular para quem cobrou e para quem atende a conversa | "aviso" |

Nome de ferramenta é contrato de wire e não se renomeia: por isso não leva `cobranca`. As duas telas
têm rótulos diferentes entre si e de "Plano e cobrança", que é a assinatura da própria empresa.

## 7. Arquitetura em uma página

```
 Pessoa (botão Cobrar) ─┐
                        ├─▶ SERVIÇO DE CRIAÇÃO ──▶ adaptador do gateway ──▶ Asaas · …
 Agente de IA ──────────┘   reserva · gateway fora                              │
                            de transação · gravação                             │
                                   │                                            │
                                   ▼                                            │
                         ENTREGA PELO SISTEMA ──▶ cliente paga ──▶ gateway avisa┘
                      (frase + link; código sozinho)                  │
                                                                      ▼
                                              CRM CONFERE NO GATEWAY e marca pago
                                                                      │
       ┌───────────────┬──────────────┬───────────┬──────────────────┼──────────────┐
       ▼               ▼              ▼           ▼                  ▼              ▼
 cartão na conversa  linha do tempo  negócio   lembrete e      aviso à equipe    números
                                               automações
```

Cinco peças:

1. **Conta de recebimento** — por empresa; a cobrança guarda de qual conta nasceu.
2. **A cobrança** — uma tabela; estados e desfechos explícitos.
3. **Adaptador por gateway** — um arquivo que fala com aquele gateway e declara o que cada
   instrumento sabe fazer.
4. **Entrega** — o sistema envia; o modelo nunca escreve link nem código.
5. **O sinal** — aviso → conferência no gateway → efeitos; conferência periódica como rede.

## 8. O contrato

Esta seção descreve o recurso **inteiro**. O que entra em cada entrega está na seção 13.

### 8.1 Portões

Três perguntas diferentes, três respostas:

| Pergunta | Quem responde | O que depende disso |
|---|---|---|
| A instalação oferece isto? | módulo `link_de_pagamento` (passa a aceitar exceção por empresa, entrando em `MODULOS_POR_EMPRESA`) | telas, rotas, registro manual, **receber aviso**, ver histórico |
| Esta empresa pode criar cobrança no gateway? | capacidade nova `recebimento_conectado`: há conta ativa cuja última conferência diz que a chave vale e que a conta cria cobrança (molde de `telefonia` e `rede_social`, por sinal de conexão) | botão Cobrar pelo gateway, ferramenta da IA, lembretes |
| A conta está saudável? | prontidão da conta, item a item (seção 8.2) | o que o diálogo oferece, faixa de aviso, aviso à equipe |

Regras:

- Conta em modo de teste, conta sem chave Pix e conta sem aviso registrado **contam como
  conectadas**: a prontidão só limita o que é oferecido e mostra o que falta.
- O modo manual de hoje **continua só atrás do módulo**, com o comportamento da 1.106.0, inclusive
  o da rota de aviso por recebimento (404 com o módulo desligado). Quem ligou o módulo e não conecta
  conta registra e confirma como hoje — é caso de aceite da Entrega 1.
- Receber aviso e ler histórico **não** dependem de a conta estar válida: chave que expira não pode
  fazer o CRM recusar o aviso de uma cobrança ainda pagável.
- O turno do agente lê módulo sem a empresa; quem corta por empresa é `capacidade:` na ferramenta.
- A mesma chave de módulo cobre o que é novo: nada cobra, envia ou aparece para a IA sem a empresa
  conectar a própria conta e, no caso da IA, ligar a capacidade no agente. A descrição do módulo é
  reescrita no mesmo PR que lhe dá porta, e o fragmento diz o que muda para quem já o tinha ligado.

### 8.2 Peça 1 — conta de recebimento

- **Identidade própria.** A linha tem `id`; há no máximo **uma conta ativa por empresa**; a
  anterior não é apagada. A cobrança aponta para a conta que a criou (`gateway_id`), e toda
  conferência usa a credencial **daquela** conta, mesmo inativa.
- **Identidade da conta no gateway.** A conexão guarda o identificador e o nome da conta **lidos na
  API**, não digitados. A tela mostra "Conectado a: <nome da conta>". No Asaas, o identificador é o
  `id` de `GET /v3/myAccount/status/` — na conta de teste, o mesmo valor de `account.id` nos avisos —
  e o nome vem de `GET /v3/myAccount/commercialInfo/` (`companyName`; em conta de pessoa física ou
  com nome fantasia, o campo certo fica aberto). Se o nome vier vazio, a tela mostra o identificador
  abreviado e os quatro últimos caracteres da chave. Que outra chave da mesma conta devolve o mesmo
  `id` ainda não foi medido (seção 15).
- **Sessão não escreve nem lê segredo.** Toda escrita passa por rota do servidor (papel `admin`,
  suporte somente leitura, prova de segundo fator para quem tem, cifra, auditoria). As colunas
  cifradas não ficam ao alcance da sessão, nem cifradas: a tela lê uma projeção sem elas.
- **Conferir a chave é da porta deste eixo** (`testarConexao`, seção 9), com a chave digitada
  injetada. Não passa pelo registro de adaptadores da cobrança do revendedor.
- **Prontidão lida da conta**, por item, com a hora da conferência. Para o Asaas: chave válida e
  modo; conta aprovada; **chave Pix ativa** (sem ela o copia e cola da cobrança só vale até o fim do
  dia, e o diálogo oferece só o link); aviso registrado; endereço https público da instalação;
  limite diário de cobranças. A conferência periódica refaz o retrato.
- **Aviso registrado por API**, com segredo **gerado pelo CRM** (ninguém digita). No Asaas, com
  envio não sequencial: o CRM relê a cobrança e não depende de ordem, e na prova o sequencial ficou
  atrás da própria fila (seção 15). A resposta do cadastro devolve o segredo: o adaptador não a
  registra nem a repassa; a leitura posterior do aviso só diz que há segredo. Se o gateway
  recusar, a tela mostra o passo manual uma vez. O aviso é identificado pelo id que o gateway
  devolveu, nunca apagado por nome. Sem endereço https público, a tela avisa **antes do clique** e a
  conta fica "sem aviso": a conferência periódica segue funcionando.
- **Trocar a chave da mesma conta** (chave vencida, girada): se a conta que responde é a mesma, a
  credencial é trocada na própria conexão. A igualdade do identificador entre duas chaves da mesma
  conta é premissa desta regra e ainda não foi medida; se falhar, a troca é tratada como "trocar de
  conta", com a confirmação reforçada — o lado seguro (seção 15). É o conserto de "parou de
  funcionar". Pela documentação, o Asaas desabilita a chave parada há três meses e a expira aos
  seis; na prova, uma chave de outubro já era recusada em dezembro, por causa não apurada, e a
  resposta não diz se a chave foi desabilitada, expirou ou foi excluída. A tela pede a chave nova
  sem afirmar o motivo.
- **Trocar de conta** é a ação que desviaria todo o dinheiro. Conta diferente da ativa: cria
  conexão nova; a antiga fica só para conferir as cobranças que nasceram nela; pede confirmação
  reforçada (segundo fator para quem tem **e** digitar o nome da conta nova, porque o segundo fator é
  opcional de fábrica); grava auditoria com as duas contas; abre aviso a todos os administradores.
- **Modo de teste.** É nele que cada entrega é provada, então o que fica **dentro do recurso**
  funciona igual e sai **marcado como teste**: faixa fixa nas telas, selo no cartão, na lista e na
  linha do tempo, aviso à equipe, entrega e aviso ao cliente. O que tocaria o resto do sistema é
  contido: o padrão de "Quando pagar" passa a ser **só registrar** (fechar o negócio em teste é
  escolha explícita no diálogo, que avisa que o negócio fecha de verdade); cobrança de teste não
  vira venda registrada, não entra nos números e leva `teste` no payload dos eventos.
- **Mesma conta nos dois eixos** (quem hospeda e também vende): os avisos do cliente final chegam
  também à rota do revendedor, que os conta como desconhecidos. A tela de conexão avisa; separar as
  contas é a recomendação.

Auditoria: conectar, trocar a chave, trocar de conta e desconectar, com provedor, modo, quatro
últimos e identificador da conta — nunca a chave.

### 8.3 Peça 2 — a cobrança

**Uma tabela**: `pagamento_recebimentos`, ampliada. Os nomes abaixo são fixos, porque as entregas
seguintes dependem deles. Toda coluna nova é anulável ou tem padrão: banco novo com imagem antiga é
estado real numa atualização.

| Coluna | O que é | Nasce na |
|---|---|---|
| `contact_id` | o contato cobrado (toda conversa tem contato) | Entrega 1 |
| `gateway_id` | a conta que criou a cobrança; nulo = modo manual | 1 |
| `descricao` | o que está sendo cobrado, em texto curto | 1 |
| `instrumento` | qual instrumento do adaptador (seção 9) | 1 |
| `referencia` | código curto próprio, até 25 letras e dígitos; vai ao gateway como referência externa | 1 |
| `vence_em` | o prazo combinado; passou = em atraso, ainda pendente | 1 |
| `link_url`, `pix_copia_e_cola` | o que o gateway devolveu, como texto opaco | 1 |
| `provedor_ref` | o id do que **criamos** no gateway (`external_id` segue sendo o pagamento que confirmou) | 1 |
| `origem` | `pessoa \| ia`; padrão `pessoa` | 1 |
| `criado_por_user_id` | quem gerou | 1 |
| `chave_de_idempotencia` | única por empresa | 1 |
| `ao_pagar` | `ganhar_negocio \| so_registrar`; padrão `ganhar_negocio`, que é o comportamento de hoje | 1 |
| `valor_pago_cents` | total lido no gateway | 1 |
| `prova` | `conferido_no_gateway \| aviso_sem_conferencia \| baixa_manual` | 1 |
| `conferir_motivo` | `a_menor \| a_maior \| fora_do_prazo \| em_dobro` | 1 |
| `enviado_em`, `conferida_em` | quando o canal aceitou a primeira mensagem; última leitura no gateway | 1 |
| `cancelada_por_user_id` | quem cancelou; nulo = o sistema | 1 |
| `valida_ate` | até quando o instrumento aceita pagamento | 2 |
| `venda_registrada_id` | a venda que este pagamento gerou | 2 |
| `criado_por_agente_id`, `pedida_na_mensagem_id` | o agente e a mensagem do cliente que pediu | 4 |

**Linhas que já existem.** Recebem `origem = pessoa` e `ao_pagar = ganhar_negocio` pelos padrões;
as já pagas recebem `prova = aviso_sem_conferencia`; `contact_id` é preenchido a partir da conversa
quando ela ainda existe. O registro manual passa a gravar `contact_id`, `origem` e
`criado_por_user_id`, e a confirmação manual passa a gravar `prova`. Fora isso, o modo manual não
muda na Entrega 1.

**Estados.** Aos cinco de hoje somam-se:

- `criando` (Entrega 1) — reservada antes de chamar o gateway. Recusa definitiva do gateway encerra
  a reserva na mesma requisição (`cancelada`); nova tentativa é chave nova. Resposta inconclusiva
  fica `criando` e a conferência periódica resolve: achou uma no gateway pela referência → adota;
  achou mais de uma (no Asaas a referência não é única — seção 15) → adota a mais antiga, apaga as
  outras no gateway e avisa a equipe; não achou depois da carência → `cancelada`.
- `a_conferir` (Entrega 1) — o dinheiro chegou e não bate. Na tela: **"Pago — conferir"**. Cala
  lembrete, fecha fluxo de follow-up, não dispara efeito automático, avisa a equipe.
- `sugerida` (Entrega 4) — a IA sugeriu e espera uma pessoa. Nunca tocou o gateway; vence sozinha.
- `em_analise` e `contestada` — nascem com o primeiro instrumento de cartão.

**O que muda no que já existe** (não é só acrescentar coluna):

- o CHECK de `status` é editado **no bloco de origem** do baseline, dentro de `do`, junto com
  `SITUACOES_DO_RECEBIMENTO` — nunca um segundo `add constraint` no fim;
- `pago_em` passa a acompanhar todo estado em que houve dinheiro (o CHECK de hoje o amarra só a
  `paga`);
- baixa manual grava `external_id` com prefixo próprio, e `aviso_token_hash` continua sendo gerado
  por linha: os dois CHECKs que os exigem ficam como estão;
- a premissa "a linha não guarda nada que identifique o titular" deixa de valer: decisão de LGPD,
  redação, bloco na exportação e classificação na cópia do titular entram **no mesmo PR** que
  `contact_id` (seção 12.3).

**Desfechos.** Regra única, no serviço, a partir do que foi **lido** no gateway (nunca do corpo do
aviso):

| Lido | Estado antes | Estado depois | Efeitos automáticos | Equipe |
|---|---|---|---|---|
| total pago = cobrado | `pendente` | `paga` | sim | aviso "pago" |
| total pago > cobrado | `pendente` | `paga`, motivo `a_maior` | sim | "recebido a mais" |
| 0 < total pago < cobrado | `pendente` | `a_conferir`, motivo `a_menor` | não | "recebido a menos" |
| completou o que faltava | `a_conferir` (`a_menor`) | `paga` | sim | aviso "pago" |
| pago | `expirada`, `cancelada` | `a_conferir`, motivo `fora_do_prazo` | não | "pago fora do prazo" |
| outro pagamento | `paga` | `paga`, motivo `em_dobro` | não | "pagamento em dobro" |
| estorno total | `paga` | `estornada` | desfaz a venda registrada; não reabre o negócio | "devolvido" |
| estorno parcial | `paga` | `paga`, com o valor devolvido | — | "devolvido em parte" |

"Pago" é a **soma** dos pagamentos aprovados cobrir o cobrado, e quem calcula é o adaptador.
`expirada` só depois de o CRM apagar o instrumento no gateway — nunca só pelo relógio do CRM. No
Asaas, apagar não prova que o código já entregue deixou de ser pagável (seção 15): pagamento que
chegue depois cai em "Pago — conferir", motivo `fora_do_prazo`.
O que uma entrega lê e ainda não trata **vira aviso à equipe com a cobrança apontada**; nada é
descartado em silêncio.

**Atribuição.** `contact_id` vem da conversa. O negócio é resolvido no servidor: o que a pessoa
escolheu no diálogo, ou o único aberto do contato; ambíguo fica nulo, e o cartão oferece "vincular ao
negócio". A ferramenta da IA nunca recebe `lead_id`.

**Criação em três fases** (uma função para as duas portas):

1. **Pré-voo e reserva.** Antes de reservar: valida valor, mínimo do gateway, limites e canal, e
   pergunta ao adaptador se falta dado do pagador — "falta CPF" volta **sem** gastar reserva. Depois
   grava `criando` com a chave de idempotência e a `referencia`.
2. **Gateway, fora de transação**, com teto de tempo. O Asaas não aceita chave de idempotência
   (medido: a mesma referência gera duas cobranças): resposta inconclusiva **não** se repete às
   cegas; consulta-se pela referência antes.
3. **Gravação** por compare-and-set: `pendente`, com link, código e `provedor_ref`. Daí saem
   atividade, auditoria e a entrega.

Limites moram no serviço e valem para toda porta: cobranças abertas por contato, por dia, e o mínimo
do gateway.

**Prazo.** O diálogo grava `vence_em` (uma data, no fuso da empresa). Passou, a cobrança fica "em
atraso", ainda pendente e pagável. Até a Entrega 2 não há expiração automática; a pessoa cancela.

**Ao pagar.** `ganhar_negocio` usa o mesmo fecho do botão "Marcar como ganho" (como hoje);
`so_registrar` deixa o negócio aberto. A partir da Entrega 2, todo pagamento limpo também insere uma
**venda registrada** com o negócio e o contato, **antes** do ganho, e a cobrança guarda de qual
venda se trata (para o estorno desfazê-la e para um reprocesso não duplicá-la). Pelo doc 396, o
Valor do card passa a ser a soma das vendas — um sinal de R$ 50 deixa o card em R$ 50, e o diálogo
diz isso na linha "Quando pagar".

### 8.4 Peça 5 — o sinal

**Aviso por conta.** A rota existente ganha um caminho novo, sem mudar o que já faz:
`POST /api/v1/webhooks/pagamento/[provedor]` com o localizador da conta na query. (Na conta de
teste, em 17/12, o Asaas recusou um segundo cadastro com a mesma URL, os mesmos eventos e o mesmo
tipo de envio, e aceitou a mesma URL com query diferente, que chega intacta em toda entrega —
seção 15.) O segredo vai no cabeçalho do gateway; o localizador é um valor
próprio da conexão, não é segredo, e continua valendo para a conexão antiga enquanto ela tiver
cobrança aberta. Na ordem:

1. lê o corpo com teto de bytes (`lerCorpoComTeto`);
2. acha a conta pelo localizador e confere o segredo em tempo constante pelo adaptador; recusa é
   401, e só recusa entra em rate limit;
3. módulo desligado para aquela empresa: 200, e nada mais;
4. extrai **só a pista**: id do evento, id do pagamento e as chaves de vínculo que o aviso traz;
5. **casa antes de qualquer leitura**: procura a cobrança local daquela empresa pela pista. Não
   casou → 200 e nada mais (a conta da empresa tem pagamentos que o CRM não criou);
6. deduplica por (conta, id do evento), com o mecanismo de idempotência da casa — sem tabela nova e
   sem `webhook_events_log`. O id é guardado inteiro: no Asaas ele é `evt_<…>&<número>`, e a parte
   antes do `&` é igual para todo evento do mesmo tipo. Medido com dois avisos da mesma conta: cada
   um recebeu um id diferente para o mesmo acontecimento, então o id não reconhece o mesmo
   acontecimento entregue por dois avisos; que ele se repete na reentrega é lido, não medido
   (seção 15);
7. **tenta conferir na própria requisição**, com prazo curto; se o gateway demorar, emite um sinal
   interno e o consumidor confere (molde `cobrancaSinalHandler`), com teto de leituras por conta por
   minuto — o excedente fica para a conferência periódica;
8. responde 200. Aviso autenticado **nunca** recebe 4xx por forma inesperada: o Asaas interrompe a
   fila daquele aviso depois de falhas seguidas.

O corpo nunca é guardado.

**Conferência.** `lerCobranca` do adaptador devolve a situação da **cobrança** (cobrado, total pago,
ids dos pagamentos, situação no gateway). O serviço aplica a tabela de desfechos e escreve por
compare-and-set. Só quem vence a escrita dispara efeito.

**Conferência periódica** (cron próprio, que só audita quando há efeito):

- relê cobranças pendentes de instrumento conciliável e, durante uma carência depois do
  cancelamento, as canceladas — no Asaas, apagar não prova que o código já entregue morreu
  (seção 15) —, com espaçamento que respeita a cota da conta;
- resolve `criando` antiga;
- refaz a prontidão da conta e lê se a fila de avisos está interrompida (no Asaas, `interrupted` e
  `penalizedRequestsCount` da leitura do aviso pelo id); conta que quebrou vira
  aviso à equipe e faixa na tela, com o conserto;
- a partir da Entrega 2: apaga no gateway o que passou de `valida_ate`, só então marca `expirada`,
  e segue relendo durante a carência das canceladas.

**Níveis de prova.**

| Prova | De onde vem | O que pode disparar |
|---|---|---|
| `conferido_no_gateway` | releitura com a credencial da conta | tudo |
| `aviso_sem_conferencia` | modo manual de hoje (segredo por recebimento, sem credencial) | o que já faz hoje: marca pago, fecha o negócio, linha do tempo. **Nada do que é novo**, a não ser o aviso de valor divergente, na Entrega 2 |
| `baixa_manual` | gerente ou administrador, com motivo | marca pago e segue "Quando pagar", inclusive fechar o negócio; fecha lembrete e fluxo; sem mensagem automática ao cliente |

Mensagem automática ao cliente exige `conferido_no_gateway`. No modo manual, aviso com valor
diferente do registrado hoje só vai para o log do servidor; na Entrega 2 ele passa a virar
"Pago — conferir".

**Eventos.** Todo `pagamento.*` é **reservado ao servidor** (lista de `emit_event`, `TIPOS_RESERVADOS`
e o par em `fn_service_event_contact`) e **nasce na entrega do seu primeiro consumidor**. A entidade
é o **contato**. O payload leva `recebimento_id`, `conversation_id`, `lead_id`, `valor_cents`,
`moeda`, `situacao` e `prova` — nunca link, código, descrição ou dado do pagador. Todo consumidor
relê a linha da cobrança: o evento é pista, não prova.

| Evento | Primeiro consumidor |
|---|---|
| `pagamento.pago` | aviso à equipe (Entrega 1) |
| `pagamento.a_conferir`, `pagamento.cancelado` | aviso à equipe (Entrega 1) |
| `pagamento.expirado`, `pagamento.estornado` | aviso à equipe (Entrega 2) |
| `pagamento.link_enviado` | gatilho de follow-up (Entrega 6) |

O que a pessoa vê na hora — cartão, situação, negócio — acontece **na requisição do aviso**, não no
dreno de eventos.

## 9. Peça 3 — a porta de adaptadores

Molde da hotelaria (`AdaptadorDePms`, registro estático, kit de conformidade), com a disciplina do
contrato de cobrança (situação sempre relida; erro só com status e código, nunca URL, cabeçalho ou
corpo; nenhum SDK; chave injetada). **Ao contrário do registro daquele eixo, aqui não existe leitor
padrão de chave**: é o que impede a venda de cair na conta de quem hospeda.

Um adaptador declara:

- `id`, `nome`, o schema das credenciais e **o padrão da chave** (para a limpeza de erros e logs);
- `testarConexao` → identidade da conta, modo e prontidão por item;
- `prepararAviso` / `verificarAviso` → registra e confere o aviso; devolve só a pista;
- uma lista de **instrumentos**, cada um com: formas de pagamento; **dados do pagador exigidos**;
  devolve link (sim/não); devolve copia e cola (sim/não); granularidade da validade; uso único
  garantido; cancelável; **conciliável por consulta**; mínimo e máximo;
- `faltaDoPagador`, `criarCobranca`, `lerCobranca`, `cancelarCobranca` por instrumento.

Dado do pagador vai ao gateway e **não é gravado** no CRM.

**Asaas (primeiro adaptador).** Lido na documentação em 16/12/2026 e, em parte, medido na conta de
teste em 17/12 (seções 15 e 16).

| Instrumento | Pede do pagador | Devolve | Conciliável | Entra |
|---|---|---|---|---|
| cobrança direta, **só Pix** | CPF ou CNPJ, uma vez por contato | link da fatura **e** copia e cola do mesmo título | sim, pela referência | Entrega 1 |
| Pix avulso (QR estático com valor, validade e referência) | nada | só copia e cola | depois de pago, pela listagem filtrada pelo id do QR (o filtro seleciona pelo campo; se o pagamento do QR gera a cobrança, aberto — seção 15) | Entrega 3; na conta de teste o Asaas, como instituição de quem paga, recusou valor diferente do QR — o lado recebedor e a conciliação ainda não foram medidos |
| link de pagamento | nada (o pagador preenche na página) | só link | aberto: o parâmetro `paymentLink=` da listagem é ignorado; falta saber se a referência do link volta na cobrança gerada (seção 15) | depois de alguém preencher a página numa prova |

O que o outro eixo já exercita do Asaas: criar, reler e apagar cobrança avulsa, ler o link da fatura
e cadastrar o aviso. O copia e cola da cobrança e as leituras de prontidão foram exercitados
na prova de 17/12, com uma chave de acesso completo; a permissão mínima ficou sem medir (seção 15).

Regras do adaptador:

- **Situações.** `RECEIVED`, `CONFIRMED` e `RECEIVED_IN_CASH` → pago; `PENDING` → pendente;
  `OVERDUE` → pendente, em atraso; estorno → aviso à equipe na Entrega 1 e estado próprio na 2;
  contestação só existe com cartão, que não está na primeira versão; `deleted: true` → cancelada,
  lido **antes** da situação (a cobrança apagada continua `PENDING`; restaurada, volta com
  `deleted: false` e a situação nova). A leitura curta (`/payments/{id}/status`) devolve 404 para
  apagada e a busca pela referência não a devolve: reler sempre pelo id, na leitura completa. Um
  pago que volta estornado tem de ser aceito: no Pix de conta pessoa física, `CONFIRMED` pode ser
  bloqueio cautelar.
- **Cadastro do pagador.** A cobrança direta exige um cliente no Asaas. O adaptador procura o que
  **o CRM criou** para aquele contato (pela referência externa); se não houver, cria com as
  notificações do Asaas desligadas (senão o cliente recebe tudo em dobro, e a empresa paga por
  envio). Não reaproveita cadastro que a empresa criou por fora: mexer nele mudaria as outras
  integrações dela. Achado o cadastro, o CPF não é pedido de novo. O Asaas aceita
  cadastrar cliente sem documento e só recusa na cobrança: `faltaDoPagador` confere antes.
- Criação sempre com uso único. Valor vai em reais e volta em centavos pelo adaptador. Link
  devolvido só se for https.
- O Asaas dá a data do pagamento, sem hora. `pago_em` é a hora em que o CRM conferiu; quando quem
  marcou foi a conferência periódica, o cartão mostra a data do gateway.
- Erro do Asaas pode vir sem corpo (404 de cobrança inexistente): o código é opcional, e a tradução
  de erro decide pelo status quando ele falta.

**Transporte.** Base, autenticação, repetição e tradução de erro do Asaas são um comportamento só
para os dois eixos; credencial, nome do aviso e tabelas, nunca. Como extrair ou duplicar é de quem
constrói — a cobrança do revendedor não muda de comportamento.

**"Personalizado."** Não existe como opção genérica na primeira versão. O modo manual só conhece a
InfinitePay, porque foi o único aviso real medido; abri-lo a outro gateway exige medir o aviso dele.
Gateway novo de verdade entra por adaptador: um arquivo, uma linha no registro, um teste e um
fragmento. O kit de conformidade e o guia do contribuidor nascem com o **segundo** adaptador.

**Plataformas de catálogo.** Pela leitura de 16/12, a premissa "só vendem produto pré-cadastrado"
envelheceu para várias delas. Nenhum código prevê isso agora; quando o primeiro adaptador de catálogo
chegar, o instrumento ganha o dado "exige produto do gateway".

## 10. Peça 4 — entrega

**O sistema envia; o modelo nunca escreve link nem código.**

Formato: uma frase curta com o que é, o valor e o prazo, seguida do link; quando houver copia e cola,
**o código sozinho em outra mensagem**, sem saudação, sem nome, sem formatação. O código é conferido
ao guardar e ao enviar (começa por `000201`, CRC16 confere): código que não confere não sai.

**Regra de conteúdo, para todo mundo (#6441).** Texto que é um código Pix válido sai **sem
assinatura do atendente**, de qualquer origem. A regra mora na função que aplica a assinatura — que
serve ao envio **e** à edição de mensagem — e olha o corpo, então vale para reenvio e para quem cola
o código à mão hoje, em toda instalação, com ou sem o módulo. Voz e guarda de repetição só existem
no caminho do agente, e a divisão em bolhas, nele e nos disparos; ganham a mesma regra na Entrega 4.
É a **Entrega 0**, e é nossa.

**Ponteiro, não retrato.** As mensagens da cobrança levam em `messages.metadata` o **ponteiro** da
cobrança, posto pelo servidor e retirado da entrada de quem chama. O cartão **lê a situação da
tabela**, que só o servidor escreve — nunca de um retrato na mensagem, que a sessão consegue alterar.
Quando a cobrança muda, o serviço toca a linha da mensagem, e o tempo real de `messages`, que já
existe, avisa a tela. O cartão confere que a cobrança é daquela conversa.

- O cartão é desenhado uma vez, sob a primeira mensagem (a do link).
- Mensagem com o ponteiro **não é editável**. Apagar é permitido: a cobrança continua viva e segue
  na lista; apagar a mensagem não cancela nada.
- `enviado_em` é carimbado quando o canal aceita a primeira mensagem.

```
┌ Cobrança · R$ 150,00 ───────────────────────┐
│ Consulta de avaliação                        │
│ Aguardando pagamento · vence amanhã          │
│ Enviada às 14:02 por Ana                     │
│ [Copiar link]  [Cancelar]                    │
└──────────────────────────────────────────────┘
        … depois: Pago · conferido no Asaas às 14:09
```

**Porta da pessoa (Entrega 1).** Sai na hora, pela porta de saída de mensagens, em nome de quem
clicou — e, como toda resposta de pessoa, cala a IA naquela conversa. Antes de criar no gateway, um
**pré-voo próprio do serviço**: contato bloqueado, contato pessoal, conversa de grupo, janela de
24 h do canal oficial e **canal desconectado** (o compositor hoje deixa a mensagem em fila; cobrança
não pode ficar em fila). Se não dá para enviar, o diálogo diz por quê e oferece **criar sem enviar**:
mostra o link e o código para copiar, e a cobrança aparece na lista. Nunca a fila de entrega do
agente: ela nasceu para o link de reunião, envia sempre como IA e é barrada na fase de teste do
canal.

**Porta da IA (Entrega 4).** A ferramenta devolve "a caminho" e o sistema entrega pela cadeia de
travas do agente. O mecanismo é escolhido por protótipo, entre dois moldes que existem: entrega
**dentro do turno** (como a apresentação de catálogo: texto do sistema, item a item) ou **job próprio
depois do turno** (tipo novo, política própria — a fila do link de reunião não é reaproveitável). Nos
dois valem:

- a trava de assunto comercial é declaradamente desligada para este envio;
- o código nunca é o primeiro envio ao contato (a apresentação de assistente virtual grudaria nele):
  a frase com o link vai antes;
- **em toda porta que devolve corpo de mensagem ao modelo** (o contexto do turno e a leitura de
  histórico do catálogo), mensagem com o ponteiro da cobrança, ou cujo corpo é um código Pix,
  aparece mascarada;
- "manda de novo" é a mesma ferramenta: cobrança aberta igual **reentrega**, não cria outra;
- mensagem de cobrança não fica em fila esperando o canal voltar: ou o canal aceita, ou a entrega
  falha à vista;
- a IA diz "estou enviando"; só afirma "enviei" com `enviado_em`.

**Aviso de pagamento ao cliente (decisão 3) e lembrete.** São mensagens do sistema, com texto fixo
da empresa, enviadas pela porta de saída com ator de automação — **não** pela cadeia do agente, que
vetaria justamente a conversa assumida por uma pessoa. Quem chama confere, como o lembrete de
compromisso já faz: contato bloqueado (o que inclui quem pediu para parar), janela de 24 h, janela de
disparo e ritmo do canal. São mensagens transacionais: a recusa de marketing não as barra.
O aviso só sai com prova `conferido_no_gateway` e nunca para `a_conferir`. A empresa liga, desliga e
edita o texto em **Receber pagamentos**.

**Canais.** Decide-se por capacidade do canal, nunca pelo nome do provedor. Canal oficial fora das
24 h: só com modelo aprovado, escolhido em **Receber pagamentos**; sem modelo, não envia, e a
cobrança mostra por quê. O envio por modelo aprovado nasce na Entrega 4; até lá, fora da janela, a
pessoa cria sem enviar. Grupo: não se cobra (o "contato" do grupo não é uma pessoa).

## 11. A IA que cobra, os lembretes e o follow-up

O que segue é contrato de entregas nossas; cada uma ganha plano próprio antes de ser construída.

### 11.1 IA (Entrega 4)

Uma ferramenta de escrita, `crm_solicitar_pagamento`: risco crítico (nunca entra por pacote), módulo
`link_de_pagamento`, capacidade `recebimento_conectado`, fora do Operador, **só dentro do turno** —
recusa sem contato, conversa e job do turno. Para também não aparecer na lista do token externo, ou
aquele registro ganha um filtro, ou a ferramenta nasce nativa do turno: decide o plano.

- **Preço** (decisão 2). Sai sozinha só a cobrança cujo valor o **servidor** resolve: item do
  catálogo (`catalog_products.preco_cents`), sinal cadastrado do serviço (onde o módulo de serviços
  existe; pode ser percentual do item), ou total de proposta aceita. O modelo passa a referência,
  nunca o número. `crm_leads.value_cents` não serve: o próprio modelo o grava.
- **Forma e prazo**: a forma é a que a conta tem pronta; o prazo é o padrão que a empresa definiu em
  **Receber pagamentos**.
- **Valor combinado na conversa** vira cobrança `sugerida`: uma linha com contato, valor e
  descrição, que nunca tocou o gateway, mais um aviso à equipe. A pessoa abre o diálogo **Cobrar**
  já preenchido e aprova **o que vê** (a promoção confere valor e descrição). Sugestão sem resposta
  vence sozinha. A ferramenta responde ao modelo que a equipe confirma em instantes.
- **Modo assistido**: escrita de catálogo já vira proposta sem executar. A proposta de cobrança
  aparece no painel de revisão em linguagem de gente (valor, descrição), com o mesmo botão.
- **Uma cobrança por mensagem do cliente.** O serviço lê a mensagem mais recente do cliente naquela
  conversa e a grava em `pedida_na_mensagem_id`, única por conversa. Sem mensagem nova do cliente,
  não nasce segunda cobrança — nem em reexecução do turno, nem em turno de follow-up.
- **Sem dado, pergunta**: "falta CPF" vira pergunta ao cliente; o dado vai ao gateway e não fica em
  auditoria (`redigirParaAuditoria` declarado).
- **Onde não cobra**: grupo; canais que a empresa não marcou (padrão: só os de número identificado);
  empresa com "valores e negociação com a equipe" ligado — ali a ferramenta não é oferecida e a tela
  explica.
- **Ao pagar**: fecha o negócio só quando a cobrança é o total de uma proposta aceita; item avulso e
  sinal só registram.
- **Retorno ao modelo**: situação em frase pronta do sistema; nunca link, código, id do gateway ou
  erro cru.
- **Conectar não liga a IA.** A lista de capacidades é retrato por versão do agente: depois de
  conectar, a tela pergunta "quais agentes podem cobrar?" e faz a mudança pelo caminho normal de
  versão e publicação. Agente no teto de capacidades não recebe a ferramenta, e a tela diz o que
  precisa sair.
- **Freio.** Um estado por agente, fora da versão publicada, lido no turno: quando a equipe cancela
  N cobranças de origem `ia` daquele agente na janela, ele passa a "só sugere" — toda chamada segue o
  caminho da `sugerida`. A equipe é avisada, e um administrador religa na lista "quais agentes podem
  cobrar".

### 11.2 Lembrete pelo prazo (Entrega 6)

É da **cobrança**, no molde do lembrete de compromisso: estado nas colunas da própria cobrança,
carimbo antes do envio, nunca depois do fato, texto fixo. Por isso sobrevive à conversa encerrada
(abre o atendimento ao enviar, como o lembrete de compromisso) e convive com qualquer follow-up de
venda.

- prazo curto (validade menor que um dia): **um** lembrete antes de expirar;
- prazo em dias: véspera e dia do vencimento;
- relê a cobrança no instante do envio; `paga`, `a_conferir`, `cancelada` e `expirada` calam;
- liga, desliga e edita o texto em **Receber pagamentos**; o envio segue a seção 10.

### 11.3 Gatilho de follow-up e automações (Entrega 6)

- Gatilho novo **"cobrança enviada"** (`pagamento.link_enviado`, emitido quando o canal aceita a
  entrega), no molde do gatilho de caso: um evento abre; `pago`, `a_conferir`, `cancelado` e
  `expirado` fecham — inclusive inscrição dormente, que o molde não alcança sozinho. A inscrição
  guarda **de qual cobrança nasceu**, para o pago de uma não fechar o fluxo de outra.
- Valem as regras do motor, e o editor as mostra: uma inscrição viva por contato (contato já em
  follow-up → o gatilho é descartado); conversa encerrada cancela; conversa atribuída a uma pessoa
  só recebe texto fixo se o fluxo permitir. Quem quer lembrete garantido usa o da cobrança.
- Variáveis `pagamento.valor`, `pagamento.vencimento` e `pagamento.descricao`, nos dois montadores
  de contexto do motor. **Sem** variável de link: mensagem com link de cobrança é sempre a do
  sistema, com o ponteiro.
- Os eventos `pagamento.*` entram no catálogo único de automações e webhook de saída; a projeção
  pública é lida da linha atual.
- Fica para depois, com condição de volta escrita: espera "até o vencimento" dentro do editor de
  follow-up (quando alguém pedir fluxo próprio amarrado ao prazo) e condição "já pagou?" (quando
  alguém pedir ramo fora do gatilho de cobrança).

## 12. Telas, sistema vivo, LGPD e segurança

### 12.1 Experiência

1. **Receber pagamentos** (Configurações › Sua empresa; administrador). Abre com a lista **"o que
   falta para cobrar"** (molde da visão geral da cobrança do revendedor): recurso ligado · conta
   conectada, com o nome da conta · Pix pronto · aviso registrado, com a hora do último recebido ·
   agente autorizado. Cada linha tem estado e leva ao conserto; só a primeira pendente mostra "Fazer
   agora". Abaixo: conectar, trocar a chave ou trocar a conta. Com as Entregas 4 e 6 chegam: aviso
   ao cliente, lembretes, modelo aprovado do canal oficial, prazo padrão e quais agentes podem
   cobrar.
2. **Só aparece o que a conta sabe fazer.** Instrumento que não está pronto não é oferecido; se
   pede CPF, o diálogo mostra o campo.
3. **Cobrar** (item no "+" do compositor, no modo resposta). Valor, descrição, prazo, e a linha
   "Quando pagar: fechar o negócio / só registrar". Com mais de um negócio aberto, um seletor.
4. **Pagamentos de clientes** (Análise › Dinheiro; sem item no menu lateral, que está no teto: hub e
   ⌘K). Na Entrega 1 é uma lista com filtro por situação, e cada linha tem Copiar link, Copiar
   código e Cancelar: é onde vive a cobrança que ficou sem mensagem. Na Entrega 5 ganha cinco números —
   enviadas, pagas, % paga, cobrado contra recebido, tempo até pagar — por pessoa e por IA, cada um
   levando à lista filtrada.
5. **Seção Cobranças** na ficha do contato, no dossiê do negócio e na lateral da conversa (Entrega
   2). Contato sem negócio não tem linha do tempo: o histórico dele é esta seção.
6. **Para quem administra o servidor**: a linha do módulo em Recursos opcionais leva ao interruptor,
   em vez de mandar "pedir a quem administra".

**Quando algo quebra**, a tela diz o quê e o que fazer:

| O que aconteceu | O que a pessoa vê |
|---|---|
| o gateway não respondeu a tempo | "Ainda criando. Não clique de novo: avisamos aqui quando sair." A cobrança fica na lista como "criando" |
| o gateway recusou | frase própria para cada recusa conhecida (falta dado, valor abaixo do mínimo, limite do dia); nas demais, "o gateway recusou" e o código |
| o canal não pode enviar | o motivo, **antes** de criar, e "criar sem enviar" |
| a chave parou de valer | faixa em Receber pagamentos e aviso à equipe: "troque a chave"; o que já foi cobrado continua sendo conferido assim que a chave nova entrar |
| o aviso parou de chegar | linha da lista de prontidão em alerta; os pagamentos seguem sendo marcados pela conferência periódica, com atraso |

Espanhol obrigatório, celular em 390 px com spec própria de geometria. A tela esconde ação por
papel, e quem autoriza é a rota: conectar, administrador; cobrar e cancelar, atendente; baixa manual
e resolver "a conferir", gerente.

### 12.2 Sistema vivo

| Pergunta | Resposta |
|---|---|
| Quem me alimenta? | o diálogo Cobrar, a ferramenta `crm_solicitar_pagamento`, o aviso do gateway, o cron de conferência |
| Quem eu alimento? | a mensagem no fio, `crm_lead_activities`, `encerraDemanda`, `vendas_registradas`, a Central, o lembrete, o follow-up, as automações |
| Que atividade eu emito? | auditoria `pagamento.*`; tipos de atividade para cobrança enviada, paga, a conferir, cancelada, expirada, devolvida; eventos reservados |
| Onde apareço na tela? | cartão no fio; linha do tempo do negócio; seção Cobranças; Pagamentos de clientes |
| Por qual porta? | entradas em `lib/navigation/catalogo.ts` com `modulo:`; o módulo deixa de ser "fora do menu" |
| Mecanismo anti-morte | toda cobrança aberta tem prazo e fim no CRM (paga, cancelada ou expirada); o pagamento que chega depois do fim tem desfecho próprio (`a_conferir`, `fora_do_prazo`); `criando`, "a conferir" e `sugerida` têm dono, aviso e prazo |
| Onde se configura? | Receber pagamentos; falta de conta, de chave Pix ou de aviso vira linha na lista de prontidão, faixa na tela e aviso à equipe |
| Continuidade IA↔humano | IA → humano: cobrança sugerida, com valor e descrição. Humano → IA: bloco "cobranças deste contato" no contexto do turno |
| Laço de retorno | abaixo |

**Laço de retorno (invariante 7).**

| Decisão automática | Sinal de erro | Onde é consumido |
|---|---|---|
| a IA cobrou | cobrança de origem `ia` cancelada por pessoa, devolvida, ou vencida sem pagamento; sugestão recusada | taxa por agente em Pagamentos de clientes; **freio** da seção 11.1 |
| o pago fechou o negócio | negócio reaberto ou cobrança devolvida depois do ganho | aviso à equipe com a cobrança apontada |
| o lembrete saiu | pagamento conferido poucos minutos depois do lembrete | contagem "lembretes que cruzaram com o pagamento" na tela de configurar, ao lado do horário do lembrete |
| a cobrança expirou | pagamento que chega depois | `a_conferir`, motivo `fora_do_prazo`; a contagem mostra validade curta demais |

### 12.3 LGPD e segurança

- **O que a linha guarda**: descrição, link, código e os identificadores do gateway. **O que nunca
  guarda**: CPF, e-mail, nome ou telefone do pagador.
- **Anonimizar e apagar o contato redigem do mesmo jeito**: descrição, link e código. Valor, moeda,
  datas e os identificadores do gateway ficam — sem eles uma cobrança ainda aberta não poderia mais
  ser conferida, e eles sozinhos não identificam ninguém. A cobrança sobrevive ao contato apagado
  (há invariante), então a redação tem de acontecer **nesse** caminho também, e não só na
  anonimização.
- A exportação do titular traz as cobranças. O cadastro criado **no gateway** não é apagado pelo
  CRM: a tela de LGPD diz isso.
- Auditoria e eventos levam ids, provedor, valor e situação — nunca link, código ou descrição.
- A limpeza de erros conhece o padrão de chave de cada adaptador; o kit confere que erro de
  adaptador não carrega credencial nem dado do pagador.
- Toda tabela nova entra no teste de isolamento entre empresas; função nova em `public` revoga
  `public` e `anon` e fica antes da varredura do baseline.
- Nenhum PR exige editar arquivo na VPS: a credencial entra pela tela.

## 13. Entregas e de quem é cada uma

Tudo nasce atrás do módulo desligado. Cada entrega é provada pela tela, em ambiente fresco, contra a
conta de teste do gateway (e, onde passa pelo agente, em par: pela tela e pela ferramenta).

| # | O que a pessoa passa a ver | De quem |
|---|---|---|
| 0 | Código Pix sai sem o nome do atendente, de qualquer origem (#6441) · prova do Asaas em conta de teste: primeira rodada em 17/12 (seção 15); a segunda (outra chave, outro pagador, conta sem chave Pix, página do link) sem data | nossa |
| **1** | **"Cobrei pela conversa e o sistema marcou pago"**: conectar o Asaas, lista de prontidão, Cobrar por Pix, link e código entregues, cartão no fio, cancelar, "Pago — conferir", aviso à equipe, lista simples | **@webtecnica** — ou nossa, se preferir (13.1) |
| 2 | **O depois**: baixa manual, resolver "a conferir", expirar sozinha, devolvido, venda registrada, seção Cobranças, reenviar | nossa (ou de quem fizer a 1, se quiser seguir) |
| 3 | **Pix sem pedir CPF** (Pix avulso do Asaas), assim que a prova fechar · **Pix com a chave da empresa** (confirmação manual) | nossa |
| 4 | **"A IA cobrou"**: ferramenta, preço cadastrado, sugestão à equipe, entrega pelo sistema, aviso ao cliente | nossa |
| 5 | Pagamentos de clientes com os cinco números | nossa |
| 6 | Lembretes, gatilho de follow-up, automações e webhook de saída | nossa |
| 7 | Mercado Pago e, depois, Pagar.me — cada um só depois de prova própria · kit e guia · Stripe e outros por adaptador | nossa e comunidade |

**Pix com a chave da empresa** (Entrega 3, decisão 4): a empresa cadastra a chave em Receber
pagamentos (só chave aleatória ou CNPJ — a chave vai à vista do cliente); o código é montado
localmente, sem gateway e sem aviso; não vence sozinho e pode ser pago mais de uma vez. Por isso
fica rotulado **"confirmação manual"** no cartão e na lista, só pela porta da pessoa, e quem marca
pago é gerente ou administrador, pela baixa manual da Entrega 2. Não exige conta de gateway.

As Entregas 2 em diante ganham plano próprio antes de serem construídas; o que este documento diz
delas é o esqueleto.

### 13.1 Entrega 1, em detalhe

**O que entra e o que fica.**

| Do contrato | Entrega 1 | Fica para a 2 |
|---|---|---|
| Conta (8.2) | conectar, trocar a chave, **trocar de conta com a confirmação reforçada**, desconectar, prontidão, aviso por API, modo de teste, auditoria | — |
| Colunas e estados (8.3) | as marcadas "1"; estados `criando` e `a_conferir` | `valida_ate`, `venda_registrada_id`; nada de `estornada` e `expirada` escritas |
| Desfechos (8.3) | pago; a maior; a menor; completou; fora do prazo (em cancelada); em dobro. Estorno lido → **aviso à equipe**, linha intacta | estorno como estado, estorno parcial |
| Conferência periódica (8.4) | reler pendentes e as canceladas dentro da carência; resolver `criando`; refazer a prontidão | expirar no gateway |
| Limites (8.3) | mínimo do gateway; cobranças abertas por contato | por dia |
| Cartão e lista (10, 12.1) | situação ao vivo; Copiar link, Copiar código e **Cancelar**, no cartão e em cada linha da lista | Reenviar, vincular ao negócio |
| Eventos (8.4) | `pagamento.pago`, `pagamento.a_conferir`, `pagamento.cancelado` | `pagamento.expirado`, `pagamento.estornado` (o `link_enviado` é da Entrega 6) |
| Modo manual (8.3, 8.4) | passa a gravar contato, origem, autor e prova; o resto como na 1.106.0 | valor divergente vira "Pago — conferir" |
| Canal oficial fora das 24 h (10) | o pré-voo recusa e oferece criar sem enviar | — (envio por modelo aprovado: Entrega 4) |
| Telas (12.1) | Receber pagamentos (sem aviso ao cliente, lembretes e agentes), diálogo Cobrar, lista simples | seção Cobranças |
| LGPD (12.3) | tudo | — |

**O que se aproveita dos PRs abertos.** Dito sem eufemismo: o desenho troca o contrato sobre o qual
os dois foram construídos, com requisitos que não tínhamos pedido antes. O que se aproveita é
**desenho e comportamento**; pouco arquivo entra como está.

Do **#4093**:

- *fica como está*: a cifra AES-256-GCM, o modo derivado da chave, só os quatro últimos na tela, a
  ausência de herança da instalação, "desligar sem apagar";
- *fica como comportamento, reescrito sobre o contrato novo*: conferir a chave antes de gravar
  (passa a ser `testarConexao` da porta deste eixo, e não o adaptador da cobrança do revendedor); o
  resolvedor (passa a ler pela conta que criou a cobrança, com mais de uma linha por empresa); a
  escrita (conexão nova em vez de sobrescrever); a rota; a tela (ganha a lista de prontidão e o nome
  **Receber pagamentos**); a auditoria (ganha o identificador da conta); os testes;
- *muda na tabela*: `id` próprio com uma ativa por empresa; `provider` confere só a forma, com o
  vocabulário no registro de adaptadores; entram a identidade da conta, o id do aviso, o localizador
  e o retrato de prontidão; a sessão deixa de escrever **e** de ler as colunas cifradas;
- *muda no aviso*: o segredo é gerado pelo CRM e registrado por API, em vez de digitado;
- *entra*: o portão do módulo, com exceção por empresa, e a capacidade `recebimento_conectado`;
- *sai da Entrega 1*: o Stripe. Ele continua bem-vindo como adaptador, depois do Asaas.

Do **#4241** entram, reescritos sobre `pagamento_recebimentos` com os nomes da seção 8.3:
`contact_id`, `descricao`, o vencimento, o autor, a conferência de que contato, conversa e negócio
são da mesma empresa, a redação e a coleta do titular, e a lógica de "vencida é pendente com prazo
passado", no fuso da empresa. **Não entram**: a segunda tabela; a escrita pela sessão sob RLS, com o
gatilho que reservava "paga" ao servidor (na tabela única a sessão não escreve nada — é a régua do
#3590); a cobrança ancorada só no negócio (seção 4); o módulo em `lib/cobranca/`, que é a pasta do
outro eixo.

**Onde construir.** Num PR novo que cite os dois, como já estava combinado. Os dois ficam abertos
até ele existir e são fechados citando-o, com o crédito de quem os escreveu (coautoria nos commits e
nome no fragmento da versão).

**Tamanho.** As cercas do repositório (LGPD no mesmo commit que `contact_id`, evento só com
consumidor, peça só com quem a usa) fazem da Entrega 1 **uma unidade só para mesclar**. Pode ser
revisada em pilha e entra junta.

**Do que depende.** De duas coisas nossas: a regra do código Pix sem assinatura (Entrega 0), para o
aceite 2, ainda sem data de entrada; e a prova da seção 15, que rodou em 17/12 com parte aberta. As
três respostas que podiam ajustar este contrato chegaram, e nenhuma o contradisse:

- (1) o copia e cola veio na leitura seguinte à criação nas 23 cobranças lidas assim, em conta de
  teste com chave Pix → o instrumento e a entrega do código ficam como estão. Sem chave Pix (o caso
  do aceite 1) e em produção, continua só lido;
- (2) a identidade sai das duas leituras da seção 8.2 → "Conectado a" e o aceite 13. A igualdade do
  identificador entre chaves diferentes da mesma conta ficou sem medir; se falhar, falha para o
  lado seguro;
- (3) as leituras de prontidão respondem como a documentação diz, com chave de acesso completo → a
  lista de prontidão e o aceite 1. A permissão mínima ficou sem medir.

A prova acrescentou ao contrato duas regras pequenas, que não mexem em tabela, estado, rota nem
aceite: a conferência periódica relê também as canceladas durante uma carência, e o diálogo de
Cancelar avisa que o código já enviado ainda pode ser pago (seções 8.4 e 15).

Dá para construir antes disso tudo o que não fala com o gateway: a tabela e a LGPD, o serviço com o
adaptador atrás de um dublê, o diálogo, o cartão, a lista, a rota de aviso e a conferência periódica.
Se uma resposta mudar o contrato depois de alguém ter construído por ele, o retrabalho é nosso.

**Aceite.** A coluna diz quem prova.

| # | Caso | Quem prova |
|---|---|---|
| 1 | Instalação nova, módulo ligado, chave de teste do Asaas: conectar mostra a lista de prontidão; conta sem chave Pix diz o que falta e oferece só o link | nós, pela tela |
| 2 | Cobrar com valor e descrição: chegam ao WhatsApp a frase com o link e, em outra mensagem, só o código — sem nome de atendente, com a assinatura de mensagens ligada | nós, pela tela |
| 3 | Pagamento confirmado na conta de teste: o cartão vira "Pago" em poucos segundos, sem recarregar, **com o selo de teste**; o negócio fecha ou não conforme "Quando pagar"; linha do tempo, auditoria e aviso à equipe registram | nós, pela tela |
| 4 | Aviso repetido, fora de ordem, ou de pagamento que o CRM não criou: nada muda, e a resposta é 200 | teste do PR |
| 5 | Aviso derrubado de propósito: a conferência periódica marca pago | nós |
| 6 | Canal que não pode enviar: o diálogo diz por quê **antes** de criar; "criar sem enviar" mostra link e código, e a cobrança aparece na lista, onde dá para copiar e cancelar | teste do PR e nós |
| 7 | Duplo clique e repetição com a mesma chave: uma cobrança só. Resposta inconclusiva do gateway: fica "criando", a conferência periódica adota ou cancela, e a equipe é avisada | teste do PR |
| 8 | Valor lido menor que o cobrado: "Pago — conferir", sem fechar negócio. Cancelar: a cobrança é apagada no gateway e o cartão diz "Cancelada"; o diálogo avisa que o código já enviado ainda pode ser pago e que, se for, a cobrança volta como "Pago — conferir" | teste do PR e nós |
| 9 | Segunda empresa na mesma instalação: não vê conta, cobrança nem aviso da primeira | teste de isolamento do PR |
| 10 | Módulo ligado **sem** conta conectada: o registro manual e o aviso por recebimento funcionam como na 1.106.0 | os casos de teste que já existem continuam valendo (mudam só para acomodar as colunas novas) |
| 11 | Módulo desligado: nenhuma tela, rota de criação ou item de menu | teste do PR |
| 12 | Contato anonimizado **ou apagado**: a cobrança perde descrição, link e código; a exportação traz a linha | teste de invariante do PR |
| 13 | Trocar de conta: pede a confirmação, grava as duas contas na auditoria, avisa os administradores; cobrança antiga continua sendo conferida na conta antiga | teste do PR e nós |

O que se espera do PR: os testes unitários e de invariante acima, com um dublê do gateway. A prova
contra a conta de teste do Asaas e a prova pela tela são nossas, como a numeração das migrations, o
fragmento e trazer a `main`.

## 14. O que esta decisão revoga

Registrado na ADR-0009. Em resumo:

| Onde está escrito | O que dizia | O que passa a valer |
|---|---|---|
| cabeçalho de `lib/pagamentos/registrar.ts` | "quem envia é uma pessoa, sempre" | o sistema envia a cobrança pedida, o aviso de pagamento conferido e o lembrete — sempre texto fixo, pelas travas |
| cabeçalho de `lib/pagamentos/confirmar.ts` | "nada sai daqui para o WhatsApp" | o aviso de pagamento conferido sai |
| cabeçalhos das duas rotas | enviar é sempre um clique humano; o aviso não é relido | em conta conectada, o aviso é sempre relido. Os comentários mudam com o código de cada entrega |
| `docs/research/modulos/pagamentos-e-fiscal.md` | link como "rascunho sugerido, nunca envio direto"; ferramenta de IA só de leitura; "pagamento é caminho frio" | superado nesses três pontos; o resto da pesquisa segue como histórico |
| texto do módulo e a nota da 1.106.0 | "a empresa não precisa configurar chave nenhuma"; "por enquanto pela API" | vale para o modo manual; a conta conectada é opcional e explícita |
| spec 16 (três papéis do agente) | o papel que conversa não tem ferramenta de escrita | exceção declarada: a decisão de cobrar fica com quem lê a conversa, como já é com a proposta |
| assinatura de mensagens (#2066) | toda mensagem de pessoa e de IA leva o nome | menos a que é um código Pix válido — em toda instalação |

## 15. Prova na conta de teste do Asaas (17/12/2026)

A prova rodou em 17/12/2026 na conta de teste (sandbox) do Asaas, por API, com uma chave de acesso
completo: 27 cobranças criadas, 25 pagamentos simulados e 114 entregas de aviso, recebidas por dois
avisos cadastrados na mesma conta — um com envio sequencial (o Asaas entrega um evento por vez, em
ordem) e um com envio não sequencial. **Tudo o que segue é comportamento do ambiente de teste**, em
que nenhuma instituição é acionada e o pagamento é simulado por uma chamada. O que não se pode levar
à produção está dito em cada resposta e no fim da seção.

**As nove perguntas**

1. **Cobrança direta só Pix: o copia e cola fica disponível logo depois da criação?** Nas 23
   cobranças lidas imediatamente depois de criar, o código veio na primeira tentativa; a resposta
   chegou entre 0,4 e 0,8 s depois de a criação responder. (23 em 23 não exclui falha rara, e todas
   são da mesma conta, com chave Pix: a releitura com espera continua no desenho.) Conferido em uma
   delas: o código começa por `000201`, o CRC confere, a validação de código Pix do produto
   (`ehCodigoPix`) o aceita, reler devolve o mesmo código, e o decodificador do Asaas
   (`POST /v3/pix/qrCodes/decode`, que só lê o código e não paga) o lê como pagável. Com chave Pix
   na conta, o campo `expirationDate` devolve o vencimento mais 12 meses — acompanha o vencimento,
   não a criação. É a leitura do campo; a prova não esperou código nenhum vencer. Na criação,
   `pixTransaction` vem nulo e `pixQrCodeId` não vem; os dois aparecem preenchidos depois do
   pagamento. Nas duas vezes medidas, a busca pela referência já achou a cobrança na chamada
   seguinte à criação; o filtro não casa por prefixo (os 24 primeiros caracteres de uma referência
   de 25 não acham nada).
   *Aberto:* o que volta em conta **sem** chave Pix — a conta de teste já tinha chave, então isso
   continua sendo leitura de documentação; e o tempo em produção.
2. **Identidade da conta.** O identificador sai de `GET /v3/myAccount/status/`, campo `id`. É o
   mesmo valor que chegou em `account.id` nas 114 entregas (um valor só), e veio igual no começo e
   no fim de uma sessão de 17 minutos, com uma chave só. O nome sai de
   `GET /v3/myAccount/commercialInfo/`: na conta de teste, pessoa jurídica, `name` e `companyName`
   vieram iguais e `tradingName` não veio. `account.ownerId` veio nulo, como a documentação descreve
   para conta que não é subconta. `GET /v3/wallets/` devolve outro identificador, o da carteira: não
   serve de identidade da conta.
   *Aberto:* se **outra chave da mesma conta** devolve o mesmo `id` — é disso que "trocar a chave" ×
   "trocar de conta" depende (seção 8.2), e não foi medido; estabilidade ao longo do tempo; qual
   campo de nome usar em conta de pessoa física ou com nome fantasia.
3. **Prontidão.** As três leituras responderam como a documentação descreve:
   `GET /v3/myAccount/status/` (quatro situações mais o `id`), `GET /v3/pix/addressKeys` (lista
   paginada; os filtros `status` e `statusList` têm efeito, conferido com um valor que devolve zero)
   e `GET /v3/payments/limits` (`creation.daily` com `limit`, `used`, `wasReached`).
   *Aberto:* **com a permissão mínima** — não houve chave restrita na sessão. A documentação não
   publica um conjunto mínimo; somando a permissão que ela anota em cada chamada da Entrega 1, ele
   seria: clientes, cobranças e avisos com leitura e escrita; informações da conta e chaves Pix só
   leitura. Que o painel aceite exatamente essa combinação também não foi medido. Abertos ainda:
   conta não aprovada, e o número do limite diário, que no ambiente de teste é configuração do
   próprio ambiente.
4. **Pix avulso (QR estático com valor).** *Aberto, com medidas parciais.* Medido na conta de teste,
   pagando pela API com a própria conta: o Asaas, como instituição de quem paga, recusou pagar um QR
   de R$ 5,00 com R$ 6,00 e com R$ 4,00 (`400 invalid_action`, "O valor deste QR Code não pode ser
   alterado"), a mesma regra que o decodificador anuncia em `canBePaidWithDifferentValue: false`. O
   controle ficou pela metade: o pagamento com o valor exato, feito em outro QR, foi aceito pela API
   e parou esperando aprovação manual no painel (`AWAITING_CRITICAL_ACTION_AUTHORIZATION`), sem
   concluir — o saldo da conta pagadora caiu os R$ 5,00 e assim ficou enquanto a transação esteve
   parada. Lido: o Banco Central obriga o banco de quem paga a não permitir a alteração (Requisitos
   Mínimos para a Experiência do Usuário, versão 7.3, QR Code estático, item 03). O código do QR
   traz o valor no campo 54, o identificador da transação (campo 62, subcampo 05) é o próprio id do
   QR, e a validação do produto o aceita. O código não carrega a validade pedida na criação (o
   decodificador devolve `expirationDate` nulo), e um QR apagado continuou decodificando como
   pagável: validade, uso único e remoção são aplicados pelo Asaas no recebimento, e isso não foi
   medido. O filtro `pixQrCodeId=` de `GET /v3/payments` seleciona pelo campo: devolveu zero com o
   id do QR antes de qualquer pagamento e com um id inexistente, numa conta com 31 cobranças, e
   devolveu exatamente uma quando recebeu o `pixQrCodeId` de uma cobrança paga no simulador.
   *Aberto:* **se o pagamento de um QR avulso gera a cobrança que essa listagem devolve** — nenhum
   pagamento de QR chegou ao fim; o que o Asaas, como recebedor, faz se chegar um Pix de valor
   diferente; e o aplicativo de outro banco. A Entrega 3 continua dependendo disso, e o desenho
   continua conferindo o valor lido no gateway.
5. **Link de pagamento.** *Aberto.* A página do link tem verificação anti-robô, então o
   preenchimento como pagador tem de ser feito por uma pessoa, e não foi. O que se mediu sem
   preencher: criar o link não devolve o campo `limit`; abrir a página não gera cobrança (só soma
   uma visualização); o parâmetro `paymentLink=` em `GET /v3/payments`, que a documentação não
   lista, é **ignorado** — devolve todas as cobranças da conta, com o id certo ou com um id
   inexistente. Continuam sem resposta: se a referência do link volta na cobrança gerada (é o que
   decide a conferência por consulta), e se uso único conta cobrança gerada ou paga.
6. **Apagar uma cobrança já paga.** Em `RECEIVED` (recebimento simulado) o Asaas recusa:
   `400 invalid_action`, "Só é possível remover cobranças pendentes ou vencidas". Nada muda:
   situação, saldo, e nenhuma entrega de aviso.
   *Aberto:* o estado da pergunta, paga e ainda não compensada (`CONFIRMED`), não foi alcançado — no
   ambiente de teste o pagamento simulado de Pix e de boleto vai direto a `RECEIVED`, e o caminho
   por cartão pede e-mail e telefone do titular, que esta prova não preencheu. A mensagem do erro
   enuncia a regra, mas para `CONFIRMED` ela não foi medida.
7. **Dois avisos registrados na mesma conta recebem o mesmo id de evento?** **Não, no par medido**
   (um aviso sequencial e um não sequencial). Em 57 pares comparados — o mesmo evento da mesma
   cobrança entregue pelos dois avisos —, o id nunca foi igual. O id tem a forma
   `evt_<MD5 do nome do evento>&<número>`: a primeira parte é igual para todo evento daquele tipo, e
   o número é que distingue — e ele foi diferente em cada aviso (diferença de 1 a 4 entre os dois).
   Consequência: o id identifica a entrega daquele aviso, não o acontecimento. A deduplicação da
   seção 8.4 continua por (conta, id inteiro): quem guardar só a parte antes do `&` trata todos os
   eventos do mesmo tipo como um só. Se dois avisos da mesma conta apontarem para o CRM, as duas
   entregas passam pela deduplicação, e quem impede o efeito em dobro é a escrita por
   compare-and-set.
   *Aberto:* que a produção numera igual; dois avisos do mesmo tipo de envio; e o id na reentrega —
   que ele se repete é da documentação, e nenhuma entrega se repetiu nesta sessão.
8. **Leitura periódica mantém a chave "em uso"?** *Aberto, e não se fecha numa sessão.* A
   documentação não define o que conta como uso; o ciclo é de três meses (desabilita) e seis
   (expira). Medido de passagem, antes da prova: a chave de teste de outubro da mesma conta foi
   recusada com `401 invalid_access_token`. Não apuramos por quê, e de outubro a dezembro são menos
   de três meses — não é uma observação do ciclo documentado. A documentação usa o mesmo código para
   chave desabilitada, expirada ou excluída: pela resposta não dá para saber qual é. Os eventos
   `ACCESS_TOKEN_*` foram aceitos no cadastro do aviso; nenhum chegou durante a sessão.
9. **Em quantos segundos o aviso chega depois do pagamento simulado?** Em 15 pagamentos espaçados,
   cada um feito só depois de as duas entregas de criação terem chegado, a entrega do pagamento
   chegou entre 1,8 e 5,5 s depois de a chamada do pagamento responder, com mediana de 3,2 s (aviso
   sequencial), e entre 1,9 e 6,2 s, mediana 3,4 s (não sequencial). Contado do envio da chamada,
   some 0,5 a 0,8 s. É o melhor caso: nos quatro pagamentos feitos fora da série, cada um logo
   depois de outro evento da mesma cobrança, a entrega levou de 3,7 a 11,7 s. Esses números incluem
   o caminho até o receptor de teste: um POST da máquina da prova pelo mesmo endereço público levava
   de 0,7 a 1,4 s para chegar nas calibragens feitas antes e depois da série, e de 0,7 a 1,9 s na
   sessão inteira — dá a ordem de grandeza, não é o trecho que o Asaas percorre. Pela hora que o
   Asaas grava no evento (sem fuso; lida como horário de Brasília, o que as próprias diferenças
   confirmam), comparada com a hora do cabeçalho da resposta do pagamento, as duas com resolução de
   1 s, o evento é gerado de 0 a 3 s depois da resposta no aviso sequencial (mediana 2 s) e de 0 a
   2 s no não sequencial. Em rajada de 5 pagamentos seguidos, a entrega do não sequencial chegou em
   4 a 10 s e a do sequencial em 11 a 26 s. Quando os pagamentos começaram, o sequencial ainda tinha
   na fila 2 das 5 entregas de criação; ele entregou um evento a cada 3,6 a 5,6 s. Não separamos
   quanto desse ritmo é do Asaas e quanto é do receptor de teste.
   *Aberto:* o tempo em produção, onde há a liquidação do Pix e a fila real.

**Outras medidas da mesma sessão**

- **Cobrança apagada.** `DELETE` numa pendente devolve `deleted: true`. Relida pelo id, ela continua
  com `status: PENDING` e ganha `deleted: true`: quem lê só o `status` não vê que foi apagada.
  `GET /v3/payments/{id}/status` passa a devolver 404, a busca pela referência deixa de achá-la, e
  pedir o código de novo (`GET …/pixQrCode`) devolve `400 invalid_action` ("foi removida e não pode
  ser paga"). Mas o código que já tinha sido lido continuou decodificando como pagável: o
  decodificador, chamado menos de um segundo depois de apagar, devolveu `canBePaid: true` (uma
  amostra).
- **No simulador, cobrança apagada pode voltar paga.** O pagamento simulado de uma cobrança apagada
  foi aceito: ela foi restaurada (`PAYMENT_RESTORED`) e recebida (`PAYMENT_RECEIVED`). O simulador
  não é um banco, e o decodificador (item anterior) só diz que o código continua legível como
  pagável. *Aberto:* se um banco de verdade paga o código de uma cobrança apagada, e por quanto
  tempo. É o caso do desfecho "pago fora do prazo" da seção 8.3 (pago em cobrança cancelada ou
  expirada vira "Pago — conferir"), e é por isso que a conferência periódica relê as canceladas
  durante uma carência (seção 8.4).
- **Cobrança em atraso continua pagável** no simulador, e o decodificador também a lê como pagável.
  O atraso era de um dia, produzido pelo ambiente de teste, que troca o vencimento para a véspera e
  guarda o original em `originalDueDate`.
- **O corpo do aviso não é a situação da hora do acontecimento nem a da hora em que ele chega.**
  Chegou adiantado em relação ao nome do evento (o `PAYMENT_CREATED` de um boleto pago logo depois
  de criado veio com `RECEIVED`) e chegou atrasado em relação à situação real (no aviso sequencial,
  um `PAYMENT_CREATED` dizendo `PENDING` foi entregue mais de 3 s depois de a cobrança já estar
  `RECEIVED`). Confirma a regra do desenho: o aviso é pista, e a situação é sempre relida.
- **Cliente sem CPF.** O cadastro do cliente sem documento é aceito; a recusa vem na cobrança
  (`400 invalid_object`, "é necessário preencher o CPF ou CNPJ do cliente").
- **A referência não é única.** Duas criações com a mesma referência geram duas cobranças, e a busca
  pela referência devolve as duas: a proteção contra criar em dobro é do CRM.
- **Cadastro do aviso.** O Asaas não chamou o endereço ao cadastrar (dois minutos de silêncio). Um
  segundo cadastro com a mesma URL, os mesmos eventos e o mesmo tipo de envio é recusado
  (`400 invalid_object`, "Já existe uma configuração para os eventos com os mesmos atributos"); a
  mesma URL com query diferente é aceita, e a query chega intacta em toda entrega. A resposta do
  cadastro devolve o segredo informado; sem segredo, o Asaas gera um e o devolve ali. Um evento que
  não está na lista da referência (`PIX_CREDIT_RECEIVED`, que a documentação manda habilitar pela
  tela) foi aceito no cadastro pela API; nenhum chegou, e o aceite no cadastro não diz se ele seria
  entregue.
- **Entrega do aviso no ambiente de teste.** `User-Agent: Asaas_Hmlg/3.0`; corpo com `id`, `event`,
  `dateCreated`, `account` e `payment`; `dateCreated` em hora local, sem fuso. No Pix simulado
  chegam `PAYMENT_CREATED` e `PAYMENT_RECEIVED`, sem `PAYMENT_CONFIRMED`. As datas de pagamento da
  cobrança (`paymentDate`, `clientPaymentDate`, `confirmedDate`) vêm sem hora.
- **Resposta sem corpo.** Cobrança inexistente devolve 404 sem corpo nenhum: o adaptador não pode
  esperar `errors[]` em todo erro.
- **Limites** vistos nos cabeçalhos `RateLimit-*` do ambiente de teste, com a janela que o próprio
  cabeçalho indica. Por janela de 60 s: ler uma cobrança, 100; listar cobranças, 140; ler só a
  situação, 250; decodificar um código Pix, 10. Por janela de 10 s: criar cobrança, 100. Servem de
  ordem de grandeza para o teto de leituras da conferência periódica.
- **Chave recusada.** No endereço de teste, a mesma chamada devolveu `401` com códigos diferentes:
  `invalid_access_token_format` para um texto com o prefixo de teste e o resto inventado,
  `invalid_environment` para o prefixo de produção, e `invalid_access_token` para um texto sem
  prefixo e para a chave de outubro. (Sondas feitas antes da prova; o resultado foi transcrito para
  os registros.)
- **Página do link de pagamento.** Mostra os dados cadastrais da conta que cobra (nome, documento,
  e-mail e endereço). Vale lembrar a empresa disso quando o link entrar.

**O que esta prova não cobre**

- Tudo é ambiente de teste: nenhuma instituição é acionada, e os tempos e limites são os dele.
- Valem só enquanto o simulador se comportar como um banco: a cobrança apagada que volta paga, a
  cobrança em atraso que aceita pagamento, a recusa de apagar uma cobrança recebida, o pagamento ir
  direto a `RECEIVED`, os eventos que chegam e os tempos da pergunta 9.
- O que um banco de verdade faz com um código depois de a cobrança ser apagada, vencer ou já ter
  sido paga, e com um QR avulso apagado, vencido ou já usado.
- Conta sem chave Pix, conta não aprovada, conta de pessoa física, chave com permissão mínima, e a
  identidade lida com outra chave da mesma conta.
- O pagamento de um Pix avulso até o fim, o lado recebedor (valor diferente; contas em que o crédito
  Pix entra sem cobrança vinculada), e o link de pagamento preenchido por um pagador.
- O estado `CONFIRMED`, o ciclo de vida da chave, e por que a chave de outubro foi recusada.
- O id do evento na reentrega e entre dois avisos do mesmo tipo de envio.
- A validade real dos códigos: só o campo `expirationDate` foi lido.
- A medida de tempo passou por um endereço público temporário; os números estão dados com essa
  parcela declarada, não descontada.

A evidência (chamadas, respostas e entregas) ficou com o autor da prova, fora do repositório. Não
tem chave nem segredo, e o identificador da conta e a chave Pix aparecem trocados por um resumo.
Os identificadores de cobrança, link e QR da conta de teste aparecem como vieram, e por isso ela
não é publicada. O texto desta seção passou por quatro revisores automáticos independentes (método,
números, o que pode ir a público e coerência com o resto do desenho) antes de entrar.

As perguntas abertas pedem uma segunda rodada, ainda sem data, com o que esta não tinha: outra chave
da mesma conta (de preferência com a permissão mínima), um pagador que não seja a própria conta, uma
conta sem chave Pix, e uma pessoa para preencher a página do link.

## 16. Lido, não provado

- **Gateways**: o que este documento afirma sobre Mercado Pago, Pagar.me e as plataformas de
  catálogo vem da documentação pública lida em 16/12/2026. Do Asaas, uma parte foi medida em 17/12
  na conta de teste (seção 15); continua só lido: conta sem chave Pix, permissão mínima da chave,
  link de pagamento, conciliação e lado recebedor do Pix avulso, ciclo de vida da chave e a
  identidade lida com outra chave. E o que foi medido com pagamento simulado vale só enquanto o
  simulador se comportar como um banco. Mercado Pago (link sem dado do pagador
  e aviso por cobrança; copia e cola exige e-mail; pagamento de teste não dispara o aviso) e Pagar.me
  (copia e cola exige nome, e-mail, documento e telefone; aviso só por cadastro manual, sem
  assinatura documentada) ficam para depois de prova própria. O Stripe não foi lido para este eixo.
- **WhatsApp**: na conexão por QR, a versão do WAHA fixada na `main` não envia botões, e as rotas de
  Pix nativo só existem na imagem de desenvolvimento, em outro motor. O caminho é texto. A API
  oficial tem mensagem e modelos de pagamento com botão de copiar: melhoria futura.
- **Código Pix**: a conferência (prefixo e CRC16) foi validada contra os exemplos do Banco Central
  e, em 17/12, contra dois códigos emitidos pelo Asaas em conta de teste (um de cobrança, um de QR
  estático).
- **Código**: lido, não executado. Onde este desenho diz que um teste reprova, é leitura do teste.
- **Medido**: a tabela da conta de recebimento, vazia, ocupa 32 kB num Postgres 17 descartável (com
  a chave primária, o índice do localizador e o de uma conta ativa por empresa).
- **Não medido**: quantas instalações têm o módulo ligado; quanto tempo a entrega da IA leva em cada
  molde (é o protótipo da Entrega 4).

## 17. Escolhas do autor que o dono pode trocar

O dono decidiu as quatro linhas de 16/12 da seção 2. O que segue é escolha de quem escreveu, e a
ADR-0009 as marca do mesmo jeito. As que a Entrega 1 usa (1, 2, 4, 5, 11, 12, 13, 14, 15, 16 e 17)
ficam firmes enquanto ela é construída; se o dono trocar alguma depois, o retrabalho é nosso.

1. Asaas primeiro; Mercado Pago e Pagar.me só depois de prova própria.
2. A primeira entrega cobra só por Pix e pede CPF ou CNPJ uma vez por contato. **Pix sem pedir CPF**
   depende da prova e vem na Entrega 3.
3. "Personalizado" não existe como opção genérica: o modo manual só conhece a InfinitePay.
4. Reaproveitar a chave de módulo `link_de_pagamento` (quem já ligou passa a ver **Receber
   pagamentos**; nada cobra sem a empresa conectar a conta).
5. "Pagou = negócio ganho" vira escolha de quem cobra, com o padrão de hoje; para a IA, só fecha
   quando é o total de uma proposta aceita.
6. Lembrete pelo prazo embutido na cobrança, e não como fluxo de follow-up; a espera "até o
   vencimento" no editor de follow-up fica para depois.
7. A IA não cobra em grupo, nem onde "valores e negociação com a equipe" está ligado.
8. Freio: cobranças da IA canceladas pela equipe devolvem o agente a "só sugere".
9. Pix com a chave da empresa só pela porta da pessoa.
10. Mesma conta nos dois eixos: a tela avisa, não recusa.
11. Nomes: Cobrar, Receber pagamentos, Pagamentos de clientes, `crm_solicitar_pagamento`.
12. Das três saídas listadas na #6441, a regra automática: texto que é um código Pix válido sai sem
    assinatura. O campo "enviar sem assinatura" por mensagem, para cupom e código de rastreio, fica
    como pedido à parte.
13. Modo de teste: dentro do recurso funciona igual, com selo; por padrão só registra, e não vira
    venda nem número.
14. A tabela da conta de recebimento entra no núcleo (ADR-0009, relação com a ADR-0002).
15. Quem entrega link e código é o sistema, nunca o modelo (ADR-0009, D5).
16. O aviso do Asaas é registrado com envio não sequencial (veio da prova de 17/12).
17. Cancelar continua na Entrega 1 mesmo sem saber se um banco ainda paga o código já entregue: o
    diálogo avisa, a conferência periódica relê as canceladas durante uma carência, e o que entrar
    vira "Pago — conferir" (veio da prova de 17/12).

## 18. O que fica para quem constrói

Nomes internos de arquivos e funções; como o transporte do Asaas é compartilhado; o layout fino das
telas, seguindo os componentes existentes; os textos finais das mensagens; os números dos limites,
das carências e dos prazos de conferência (com o valor escolhido escrito no PR); o corte em PRs
dentro de cada entrega — desde que cada um passe nas cercas e nenhuma peça entre sem quem a usa.

## 19. Como este desenho foi revisado

Antes de ser publicado, passou por três rodadas de revisores automáticos independentes, cada um com
uma lente (quem vai construir, fatos de código, fatos de gateway, o que pode ir a público, quem
escreveu os PRs abertos, fidelidade ao pedido do dono). **Naquelas três rodadas os revisores leram
código e documentação; nada tinha sido executado contra gateway nenhum.** A primeira rodada
reprovou o rascunho em seis pontos. A
segunda apontou, entre outros, que o modo de teste contradizia o aceite, que o cartão não podia
confiar num retrato gravável pela sessão e que o impacto nos PRs abertos era maior do que o texto
dizia. A terceira conferiu a versão corrigida e ainda achou dependências não ditas (a prova do
Asaas) e desencontros entre este desenho e a ADR. O que cada rodada apontou foi tratado ou está
declarado como aberto nas seções 15 a 17; rever o texto continua sendo possível enquanto este PR
estiver em rascunho. Depois disso, em 17/12, a prova da seção 15 rodou na conta de teste do Asaas; o
texto dela e as edições que ela pediu no resto do documento passaram por quatro revisores
automáticos (método, números, o que pode ir a público e coerência).
