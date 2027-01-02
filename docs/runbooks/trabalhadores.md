# Trabalhadores de IA: ligar, usar e desligar

Trabalhadores é uma equipe de IA que ajuda a sua empresa por dentro. Ela lê as conversas e os números, mostra o que está atrapalhando, com a conversa que prova, e deixa a melhoria pronta. Só muda o que você aprovar, ou o que couber num limite que você autorizou antes.

Ela não conversa com clientes. Quem conversa é o agente, que fica em outra parte do sistema.

O módulo é opcional e vem desligado.

## O que o servidor precisa

- Processador x86_64. Servidor ARM ainda não funciona.
- 8 GB de memória no total, com 2,5 GB livres na hora de ligar.
- 3 GB livres no disco.
- Docker 28 ou mais novo.

O comando de ligar confere tudo isso antes de mudar qualquer coisa. Se faltar algo, ele diz o que é e para.

Você também precisa de uma destas duas coisas: a sua conta do Claude Code ou do Codex, ou uma chave de API da Anthropic ou da OpenAI.

## Abrir o terminal do servidor

Os comandos deste guia rodam no servidor, não no seu computador nem na tela do CRM. Se o CRM foi instalado por outra pessoa, mande este guia para ela.

1. Abra o terminal. No painel da hospedagem costuma haver um botão para isso. Do seu computador, o comando é `ssh root@SEU_IP`, com o número do seu servidor no lugar de `SEU_IP`.
2. Entre na pasta em que o CRM foi instalado, a que tem a pasta `hostgator-setup-kit` dentro. Pela instalação padrão, ela se chama `deskcommcrm`:

```bash
cd deskcommcrm
```

Em todos os comandos, escreva `claude` se você usa o Claude Code, ou `codex` se usa o Codex. O que vem depois de `#` é só explicação.

## Ligar

São três passos, nesta ordem.

### 1. Instalar o módulo

Quem administra o servidor entra no CRM, toca no círculo com as próprias iniciais, no alto da tela, depois em **Modo administrador** e em **Módulos**. Em **Trabalhadores de IA**, toca em **Instalar**.

### 2. Ligar o programa no servidor

No terminal, na pasta do CRM, rode uma destas linhas:

```bash
bash hostgator-setup-kit/trabalhadores.sh ligar claude         # Claude Code
bash hostgator-setup-kit/trabalhadores.sh ligar codex          # Codex
bash hostgator-setup-kit/trabalhadores.sh ligar claude codex   # os dois
```

Se você vai usar uma chave de API, ligue o programa do fornecedor dela: chave da Anthropic pede `ligar claude`, e chave da OpenAI pede `ligar codex`. Com o programa errado, a chave é aceita na tela, mas as tarefas ficam na fila.

O comando baixa cerca de 300 MB por programa e reinicia o CRM, que fica fora do ar por alguns instantes. Se algo der errado, ele desfaz e volta para como estava.

### 3. Ligar na empresa

Quem administra a empresa abre **Configurações › Configurar trabalhadores** e liga **Usar trabalhadores nesta empresa**.

Trechos das conversas que a equipe lê são enviados ao fornecedor da IA que você conectar.

## Conectar a sua conta ou uma chave

É a conta ou a chave que paga o uso da IA. Dá para usar as duas formas ao mesmo tempo, com trabalhadores diferentes.

### Com a sua conta do programa

No servidor, rode você mesmo, no terminal:

```bash
bash hostgator-setup-kit/trabalhadores.sh entrar claude   # ou codex
```

1. Ele mostra um endereço. Abra no navegador, entre com a sua conta e autorize.
2. No meio do caminho pode aparecer um código do fornecedor. Ele não é o código do CRM. No Codex, o terminal mostra um código junto com o endereço: escreva esse no site que abriu. No Claude Code, se o site mostrar um código no fim, copie e cole no terminal.
3. Espere o terminal dizer "Conta conectada." Logo depois ele mostra o código do CRM: 10 letras e números, com um traço no meio, abaixo da frase "digite este código na tela do CRM".
4. No CRM, abra **Configurações › Configurar trabalhadores**. Em **Conectar uma conta**, escolha a conta em **Qual conta** e escreva o código do passo 3 em **Código do servidor**.
5. Marque a frase que diz que a conta é sua e toque em **Conectar conta**.

