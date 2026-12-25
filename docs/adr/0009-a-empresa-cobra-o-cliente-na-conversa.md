# ADR-0009 — A empresa cobra o cliente dela na conversa

- **Status:** aceita em 2026-12-16 pelo dono do produto (@melgarafael), nas quatro respostas do §Aceite; as escolhas do autor ficam marcadas e são revisáveis pelo dono
- **Data:** 2026-12-16
- **Contexto medido em:** `92cecc78cf` (`main`, 16 commits depois da release 1.153.0)
- **Lei que muda:** a regra de produto do degrau 1, "quem envia é uma pessoa, sempre" (§O que muda de lei); a leitura da D10 da [ADR-0005](0005-plataforma-de-modulos-de-terceiro.md) para pagamento; **só para este caso**, a direção de `docs/specs/16-spec-tres-papeis-do-agente.md` em que o papel que conversa não tem ferramenta de escrita, e a condição 2 da [ADR-0002](0002-tabelas-de-modulo-num-banco-so.md) (§Relação com a ADR-0002)
- **Desenho que a detalha:** [`docs/superpowers/specs/2026-12-16-pagamentos-na-conversa-design.md`](../superpowers/specs/2026-12-16-pagamentos-na-conversa-design.md)
- **Relacionado:** #3509 (origem do degrau 1), #3590 (degrau 1, mesclado), #4058 (cobrança dentro da conversa), #4093 e #4241 (peças abertas de @webtecnica), #6441 (código Pix sai com o nome do atendente)

---

## Contexto

O produto já tem três eixos de dinheiro declarados na [ADR-0004](0004-cobranca-do-revendedor.md) (o
mantenedor, o operador de agentes e o dono da instalação cobrando as empresas que hospeda) e um
quarto, fora do produto, na ADR-0005 (o autor de módulo cobrando a organização). Nenhuma ADR
registra o eixo que os usuários mais pedem: **a empresa cobrando o cliente dela**.