O código vale por pelo menos 30 minutos. Para pedir outro:

```bash
bash hostgator-setup-kit/trabalhadores.sh codigo claude   # ou codex
```

Uma conta conectada assim só faz as tarefas de quem a conectou. Se outra pessoa da empresa quiser pedir tarefas, ela precisa de um trabalhador que use uma chave de API. Cada programa guarda um login por servidor: entrar com outra conta tira a que estava. As regras de uso e os limites da conta são os do fornecedor: confira no site dele.

### Com uma chave de API

1. No servidor, confira se o programa ligado é o do fornecedor da chave: `ligar claude` para a Anthropic, `ligar codex` para a OpenAI. Não precisa rodar `entrar`.
2. No CRM, abra **Agente de IA › Ver tudo em IA › Credenciais**, toque em **Adicionar credencial**, em **Provedor** escolha Anthropic ou OpenAI, conforme a sua chave, cole a chave e toque em **Salvar e validar**. Se ela já está lá e foi conferida, pule este passo.
3. Abra **Configurações › Configurar trabalhadores**. Em **Conectar uma conta**, escolha a chave em **Qual conta**, marque a frase sobre a cobrança e toque em **Conectar conta**.

Qualquer gerente ou administrador da empresa pode pedir tarefas aos trabalhadores que usam a chave.

## Quanto custa e quais são os limites

Com a sua conta, o trabalho gasta do limite de uso dela. Com uma chave, o fornecedor cobra pelo que for usado.

| Limite | Começa em | Onde mudar |
|---|---|---|
| Execuções por dia, na empresa toda | 24, que é o máximo | **Configurações › Configurar trabalhadores** |
| Gasto por mês com chave, na empresa toda | US$ 10 | **Configurações › Configurar trabalhadores** |
| Execuções por dia, de cada trabalhador | 6 | **Trabalhadores › Equipe › Editar** |
| Tempo de cada execução | 20 minutos | **Trabalhadores › Equipe › Editar** |
| Gasto de cada execução com chave | US$ 1 | **Trabalhadores › Equipe › Editar** |
| Gasto por mês com chave, de cada trabalhador | US$ 10 | **Trabalhadores › Equipe › Editar** |

Uma tarefa também pode ter o próprio gasto máximo, em **Nova tarefa › Mais opções › Gasto máximo em dólares**. O CRM calcula o gasto pelo consumo e por uma tabela de preços. O valor cobrado é o que aparece no site do fornecedor: ponha um limite lá também.

Os testes de correção contam nos mesmos limites. Antes de cada chamada, o CRM separa o máximo que ela pode custar. Por isso, perto do limite, uma tarefa pode parar com um pouco de valor sobrando.

Quando o próprio trabalhador pede um teste, ele para e a tarefa volta sozinha quando o teste termina, para ele ler o resultado. Isso gasta mais uma execução, dentro dos mesmos limites, e acontece até três vezes por tarefa. Enquanto espera, a tarefa mostra **Esperando o teste terminar.** Se houver uma proposta aberta, você pode decidir sem esperar: depois da sua decisão, a tarefa não volta por causa do teste. Se ela já estava na fila para ler o resultado, sai da fila. Se o trabalhador já estava lendo, ele termina, mas não prepara outra proposta no lugar da que você decidiu. Só pode trocar outra proposta da mesma tarefa que ainda espere a sua decisão. Vale o mesmo se você pausou a tarefa durante o teste e a retomou depois. O teste que você pede pela tela não acorda o trabalhador.

A base de conhecimento é cadastrada por você, em **Agente de IA › Ver tudo em IA › Conhecimento**. O trabalhador não cadastra texto nem arquivo. Se quer um agente que responda com a sua tabela de preços, cadastre a tabela, espere ela ficar pronta e peça ao trabalhador para usar esse material no agente. A proposta mostra o nome de cada material, e a ligação só vale depois que você aprovar.

O trabalhador liga o material ao criar um agente ou ao mudar um que já existe. Você também pode marcar na tela do agente, em **O que ele consulta antes de responder**. Se o agente nunca foi publicado, a mudança que você aprova fica no rascunho dele, e o atendimento só muda quando você publicar. Antes de aprovar, dá para testar a mudança: o teste compara o rascunho de agora com a versão nova.

Para preparar o material, o CRM precisa de uma chave da OpenAI, da OpenRouter ou do Google. Sem nenhuma delas, marque o material na tela do agente e, em **Como ele consulta esse material**, escolha **Leitura direta**.

Só uma tarefa roda por vez no servidor. Se houver cliente esperando resposta do agente, a tarefa espera.

## A primeira tarefa

1. Em **Trabalhadores › Equipe**, desça até **Modelos prontos**. Em **Analista**, toque em **Usar**. Ele só lê.
2. Se o trabalhador novo mostrar o aviso "Sem conta", toque em **Editar** e escolha uma em **Com qual conta ele trabalha**.
3. Toque em **Nova tarefa**, escolha **Investigar** e pergunte, por exemplo: "O que a IA não está sabendo responder?" Depois toque em **Criar tarefa**.
4. Quando terminar, abra a tarefa e, em **Entregas**, toque em **Abrir**. A análise diz quantas conversas foram lidas, quantas ficaram de fora e mostra a conversa que prova cada achado.

Não escreva nome, telefone nem outros dados de clientes no pedido.

### O que a equipe faz com a sua resposta

- **Isso confere?** Se você tocar em **Não** e escrever o que está errado, as próximas análises da empresa recebem a sua explicação e conferem de novo antes de repetir aquele achado. Ele ainda pode voltar, se houver prova nova. Vão as dez correções mais recentes, dos últimos 90 dias. Se outra pessoa disse que o mesmo achado confere, ele não conta como recusado. Não escreva telefone nem e-mail na explicação: a tela recusa. Ela recusa também números longos, como CEP, data só com números e número de pedido.
- **Monitorar**: cada análise seguinte que puder ler aquelas conversas procura o problema de novo e responde. Se ele voltou, o achado mostra **Apareceu de novo**, com o link, e volta a pedir atenção. Se não voltou, a tela diz em quantas conversas com mensagem nova se procurou, o que não prova que acabou. Mensagem que uma análise anterior já podia ler não conta.

Monitorar não cria rotina. Sem uma rotina ligada que possa ler aquelas conversas, a tela avisa que nada vai vigiar até alguém pedir outra análise.

Cada análise procura até 20 achados monitorados, escolhidos entre os 200 mais novos: desses, vêm primeiro os que esperam a vez há mais tempo.

Apagar os dados de um cliente também apaga o texto das análises que receberam achados das conversas dele.

## Aprovar e desfazer

Quando a equipe prepara uma mudança, ela aparece em **Aprovações** com o antes e o depois. Quando ela cria várias coisas de uma vez, cada uma vem resumida: toque em **Ver tudo** para ler o resto. A aprovação vale para o conteúdo inteiro. Você pode:

- **Aprovar e aplicar** tudo, ou desmarcar itens e aplicar só uma parte;
- **Pedir ajuste**, escrevendo o que mudar;
- **Rejeitar**.

Quando a mudança coloca clientes em uma sequência, o quadro **O que o cliente vai receber** mostra o texto de cada mensagem, a espera entre elas e o número por onde saem, com quantos clientes em cada um. Quando é a IA que escreve na hora, aparece a orientação que ela recebe. Se um modelo não puder sair pelo número, a tela diz que a sequência para ali. Em número oficial, a tela também avisa que texto que não é modelo aprovado só sai até 24 horas depois da última mensagem do cliente. Passado esse prazo, a mensagem não chega e a sequência pode parar ali.