Esse eixo já existe em código, pela metade. O degrau 1 (#3590, release 1.106.0) pôs na `main` o
módulo opcional `link_de_pagamento`, a tabela de núcleo `pagamento_recebimentos` e as funções de
`lib/pagamentos/registrar.ts` e `lib/pagamentos/confirmar.ts`: a atendente registra o valor, cola um
endereço de aviso no aplicativo do meio de pagamento, e o aviso de "pago" fecha o negócio. Só
InfinitePay, sem tela, sem credencial, sem releitura no provedor.

O degrau 1 também escreveu uma regra de produto nos cabeçalhos do próprio código: "Nada aqui envia
mensagem: quem envia é uma pessoa, sempre" e "Nada sai daqui para o WhatsApp". A pesquisa que a
ADR-0005 cita, `docs/research/modulos/pagamentos-e-fiscal.md`, diz o mesmo em outras palavras: link
como rascunho sugerido, ferramenta de IA só de leitura, "pagamento é caminho frio".

Em 16/12/2026 o dono pediu o caminho inteiro: a empresa conecta o próprio gateway, uma pessoa ou o
agente de IA gera a cobrança na conversa, o sistema entrega o link e o Pix copia e cola, o pagamento
é reconhecido sozinho e alimenta funil, lembretes, automações e números. Isso não cabe na regra
escrita. Esta ADR registra o que muda e o que continua.

## Decisão

### D1 — Existe o eixo "a empresa cobra o cliente dela", e ele é núcleo com chave

O ponto — o registro da cobrança, o serviço que a cria, o sinal de pago e a entrega na conversa — é
**núcleo**, atrás de um módulo opcional desligado de fábrica. O provedor é **parte opcional do
próprio repositório**: um adaptador atrás de uma porta, que só age quando a empresa conecta a
própria conta. É a leitura que o #3590 já publicou para a D10 ("o ponto é núcleo e o provedor é
módulo"): "módulo" aqui é parte opcional, não código de terceiro.

Vocabulário, tabelas, credenciais e avisos deste eixo **não se misturam** com os da cobrança do
revendedor. O que se compartilha é comportamento de transporte, nunca dado.

### D2 — A cobrança tem um registro só

`pagamento_recebimentos` é a tabela da cobrança. Ela ganha contato, descrição, prazo, instrumento,
autor e a conta que a criou. Não nasce segunda tabela para "cobrança avulsa": duas respostas para
"este cliente pagou?" é o defeito que o registro existe para impedir.

### D3 — A conta de recebimento é da empresa, tem identidade e não se troca em silêncio

Vale o que o dono já decidiu: credencial por empresa, sem herdar a conta da instalação; empresa sem
conta própria não cobra, e a tela diz. Soma-se: a conexão guarda **qual conta** respondeu no
gateway; a cobrança guarda **de qual conexão** nasceu; conferir um pagamento usa a credencial
daquela conexão. Trocar de conta cria conexão nova, pede confirmação reforçada, grava auditoria e
avisa os administradores. A sessão do navegador não escreve nessa tabela nem lê segredo.

### D4 — O aviso só acorda a conferência; "pago" tem nível de prova

É a D4 da ADR-0004 aplicada a este eixo: em conta conectada, o aviso do gateway nunca é fonte de
estado. A rota confere a origem, extrai só a pista, casa com uma cobrança local e **relê no
gateway**; só então marca pago, por compare-and-set. O corpo do aviso não é guardado. Uma
conferência periódica cobre o aviso perdido — e por isso o "pago" pode chegar sem aviso nenhum.

O modo manual do degrau 1 continua existindo, sem credencial e sem releitura, e por isso com prova
menor. Toda cobrança paga declara a prova: conferida no gateway, avisada sem conferência, ou baixa
manual. **Só a primeira envia mensagem ao cliente.** A segunda faz o que já fazia na 1.106.0.

Em conta conectada, dinheiro que chega fora do esperado (a menor, a maior, em dobro, depois de
cancelada) nunca é descartado em silêncio: vira estado visível e aviso à equipe. O modo manual, que
hoje só registra a divergência no log do servidor, ganha o mesmo aviso na Entrega 2 do desenho — é a
única mudança de comportamento prevista para ele.

### D5 — O sistema entrega; o modelo nunca escreve link nem código

Link de pagamento e Pix copia e cola são montados e enviados pelo sistema, em mensagem própria. O
texto do agente passa por sete transformações antes de chegar ao canal (formatação, estilo,
apresentação, rodapé, voz, divisão em bolhas e assinatura), e mais de uma delas invalida um código
Pix. A ferramenta devolve ao modelo uma situação em frase pronta, nunca o link, o código ou o
identificador do gateway. Onde o modelo lê mensagens, a mensagem do sistema aparece mascarada.

Como regra geral de envio: **texto que é um código Pix válido sai sem a assinatura do atendente**,
de qualquer origem, em toda instalação — com ou sem este módulo. No caminho do agente, também sem
voz e sem divisão em bolhas.

### D6 — O sistema pode enviar ao cliente, sem clique humano, três coisas

1. **A cobrança que o cliente pediu no turno**, quando o agente a gera.
2. **O aviso de pagamento conferido** ("recebemos seu pagamento"), em texto fixo da empresa.
3. **O lembrete da cobrança**, pelo prazo, em texto fixo.

As três são mensagem do sistema, com texto que o modelo não escreve. Cada uma confere, antes de
sair: contato bloqueado (o que inclui quem pediu para parar), janela e ritmo do canal e a janela de
24 horas do canal oficial. São mensagens transacionais, como o lembrete de compromisso. A empresa
liga e desliga o aviso e o lembrete na tela.

### D7 — O agente gera cobrança no turno, só de preço que o servidor conhece

A decisão de cobrar fica com quem lê a conversa. A ferramenta é de risco crítico, ligada por agente,
fora do Operador, e só existe dentro do turno. Ela cobra sozinha apenas o valor que o **servidor**
resolve: item do catálogo, sinal cadastrado do serviço ou total de proposta aceita. Valor combinado
na conversa não vira cobrança: vira sugestão para uma pessoa aprovar, pela porta da pessoa.

O motivo é o golpe previsível. O cliente não tenta fazer a IA cobrar mais; tenta fazê-la cobrar
menos. Teto de valor não protege disso, e o valor do negócio também não, porque o próprio modelo o
grava.

### D8 — Eventos de pagamento são do servidor e carregam só ponteiros

Todo evento `pagamento.*` nasce reservado ao servidor, com payload de identificadores, valor, moeda,
situação e prova — nunca link, código, descrição ou dado do pagador. Cada tipo entra junto com o seu
primeiro consumidor, e todo consumidor relê a cobrança antes de agir: o evento é pista, não prova.

## O que nesta ADR é decisão do dono e o que é escolha do autor

**Decisão do dono** (as quatro respostas do §Aceite e as anteriores, que o desenho lista):

- o ponto é núcleo e o provedor é parte opcional (D1, primeira parte);
- o registro é um só (D2);
- a conta é da empresa, sem herdar a da instalação (D3, primeira frase);
- reler no provedor antes de marcar pago (D4, primeira parte);
- o aviso de pagamento ao cliente (D6, item 2);
- o agente cobra sozinho só preço cadastrado, e o resto vira sugestão a uma pessoa (D7);
- o Pix do gateway primeiro.

**Escolha do autor**, revisável pelo dono sem nova ADR:

- pôr a tabela da conta de recebimento no núcleo, e reaproveitar a chave de módulo
  `link_de_pagamento` em vez de criar outra (D1, restante);
- a identidade da conta e a troca reforçada (D3, restante);
- os níveis de prova e os estados para dinheiro fora do esperado (D4, restante);
- quem entrega link e código é o sistema, e a regra geral do código Pix sem assinatura, entre as três
  saídas que a #6441 lista (D5);
- a cobrança do agente e o lembrete como mensagens do sistema, e o lembrete como coisa da cobrança,
  não do follow-up (D6, itens 1 e 3);
- o agente não cobrar em grupo nem onde a empresa reservou valores e negociação à equipe, e o freio
  que devolve a "só sugere" o agente cujas cobranças a equipe cancela (desenho, seção 11.1);
- eventos reservados ao servidor, só com ponteiros (D8);
- o modo de teste: funciona igual dentro do recurso, marcado, e por padrão só registra.

## O que muda de lei

| Onde estava escrito | O que dizia | O que passa a valer |
|---|---|---|
| cabeçalho de `lib/pagamentos/registrar.ts` | "quem envia é uma pessoa, sempre" | D5 e D6 |
| cabeçalho de `lib/pagamentos/confirmar.ts` | "nada sai daqui para o WhatsApp" | D6, item 2 |
| cabeçalho de `app/api/v1/conversations/[id]/pagamentos/route.ts` | enviar é sempre um clique humano | D5 e D6 |
| cabeçalho de `app/api/v1/webhooks/pagamento/[provedor]/route.ts` | o pagamento não é relido na API do provedor | em conta conectada é sempre relido (D4) |
| `docs/research/modulos/pagamentos-e-fiscal.md` | link como rascunho sugerido, nunca envio direto; ferramenta de IA só de leitura; "pagamento é caminho frio" | superada nesses três pontos por D5, D6 e D7; o restante segue como histórico |
| ADR-0005, tabela das ondas, prova de aceite da O2 ("um módulo de pagamento real") | pagamento como prova da classe `connected` | o pagamento é núcleo (D1). `docs/specs/33-spec-modulo-conectado.md` já registrava que "o pagamento está indo para o núcleo"; a prova da O2 é a que aquela spec definir |
| nota da release 1.106.0 e texto do módulo | "a empresa não precisa configurar chave nenhuma"; "por enquanto pela API" | continua verdade para o modo manual; a conta conectada é opcional e explícita, e o texto do módulo é reescrito quando ele ganhar porta |
| assinatura de mensagens (#2066) | toda mensagem de pessoa e de IA leva o nome na frente | menos a que é um código Pix válido (D5) |

Os comentários de código mudam junto com o código de cada entrega: enquanto o código não muda, eles
descrevem o código.

## Relação com a ADR-0002

`pagamento_recebimentos` já é núcleo desde o degrau 1, pela tripla comum. A tabela da conta de
recebimento entra pelo mesmo caminho, como **capacidade do núcleo com chave**: está no baseline de
toda instalação, e quem não liga o módulo a carrega vazia. Isso **revisa a condição 2 da ADR-0002,
só para este caso**. É escolha do autor, marcada como tal acima, e fica sujeita ao dono; como a
ADR-0004 pede, **não vira precedente**.

**O peso, medido.** A tabela vazia ocupa **32 kB** (32768 bytes: nenhuma página de dados, três
índices e o índice da área de valores longos) num Postgres 17.12 descartável — com as colunas do
#4093 mais as que o desenho acrescenta, a chave primária, o índice do localizador e o de uma conta
ativa por empresa; sem as referências e as policies, que não ocupam página. A medida saiu de
`pg_total_relation_size`. A ADR-0004 registra 48 kB para as duas tabelas da cobrança.

O motivo estrutural: a tabela da conta é lida pelo serviço de criação, pela rota de aviso e pela
capacidade que decide o que o agente oferece — peças do núcleo — e a tabela da cobrança, que é
núcleo, aponta para ela. Uma provisionadora de módulo não pode ser referenciada assim.

## Relação com a ADR-0004

Os dois eixos convivem na mesma instalação e podem usar o mesmo provedor. Por isso: nenhuma leitura
padrão de chave neste eixo (o registro de adaptadores da cobrança cai na chave da instalação por
padrão; aqui a chave é sempre injetada, senão a venda de uma empresa hospedada cairia na conta de
quem hospeda); espaço de deduplicação de avisos próprio; aviso identificado no gateway pelo
identificador que ele devolveu, nunca por nome. Quando a mesma conta serve aos dois eixos, os avisos
chegam às duas rotas: a tela de conexão avisa e recomenda separar.

## Relação com a ADR-0005

- **D2 e D6**: nenhum código de terceiro entra, e nenhum módulo fica no caminho quente. O adaptador
  é arquivo do repositório, revisado como qualquer outro, e a entrega usa o caminho de envio do
  próprio host.
- **D10**: "cada ponto novo entra com contrato, consumidor e prova dos dois lados". Vale por
  entrega: a conta de recebimento entra com a tela que a conecta e o botão que cobra; cada evento
  entra com o seu consumidor.
- **Recusados que continuam recusados**: envio de mensagem por token de módulo e instrução de pacote
  no prompt do agente. Nada aqui os reabre: a ferramenta de cobrança não serve a token externo.

## Relação com a separação entre fala e operação

`docs/specs/16-spec-tres-papeis-do-agente.md` aponta para um Conversador de "leitura e fala —
nenhuma escrita", com a operação depois do envio, e `docs/doctrine/sistema-vivo.md` pede que o
sistema nunca seja mais rápido do que o humano consegue interromper. Esta ADR abre uma exceção
declarada, pelas razões abaixo:

- a decisão de cobrar depende de ler a conversa, e o Operador não a lê; a proposta já fica com quem
  conversa pelo mesmo motivo;
- o efeito tem volta: a cobrança enviada é cancelável até ser paga — no Asaas, cancelar apaga a
  cobrança, mas o código já entregue pode continuar pagável (desenho, seção 15); o que entrar depois
  vira "Pago — conferir" —, e o pagamento é devolvível no gateway. O que não tem volta é a mensagem,
  e ela só sai para pedido do próprio cliente, com preço cadastrado, dentro de limites por contato e
  por dia;
- o que o modelo decide é **se** cobra e **o quê**; valor, pessoa, negócio e texto são do servidor;
- no modo em que uma pessoa aprova as respostas, nenhuma cobrança nasce sem o clique dela.

Quanto tempo o cliente espera quando o gateway demora, e se a entrega acontece dentro do turno ou
logo depois dele, é medido em protótipo antes de a entrega da IA ser construída. O desenho fixa o
contrato de fala: o agente diz que está enviando e só afirma que enviou com o registro da entrega.

## Consequências

**Positivas**

- Uma resposta só para "este cliente pagou?", com a prova declarada.
- O código Pix chega inteiro, de qualquer origem.
- Gateway novo é um arquivo atrás de uma porta, sem migration.
- Quem não liga o módulo não vê diferença, com uma exceção deliberada: a regra do código Pix sem
  assinatura vale para toda instalação que usa a assinatura de mensagens. Quem ligou o módulo e não
  conecta conta segue como na 1.106.0.

**Custos assumidos**

- Uma tabela de núcleo a mais (a conta de recebimento): 32 kB vazia.
- O sistema passa a enviar mensagem sem clique humano em três casos. É risco de reputação do número
  e por isso cada envio confere as travas e nasce desligável.
- A porta de adaptadores é mais um contrato para manter; o kit de conformidade só nasce com o
  segundo adaptador.
- Uma exceção escrita à direção de que o papel que conversa não escreve.
- Os PRs abertos #4093 e #4241 foram construídos sobre outro contrato. O que se aproveita deles é
  desenho e comportamento, com o crédito de quem os escreveu; o desenho lista o que muda.

## Alternativas consideradas e recusadas

| Recusado | Por quê | Reconsideraríamos se |
|---|---|---|
| Provedor como módulo de terceiro, fora do repositório | a doutrina de extensões não dá a uma extensão credencial, webhook nem autoridade para movimentar dinheiro; o registro de adaptadores é estático | a classe `connected` existir, com consentimento, e houver provedor que ninguém do projeto consiga manter |
| Segunda tabela para a cobrança avulsa | duas fontes para o mesmo fato | nunca para o mesmo fato; cobrança recorrente é outro fato e teria desenho próprio |
| O CRM executa uma chamada HTTP que a empresa descreve | criar cobrança pede um contrato por gateway de qualquer jeito, e o aviso de um gateway desconhecido não tem como ser conferido | houver um formato de cobrança padronizado entre gateways |
| O agente escreve o link e o código na resposta | sete transformações de texto entre o modelo e o canal | nunca |
| Teto de valor como guarda do agente | barra cobrar a mais; o ataque é cobrar a menos | — |
| Confiar no aviso do gateway em conta conectada | nenhum dos gateways lidos assina o aviso de forma que dispense a releitura | um gateway assinar o corpo com segredo por conta e a releitura custar caro demais |
| Lembrete pelo prazo como inscrição de follow-up | o motor tem uma vaga por contato e cancela a inscrição quando a conversa é encerrada | o motor ganhar um segundo trilho por contato |
| Guardar no cartão da conversa um retrato da situação | a sessão consegue alterar os metadados da mensagem; o cartão lê a tabela, que só o servidor escreve | — |

## O que esta ADR não decide

- Quais gateways entram depois do Asaas, e em que ordem.
- Cartão, boleto, parcelamento, juros, multa, desconto, assinatura e recorrência.
- Lançamento no caixa, conciliação de extrato e nota fiscal.
- Devolver dinheiro a partir do CRM.
- Cobrança criada por token de API ou por cliente MCP externo.
- O mecanismo de entrega da cobrança gerada pelo agente (dentro do turno ou logo depois): sai do
  protótipo previsto no desenho.

## Aceite

**Aceita em 2026-12-16 pelo dono do produto**, no chat, com as quatro respostas pela recomendação
(documento interno de decisão 524, fora deste repositório):

| # | Escolha | Decisão |
|---|---|---|
| 1 | O desenho é a especificação da parte "conectar a conta e cobrar pela conversa", que segue com @webtecnica; o registro da cobrança é uma tabela só | **Sim** |
| 2 | O agente cobra sozinho só o que tem preço cadastrado; valor combinado vira sugestão para uma pessoa aprovar | **Sim** |
| 3 | O cliente recebe um aviso fixo quando o pagamento é conferido no gateway | **Sim** |
| 4 | Começar pelo Pix do gateway; o Pix com a chave da empresa vem logo depois, rotulado como confirmação manual | **Sim** |

O aceite não implementa nada. Para ver o que já chegou à `main`:

```bash
git log --oneline origin/main -- lib/pagamentos app/api/v1/webhooks/pagamento
```