Se a sequência ou um modelo mudar antes de o primeiro cliente entrar, a proposta é refeita para você ler de novo. Se mudar com o lote já em andamento, quem ainda não entrou fica de fora. Se um número mudar ou cair, só quem sairia por ele fica de fora. O cliente que passou a ser atendido por outro número também fica, sozinho. Quem ficou de fora precisa de uma proposta nova.

O texto do modelo é lido na hora do envio, que pode ser dias depois: se alguém editar o modelo depois da aprovação, sai o texto novo.

A proposta espera 72 horas. Depois disso, peça uma nova. Algumas mudanças só um administrador pode aprovar.

Antes de aprovar, a tela diz se dá para desfazer. Se der, o botão **Desfazer** aparece depois que a mudança entra. O que alguém mudou depois dela continua como está.

## Autorizar antes, com um limite

Normalmente a equipe prepara, e você aprova. Para ela aplicar sem perguntar a cada vez, são precisas duas permissões: a do trabalhador e a da tarefa.

### 1. No trabalhador, uma vez só

Em **Trabalhadores › Equipe**, toque em **Editar** no trabalhador que vai fazer a tarefa. Ele precisa ter a função **Operador**. Em **Até onde ele pode ir**, marque **Executa sozinho dentro da regra que você der** e toque em **Salvar trabalhador**. Os modelos prontos vêm sem essa permissão. Sozinha, ela não libera nada: sem uma regra na tarefa, ele continua só preparando.

### 2. Em cada tarefa

Em **Nova tarefa**, escolha **Executar dentro de uma regra** e defina:

- o que pode: **Criar tarefas para a equipe**, **Mover negócios de etapa** ou os dois;
- quantos negócios, no máximo;
- até que dia a regra vale;
- em qual funil, se for só em um.

Em **Quem faz**, escolha o trabalhador do passo 1. Se quem vai fazer não tiver a permissão, a tela avisa antes de você criar.

O que couber na regra entra sozinho, em geral um minuto depois de a equipe terminar. Vira proposta e espera a sua aprovação:

- o pedido que não couber inteiro na regra;
- a mudança de etapa que provoca outra coisa, como enviar mensagem, disparar uma automação ou criar uma cobrança;
- tudo o que for feito por um trabalhador sem a permissão do passo 1.

Tarefa criada e negócio movido por uma regra não têm o botão **Desfazer**. Comece com um número pequeno de negócios. Nenhuma mensagem é enviada a clientes por essa regra.

## Quando algo para

Comece por aqui, no terminal do servidor, na pasta do CRM:

```bash
bash hostgator-setup-kit/trabalhadores.sh situacao
```

| O que aparece | O que fazer |
|---|---|
| A conta venceu ou precisa ser conectada de novo | Rode `bash hostgator-setup-kit/trabalhadores.sh entrar claude` (ou `codex`) e escreva o código novo em **Conectar uma conta**. Enquanto isso, as rotinas que usam a conta não criam tarefas. Elas voltam sozinhas depois que você reconecta, no próximo horário marcado: o horário que passou nesse tempo não é recuperado. Para ler o período perdido, abra **Trabalhadores › Nova tarefa**, escolha **Escolher datas** em **Período** e **Completa** em **Leitura**. A rotina com leitura **Contínua** não precisa disso: a próxima retoma de onde parou, até 30 dias para trás |
| A conta chegou ao limite | Se a tarefa mostra até quando espera, não faça nada: ela continua sozinha, sem passar para a chave de API. Depois de três esperas seguidas, ela para. Se o programa não disser a hora (o Codex não diz) ou ela passar de 6 dias, a tarefa para na hora: toque em **Tentar de novo** quando o limite renovar. Para não esperar, passe o trabalhador para uma chave de API em **Trabalhadores › Equipe › Editar** |
| O programa está parado ou não abriu | Rode `bash hostgator-setup-kit/trabalhadores.sh ligar claude` (ou `codex`) |
| A tarefa diz que o limite do dia ou do mês foi atingido | Espere virar o dia ou o mês, ou aumente o limite |
| O CRM não está respondendo ao programa | Confira se o CRM abre no navegador e se **Trabalhadores de IA** está instalado, em **Modo administrador › Módulos**. Depois rode `bash hostgator-setup-kit/trabalhadores.sh ligar claude` (ou `codex`), que refaz a ligação entre os dois |
| A tarefa mostra **Esperando o teste terminar.** há mais de uma hora | O teste parou. O CRM o encerra em cerca de uma hora e a tarefa volta sozinha. Se nem isso acontecer, ela sai da espera em 24 horas; confira então se os trabalhadores continuam ligados na empresa |
| A tarefa não sai da fila e nada acima aparece | Confira se o programa ligado é o da sua chave: `ligar claude` para a Anthropic, `ligar codex` para a OpenAI |

### O código para o suporte

Quando uma tarefa falha por causa do programa, a tela dela diz a causa, o que fazer e um código para o suporte. Ele não traz nada da conversa nem da conta: pode ser copiado para quem ajuda você.

| Código | O que aconteceu | O que fazer |
|---|---|---|
| `programa_nao_abriu` | O servidor não conseguiu abrir o programa | Rode `bash hostgator-setup-kit/trabalhadores.sh ligar claude` (ou `codex`) |
| `faltou_memoria` | O programa foi fechado por falta de memória | Veja "Falta de memória", abaixo |
| `fechou_sozinho-N` | O programa fechou sem dizer por quê. `N` é o código de saída dele. Com 137, ele foi fechado à força, e pode ter sido a memória. Com 134, costuma ser o programa que esgotou o próprio limite de memória | Tente de novo. Se repetir, rode o `ligar` e mande o código ao suporte |
| `maximo_de_voltas` | O Claude Code chegou ao máximo de 200 passos numa tarefa | Peça uma tarefa menor |
| `recurso_bloqueado` | O programa tentou usar algo que não é liberado aqui, e foi parado | Tente de novo. Se repetir, mande o código ao suporte |
| `erro_declarado` | O programa avisou que teve um erro que o CRM não reconhece. Se vier um número, como em `erro_declarado-400`, é a última resposta ao pedido feito à IA, que pode ter vindo do fornecedor ou do próprio CRM | Tente de novo. Se repetir, mande o código ao suporte |
| `sem_entrega` | O programa terminou normalmente, mas não entregou nada | Tente de novo, com um pedido mais direto |
| `erro_do_programa` | Houve um erro e não deu para saber a causa | Tente de novo. Se repetir, atualize o CRM |

Nas outras falhas, como conta vencida ou limite atingido, a própria frase da tela diz como resolver, e não há código.

### Falta de memória

Cada programa usa até 2 GB enquanto trabalha. Se ele passar disso, ou se a memória do servidor acabar, quem é parado primeiro é o trabalhador, não o CRM. A tarefa diz que a memória não foi suficiente, com o código `faltou_memoria`. Peça uma tarefa menor. Se isso se repetir com tarefas pequenas, aumente a memória do servidor. Se faltar memória na hora de ligar, o comando avisa e não muda nada.

### Subir o CRM à mão

Quem roda `docker compose up -d` sem o kit precisa levar também o arquivo dos trabalhadores, senão eles perdem a ligação com o CRM sem aviso. O comando completo está em [Deploy em produção](deploy.md). Se já aconteceu, rode `bash hostgator-setup-kit/trabalhadores.sh ligar claude` (ou `codex`).

### Limitar o processador

Por padrão, não há limite. Para pôr um, escreva `TRABALHADORES_CPUS=1.5` no arquivo `.env` da pasta do CRM, com o número de processadores que cada contêiner deles pode usar, e rode o mesmo `ligar`.

### Atualização do CRM

A equipe para enquanto o CRM atualiza e volta sozinha no fim. Se não voltar, a atualização mostra o comando para ligar de novo.

## Desligar e apagar

| Para | Faça |
|---|---|
| Parar numa empresa | Em **Configurações › Configurar trabalhadores**, desligue **Usar trabalhadores nesta empresa**. O que está em andamento é interrompido, e o que já foi entregue fica guardado |
| Tirar a sua conta deste servidor | `bash hostgator-setup-kit/trabalhadores.sh sair claude` (ou `codex`) |
| Desligar no servidor | `bash hostgator-setup-kit/trabalhadores.sh desligar`. O login fica guardado |
| Desligar e apagar os logins | `bash hostgator-setup-kit/trabalhadores.sh desligar --esquecer-contas` |

Para a equipe parar de usar uma chave de API, toque em **Desconectar** ao lado dela, em **Configurações › Configurar trabalhadores**. Para apagar a chave do CRM, vá em **Agente de IA › Ver tudo em IA › Credenciais**. A chave que algum agente já usou não pode ser apagada, só trocada por outra em **Editar credencial**.

Tarefas e resultados são apagados depois de 365 dias. Para mudar o prazo, abra o arquivo `.env` da pasta do CRM, escreva o número de dias em `TRABALHADORES_RETENCAO_DIAS=365`, com mínimo de 90, e rode `bash hostgator-setup-kit/trabalhadores.sh ligar claude` (ou `codex`) para valer. Se a linha não existir, crie.

## Para quem integra outro sistema

Um token criado em **Configurações › API Tokens** com a permissão de Trabalhadores de IA (`trabalhadores:missoes`) e a de tratar o token como gerente abre três rotas:

| Rota | O que faz |
|---|---|
| `POST /api/v1/trabalhadores/tarefas` | Cria uma tarefa e devolve o `id` |
| `GET /api/v1/trabalhadores/tarefas/{id}` | Mostra a situação, as entregas e as propostas |
| `GET /api/v1/trabalhadores/tarefas/{id}/eventos?depois=0` | Mostra o andamento. Mande em `depois` o `ultimo_seq` da resposta anterior |

```bash
curl -X POST https://crm.exemplo.com.br/api/v1/trabalhadores/tarefas \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 7d0c1c1e-3b0f-4a52-9a55-0f2f6f1f4c11" \
  -d '{"titulo": "Dúvidas da semana", "pedido": "O que a IA não está sabendo responder?", "tipo": "investigar", "modo_de_leitura": "rapida"}'
```

Use um `Idempotency-Key` novo (um UUID) por tarefa: repetir o mesmo devolve a primeira resposta, sem criar outra. O token vale enquanto quem o criou for gerente ou administrador da empresa. Aprovar, aplicar, autorizar limite e conectar conta são só de pessoas, na tela.

## Para quem desenvolve: a demonstração

`pnpm demo:trabalhadores` deixa de pé duas empresas inventadas: uma vazia e uma loja em que um em cada três clientes fica sem resposta. Ele liga o módulo, mostra como entrar e o que experimentar, inclusive um trabalhador que já pode aplicar sozinho dentro de uma regra, e fica aberto fazendo o trabalho por um roteiro, sem chamar IA nenhuma. Só roda com Supabase e CRM nesta máquina e num banco sem outra empresa. Repetir não duplica: ele reabre as mesmas empresas com senhas novas. `pnpm demo:trabalhadores --apagar` remove só as duas empresas e as pessoas delas; o módulo continua instalado. Com o Supabase local no ar e o `supabase/baseline.sql` aplicado:

```bash
pnpm e2e:env && pnpm e2e:build
set -a; . ./.env.e2e; set +a
pnpm exec next start --port 3001   # deixe aberto
```

Em outro terminal, na mesma pasta:

```bash
set -a; . ./.env.e2e; set +a
pnpm demo:trabalhadores
```

O desenho das peças está no [mapa do módulo](../architecture/trabalhadores.architecture.json). Para melhorar o próprio sistema com ajuda de IA, veja o [Contribuidor](contribuidor.md).
