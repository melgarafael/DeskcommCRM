# Canal de recados: arquitetura visual

Status: desenho final, implementado; o canal saiu dormente na versão 1.173.0 e passou a aparecer na versão que trouxe as chaves do mantenedor. O que a implementação fez diferente está no fim da seção 13. Onde, quando e com que forma os recados aparecem, e como se desligam.

- **Forma:** `prototipo.html`, nesta pasta, é a referência de posição, tamanho, hierarquia e comportamento. Abra no navegador; a barra escura tracejada do topo troca cenário, tema e tamanho de tela e **não** faz parte do desenho.
- **Texto e regra:** se o protótipo e este documento divergirem numa frase ou numa regra, **vale este documento**.
- **Bastidor:** o que o servidor faz (busca, assinatura, chaves, onde guarda) está em `arquitetura-tecnica.md`, nesta pasta. Aqui só entra o que a pessoa vê.

Convenção: **visto** (`caminho:linha`) marca afirmação sobre o produto atual que veio de leitura do código, na revisão `b58a6b80e5` da `main` (21/12/2026). O que foi medido no protótipo está escrito como medido. O que não foi conferido está na seção 13.

Vocabulário da tela: o canal se chama **Recados**. O tipo `aviso` do contrato aparece como **"Sobre o sistema"** e o tipo `oportunidade` como **"Oportunidades"**. O controle se chama **chave**. "Quem administra" é o administrador da instalação com acesso completo, fora de sessão de suporte.

---

## 1. A direção em 3 frases

1. **O recado aparece no topo, numa área comum a todas as telas: uma faixa de largura inteira, acima do menu e do cabeçalho, uma vez por recado.** Ela empurra a tela para baixo e nunca cobre nada. Depois que a faixa sai, o recado vive numa gaveta, e a porta permanente é um ícone no cabeçalho, ao lado do sino.
2. **Só a faixa aparece sozinha; todo o resto espera o clique, e conteúdo comercial nunca veste a roupa de alerta.** O recado é lido numa gaveta lateral que só abre por clique, e o vídeo espera o clique. Oportunidade usa tom neutro, traz "conteúdo comercial" escrito na própria faixa, marca o ícone com ponto vazado e não tem botão primário. Cor de erro e botão primário são só do aviso de segurança.
3. **Desligar tem o mesmo peso que ver, e a tela diz exatamente o que continua acontecendo.** Duas chaves, um botão "Desligar tudo", nenhuma pergunta de confirmação, e frases que mudam conforme o estado ("A busca continua: o arquivo é um só, e este sistema mostra dele apenas os avisos sobre o sistema.").

---

## 2. Mapa de superfícies

| # | Superfície | Posição exata | Forma | Quando aparece | Como some |
|---|---|---|---|---|---|
| 1 | **Faixa de recado** | Pilha de faixas do topo, **acima do menu lateral e do cabeçalho**, largura inteira, em todas as telas, no computador e no celular. Empurra a tela para baixo | Uma linha de 47 px no computador (a de estreia tem 57): ícone, texto, botão de contorno, X. Um conteúdo por vez: segurança, estreia, aviso ou oportunidade (seção 4.5) | Quando há algo novo para dizer: a estreia, uma vez por instalação; cada recado, uma vez | "Ver", X, o recado ser visto na gaveta, ou 24 horas depois de aparecer. A de segurança só sai de vez quando o aviso é aberto |
| 2 | **Ícone de recados** (a porta permanente) | Cabeçalho, grupo da direita, **logo depois do sino**, em todas as telas | Botão de ícone (nota), 36 × 36 px; 44 × 44 abaixo de 1024 px. Ponto de 8 px no canto do ícone quando há recado não lido. Sem número | Sempre que o canal está ligado | Some por inteiro com os dois tipos desligados ou travados no servidor. O ponto some quando a gaveta é aberta |
| 3 | **Gaveta de recados** | Lateral direita, altura toda. 448 px no computador, largura toda no celular | Gaveta com três vistas: lista, recado, apresentação | Só por clique (ícone do cabeçalho, botão da faixa, botão "Abrir recados") | X, Esc, clique fora |
| 4 | **Configurações › Recados** | Página própria, `/app/settings/recados` | Dois cartões: "O que este sistema recebe" (chaves) e "Como funciona" (fatos) | Sempre, inclusive com tudo desligado ou travado no servidor | Não some: é por ela que se religa |
| 5 | Cartão "Recados" no hub de Configurações | Seção "Sua conta", depois de "Instalar o aplicativo" | Cartão padrão do hub com **selo de estado** ao lado do título: Ligado · Só avisos · Só oportunidades · Desligado · Desligado no servidor | Sempre | Não some |
| 6 | Nota de versão | Tela "Atualização do sistema", README e a linha informativa do instalador | Texto: o parágrafo "O que sai do seu servidor" da seção 8 | Na versão que traz o canal | — |

**Para quem:** as superfícies 1 a 5 existem só para quem administra, e só em instalação com a marca do produto. Para quem atende e para instalação com marca própria, nenhuma delas é desenhada (seção 7).

**A linha da versão, no rodapé do menu, não muda:** continua sendo só da versão e do aviso de versão nova — **visto** (`components/shell/VersionFooter.tsx:36`, `:58-70`).

Fatos do produto que sustentam essas posições:

- As faixas do topo moram num contêiner único, que as empilha, fica preso ao topo e publica a própria altura numa variável — **visto** (`components/shell/FaixasDeCima.tsx:6`, `:39`, `:48`). O cabeçalho e o menu lateral descontam essa altura — **visto** (`components/shell/TopBar.tsx:13`, `components/shell/Sidebar.tsx:743`). É isso que faz a faixa **empurrar** em vez de cobrir, e é por isso que ela é comum a todas as telas: está acima da casca inteira, não dentro de uma tela.
- Hoje a pilha tem seis faixas possíveis, nesta ordem: sessão de suporte, conexão caída, saldo da IA, atualização agendada, cobrança e versão nova carregada, que é "sempre a última" — **visto** (`app/app/layout.tsx:476-484`).
- O grupo da direita do cabeçalho tem, nesta ordem: painel do módulo, sino, aviso de proposta e o menu do usuário (idioma, tema, avatar) — **visto** (`components/shell/TopBar.tsx:34-38`, `components/shell/UserMenu.tsx:40-57`). Os botões de ícone têm 44 px abaixo de 1024 px e 36 px acima — **visto** (`components/ui/button.tsx:85`, `components/shell/AlertsBell.tsx:58`).
- O sino é a "Central de avisos" dos agentes e leva a uma tela própria — **visto** (`components/shell/AlertsBell.tsx:14`). Recado não entra nele: ganha um ícone separado, ao lado.

### Como a faixa de recado convive com as outras faixas do produto

1. **Um lugar só na pilha:** depois da faixa de cobrança e antes da de versão nova carregada, que continua sendo a última.
2. **Uma faixa de recado por vez**, nunca duas: segurança, depois estreia, depois aviso, depois oportunidade. Havendo mais de um recado comum para anunciar, a faixa diz quantos são e "Ver" abre a lista.
3. **Faixa de aviso e de oportunidade não empilha.** Elas só são desenhadas quando nenhuma outra faixa do produto está na tela. Enquanto esperam, não contam como exibidas: o "uma vez" de cada recado começa quando a faixa é desenhada de verdade.
4. **A faixa de segurança e a de estreia empilham**, abaixo das faixas de operação. São as únicas de recado que podem se somar a um topo já ocupado. A de estreia empilha porque é a porta do canal inteiro, inclusive dos avisos de segurança: as faixas de conexão caída e de cobrança urgente não têm como ser fechadas, e uma instalação com um canal caído nunca veria a estreia, nunca começaria as 24 horas e nunca buscaria nada. Ela aparece uma vez por instalação e sai em 24 horas, então o custo de empilhar é pequeno.
5. **Enquanto houver aviso de segurança não aberto, nenhuma faixa de recado comum aparece**, nem depois de a de segurança ser fechada no X.

O limite que resulta: o canal acrescenta **no máximo uma** faixa à pilha, e só a de segurança pode fazer isso com outra faixa já na tela. O protótipo não desenha as outras faixas do produto; as regras 3 e 4 são especificação, sem desenho.

### O ícone no celular: de onde sai a largura

O cabeçalho do celular não tem sobra. O produto mediu: em 320 px os quatro controles da direita somam 200 px e a busca fica sem coluna; por isso o botão de tema sai do topo abaixo de 360 px, e em 360 px "a conta fecha" com os quatro — **visto** (`components/shell/UserMenu.tsx:42-57`, `components/shell/TopBar.tsx:20-27`). Um quinto controle custa 44 px + 8 px de vão, exatamente o que o tema custa.

- **De 360 a 411 px, o ícone de recados ocupa o lugar do botão de tema**, só para quem vê recados. A conta fica igual à que o produto já aceita em 360 px. O tema continua seguindo a preferência do aparelho e pode ser trocado em Configurações › Aparência — **visto** (`app/app/settings/aparencia/_galeria.tsx:116`, `:237`). Recomendação: na mesma mudança, o tema ganha um item no menu do avatar nessas larguras, para que nenhum controle se perca por causa dos recados.
- **De 412 px para cima cabem os cinco.**
- **Abaixo de 360 px não há ícone:** o tema já saiu e não sobra o que tirar (o idioma fica, pela regra do produto). Ali a porta é o cartão "Recados" em Configurações; as faixas aparecem normalmente.
- Quem atende não vê recados, e para essa pessoa o cabeçalho não muda em largura nenhuma.

O corte de 412 px vem da conta acima, feita sobre a medida que o produto registrou, e foi reproduzido na réplica do protótipo (seção 13). **Precisa ser medido no cabeçalho real** antes de ser fixado. O teste que vigia o cabeçalho do celular afirma hoje que o tema só sai abaixo de 360 px — **visto** (`components/shell/TopBar.celular.test.tsx:124-133`): ele muda junto, de propósito.

---

## 3. A estreia, passo a passo

**Decisão:** a estreia é uma faixa no topo, igual em todas as telas e no celular, que aparece uma vez. Ela diz três fatos e oferece dois botões de mesmo peso. **Nada é buscado antes de a pessoa pedir para ver, ou de passarem 24 horas da faixa sem que ninguém desligue.** A faixa já diz que um dos dois tipos é comercial e que nada é buscado até amanhã. O convite comercial em si não aparece em lugar nenhum antes da primeira busca, e nunca aparece para quem desligou Oportunidades.

O vídeo traz o rosto e a voz de quem fundou o projeto explicando o canal, e o primeiro recado é um convite. O que o desenho garante é quem dá o primeiro passo: o vídeo espera o clique, e a busca espera o pedido ou o dia seguinte.

**A regra de início** (o que o servidor grava está em `arquitetura-tecnica.md`, seção C5):

1. Quando a faixa de estreia é desenhada, em qualquer aparelho, ou a apresentação é aberta, o servidor grava uma vez a hora do aviso.
2. A busca só é permitida se **(a)** quem administra pediu para ver — botão **"Ver os recados"**, na apresentação ou na lista vazia, ou ligar uma chave em Configurações › Recados — ou **(b)** passaram 24 horas do aviso e ninguém desligou.
3. **Não liberam a busca:** "Ver como funciona", o X da faixa, navegar pelo sistema, abrir Configurações.

| Passo | O que acontece | O que a pessoa vê |
|---|---|---|
| 0 | Antes de atualizar | A nota da versão conta que o canal chegou, o que ele baixa, o que o GitHub vê e onde desliga. A tela de atualização já mostra o changelog — **visto** (`app/app/settings/atualizacao/_components/UpdatePanel.tsx:9`, `:857`). O README ganha o mesmo parágrafo |
| 1 | Primeiro acesso de quem administra, depois de atualizar. O servidor grava a hora do aviso. **Nenhum pedido saiu do servidor** | A tela de trabalho abre normal, 57 px mais baixa: no topo, a faixa de estreia. No cabeçalho, o ícone de recados, sem ponto. Nenhum recado, nenhum número |
| 2a | Clica em "Ver como funciona", na miniatura do vídeo ou no ícone do cabeçalho | A gaveta abre na vista **Apresentação**: capa do vídeo, as quatro verdades em texto e, no fim, o cartão **"Nada foi buscado ainda."** com dois botões de mesmo peso: **"Ver os recados"** e "Escolher o que receber". A faixa sai. **A busca continua sem acontecer** |
| 2a′ | Em 2a, clica em **"Ver os recados"** | É o pedido para ver: o sistema busca agora e a gaveta vai para a lista, com o que chegou. Com Oportunidades ligado, o primeiro recado é o convite. O que a pessoa viu na lista não ganha faixa depois |
| 2a″ | Em 2a, fecha a gaveta sem pedir | O ícone fica sem ponto. Reaberta, a gaveta mostra a lista vazia de estreia: "Nada foi buscado ainda." / "Seu sistema só começa a buscar recados amanhã, ou antes, se você pedir para ver." + o mesmo botão "Ver os recados" |
| 2b | Clica em "Desligar" | Os dois tipos são desligados **na hora** e a pessoa **continua na tela em que estava**. A própria faixa vira a confirmação, em tom neutro: "**Recados desligados.** Seu sistema não chegou a buscar nada. Isso inclui os avisos de falha de segurança.", com dois botões de mesmo peso: **"Manter só os avisos sobre o sistema"** e **"Desfazer"**. O ícone sai do cabeçalho |
| 2b′ | Em 2b, clica em "Manter só os avisos sobre o sistema" | Liga "Sobre o sistema" e mantém Oportunidades desligado. A faixa diz o que ficou ligado ("A partir de amanhã você recebe correções, falhas de segurança e versões novas. Oportunidades ficam desligadas. Para mudar: Configurações › Recados.") e fica só com o X. O ícone volta ao cabeçalho. **Esse clique não adianta a busca**: ela começa pela regra das 24 horas |
| 2b″ | Em 2b, clica em "Desfazer" | Volta tudo a ligado e a faixa volta ao texto da estreia |
| 2c | Clica no X | A faixa sai para sempre. O X só fecha: o ícone continua no cabeçalho, sem ponto, e nada é buscado |
| 2d | Passam 24 horas do aviso e ninguém desligou | A faixa de estreia sai, se ainda estava lá. No próximo acesso o sistema busca pela primeira vez; o que chegou ganha a sua faixa, uma vez, e o ícone marca o que não foi lido |
| 3 | Clica na capa do vídeo, dentro da apresentação | Abre o YouTube **em outra aba**. A capa traz "Abre no YouTube" escrito dentro do quadro e a legenda repete |

Regras da estreia:

- **A apresentação vem dentro do produto**, não do arquivo de recados: funciona sem rede, é traduzível e é o que permite não buscar nada antes dela.
- **A faixa de estreia não volta.** Fechada, respondida ou vencida pelas 24 horas, acabou.
- **A faixa diz três fatos e nada mais:** quem deixa recados e de que tipos (um deles comercial), que nada é buscado até amanhã, e que a pessoa escolhe. A frase de privacidade fica na apresentação, onde há espaço para dizer também o que o GitHub vê.
- **Os dois botões têm o mesmo desenho:** contorno, mesma altura, lado a lado. "Desligar" não é mais apagado que "Ver como funciona", e nenhum dos dois é botão primário.
- **A confirmação do "Desligar" depende de já ter havido busca nesta instalação.** Nunca buscou: "Seu sistema não chegou a buscar nada." Já buscou: "Seu sistema não busca mais nada." Na estreia vale sempre a primeira. As duas terminam com "Isso inclui os avisos de falha de segurança."
- **O texto é a fonte da verdade; o vídeo é opcional.** Quem não clica no vídeo lê as mesmas verdades logo abaixo da capa.
- **O foco não escolhe por ninguém.** A faixa não toma o foco ao aparecer. Quando ela troca de texto, o foco vai para o começo do texto (sem contorno), nunca para um dos dois botões.
- **No celular a estreia é a mesma faixa**, quebrando em linhas: o texto em quatro linhas, os dois botões abaixo, o X no canto. Mede 157 px de altura numa tela de 390 px, com todos os alvos em 44 px. Não leva a miniatura do vídeo.
- **Se houver outra faixa do produto na tela** (conexão caída, cobrança, versão nova carregada), a de estreia **empilha** abaixo dela, como a de segurança (seção 2), em vez de esperar o topo livre. A hora do aviso só é gravada quando ela é desenhada de verdade.
- **Instalação nova:** mesma estreia, depois do onboarding. O instalador ganha uma linha informativa sobre o canal.
- **O que o protótipo simplifica:** a busca é instantânea, e as 24 horas são um botão da barra do protótipo ("Simular 24 horas depois"), fora do produto. No produto, entre o pedido e a chegada do primeiro recado há o tempo da busca.

### O vídeo: capa local, clique consciente

- A capa da apresentação é um **arquivo do próprio produto** (um quadro do vídeo, servido pela instalação). Nada vem de terceiro até o clique. A política de segurança em observação já só aceita imagem da própria origem — **visto** (`next.config.ts:30`, `:33`).
- O clique abre `youtube.com` em outra aba (`target="_blank" rel="noopener noreferrer"`). Não há player nem `iframe`.
- **Recado vindo do arquivo não tem vídeo.** A capa existe em dois lugares só: na apresentação e, em miniatura, na faixa de estreia do computador. A miniatura abre a apresentação, não o YouTube.
- O vídeo é publicado sem link de patrocinador na descrição: ele explica o canal e não faz o convite.

### Roteiro do vídeo de estreia (227 palavras, cerca de 86 s)

> Oi. Eu sou [NOME DO FUNDADOR], da equipe que mantém este sistema. Você está vendo este vídeo porque clicou nele. Nada aqui abre sozinho.
>
> A partir desta versão, o sistema tem um canal de recados. São dois tipos. O primeiro são avisos sobre o sistema: correção importante, falha de segurança, versão nova. Um dos dois tipos é comercial: oportunidades de parceiros. Se você deixar ligado, é lá que elas aparecem.
>
> Isto não é uma invasão. Ninguém entra no seu servidor. É o seu sistema que baixa um arquivo de recados, no máximo a cada seis horas e só quando você abre o sistema. E ele só começa a buscar no dia seguinte, ou antes, se você pedir. Por este canal, nenhuma conversa, cliente ou cadastro seu é enviado.
>
> O arquivo fica no GitHub. Para baixar, o seu sistema se conecta lá, e o GitHub vê o endereço do seu servidor e a hora do pedido. A nossa equipe não recebe nem isso.
>
> Só quem administra o sistema vê os recados. Quem atende não vê.
>
> E se não quiser, desligue. Em Configurações, Recados, são duas chaves, uma para cada tipo. Desligou as duas, o seu sistema para de buscar o arquivo, e os avisos de falha de segurança também param de chegar. Desligou só as oportunidades, ele continua buscando e mostra só os avisos sobre o sistema.

Para quem for gravar, o que não pode mudar e por quê:

| Frase | Por que está no roteiro |
|---|---|
| "Você está vendo este vídeo porque clicou nele. Nada aqui abre sozinho." | O vídeo não abre sozinho. A frase vira prova da promessa |
| "Um dos dois tipos é comercial: oportunidades de parceiros." | A estreia declara o conteúdo comercial em vez de escondê-lo |
| "E ele só começa a buscar no dia seguinte, ou antes, se você pedir." | É a regra de início, dita em voz alta |
| "Por este canal, nenhuma conversa, cliente ou cadastro seu é enviado." | "Por este canal" limita a promessa ao que este canal faz. Não troque por "nenhum dado seu sai" |
| "o GitHub vê o endereço do seu servidor e a hora do pedido. A nossa equipe não recebe nem isso." | Dizer o que **dá** para ver é o que torna o resto crível |
| "Desligou as duas, o seu sistema para de buscar o arquivo, e os avisos de falha de segurança também param de chegar." | Nada é apagado do servidor: o que para é a busca. E o custo de desligar tudo é dito em voz alta |
| (ausente de propósito) o convite ao programa de criadores | O vídeo explica o canal. O convite é um recado, que só aparece depois da primeira busca e com Oportunidades ligado |

A interface chama o vídeo de "1 min" em dois lugares (etiqueta da capa e nome acessível da capa). Se a gravação passar de 75 s, as duas frases mudam junto.

---

## 4. Anatomia de cada tipo de recado

Todos usam os tokens de `app/globals.css` e as peças de `components/ui`. Nenhuma cor, raio ou sombra nova.

### 4.1 Na lista (cartão)

```
┌──────────────────────────────────────────────┐  Card: raio 12, borda 1px --color-border,
│ [selo]  18 dez                        [Novo] │  fundo --color-surface, sombra xs, padding 16
│                                              │  selo: Badge 22px · data: 12/16 muted
│ Título em uma ou duas linhas                 │  título: 14/20, 700, margem-topo 10
│ Resumo em até duas linhas, cor apagada.      │  resumo: 13/18, --color-text-muted, corta em 3 linhas
└──────────────────────────────────────────────┘  espaço entre cartões: 12
```

| Tipo | Selo (Badge) | Ícone 12 px | Borda / fundo do cartão | Ordem |
|---|---|---|---|---|
| Aviso normal | `info`: "Sistema" (`--color-info-bg` / `--color-info-fg`) | `Info` | Padrão | Por data |
| **Aviso crítico** | `error`: "Segurança" (`--color-error-bg` / `--color-error-fg`) | Escudo com alerta | Borda 1 px `--color-error`, fundo `--color-error-bg` sobre a superfície | **Sempre primeiro**, fixo |
| Oportunidade | `neutral`: "Oportunidade" (`--color-surface-elevated`, borda, `--color-text-muted`) | `Megaphone` | Padrão | Por data, depois dos críticos |

Três coisas separam o crítico da oportunidade sem depender de cor: **o nome do selo**, **o ícone** e **a posição** (o crítico é o único fixo no topo da lista, e a faixa dele passa na frente de qualquer outra). A borda de 1 px respeita a regra do sistema de desenho que proíbe borda de 4 px ou mais.

### 4.2 Aberto (dentro da gaveta)

```
‹ Recados                                   voltar: 13px muted, alvo 44px no celular
[selo]  18 dez
Título do recado                            20/28, 700; recebe foco por script SEM contorno
┌ só no crítico ────────────────────────┐   caixa: borda --color-error, fundo --color-error-bg,
│ ⛨ Aviso de segurança. Ele só leva a…   │   raio 8, padding 12, 13/18
└────────────────────────────────────────┘
Corpo em parágrafos.                        14/22, espaço 12 entre parágrafos, sem HTML
[ Rótulo da ação  ↗ ]                       Button; legenda 12/16: "Abre <domínio> em outra aba."
──────────────────────────────────────────  borda-topo, margem 24
Fica nesta lista até <data>.                13/18 muted (sempre: todo recado tem validade)
Este recado é uma oportunidade: conteúdo comercial de parceiro.
[ Não receber mais oportunidades ]          desliga na hora, aqui mesmo
Dispensar tira este recado da lista. […]    [ Dispensar ]
```

- **Botão da ação:** `outline` em aviso normal e em oportunidade. `primary` **só** no aviso crítico. É a única aparição do botão primário no canal inteiro.
- **Destino sempre escrito antes do clique**, e sempre de uma lista fechada no código: aviso só leva a tela interna ou a página do repositório oficial; **crítico só a tela interna**; oportunidade só a endereço da lista. "Abre `<domínio>` em outra aba." / "Abre Configurações › Atualização do sistema, aqui mesmo."
- **A caixa do crítico só afirma o que o leitor garante** e orienta: desconfiar de qualquer recado que peça senha ou mande colar um comando. O caminho de correção é sempre a tela de Atualização.
- **Bloco de desligar em todo recado.** Em aviso normal e em oportunidade, os botões têm o mesmo estilo e tamanho do botão da ação. **No aviso crítico eles viram links de texto**: ali a ação do aviso é a única coisa com peso de botão.
- **"Não receber mais oportunidades":** um clique desliga Oportunidades de verdade. O bloco é trocado, no mesmo lugar, por um cartão: "**Oportunidades desligadas.** Nenhuma oportunidade aparece mais. Este recado sai da lista quando você fechar." + o que continua ligado + botão **"Desfazer"**. O recado continua na tela até a pessoa sair dele; a rolagem não se move (o cartão é trazido para a área visível se estiver fora dela) e o foco vai para o cartão.

### 4.3 Capa de vídeo (só na apresentação)

| Parte | Medida | Token |
|---|---|---|
| Quadro | 16:9, largura toda, raio 12, borda 1 px | `--radius-lg`, `--color-border` |
| Botão de tocar | Círculo de 56 px no centro, ícone `Play` 22 px preenchido | `--color-accent` / `--color-accent-fg` |
| "Abre no YouTube" | Etiqueta dentro do quadro, 36 px abaixo do centro, 12/16, 700, fundo escuro translúcido, ícone `ArrowSquareOut` 12 px | — |
| Título | Canto inferior esquerdo, 14/20, 700 | — |
| Duração | Canto inferior direito, 11/16 mono, fundo escuro translúcido | IBM Plex Mono |
| Legenda | Abaixo, 12/16 muted, com `ArrowSquareOut` 14 px | — |

O quadro inteiro é um `<button>` com nome acessível "Assistir no YouTube, em outra aba. Cerca de 1 minuto." A **miniatura da faixa de estreia** (53 × 30 px, só no computador) repete o botão "Ver como funciona" que fica ao lado dela: abre a apresentação, não o YouTube. Tem a altura dos botões da faixa, então não acrescenta altura. Fica fora da ordem do Tab e do leitor de tela, porque o botão ao lado já faz o mesmo.

### 4.4 O ícone do cabeçalho

Botão de ícone com o desenho do sino ao lado: mesma caixa, mesma cor apagada, mesmo realce ao passar o ponteiro. O ícone é a nota (`Note`), o mesmo do título da gaveta, do cartão em Configurações e da faixa de estreia: a pessoa aprende um ícone só.

| Estado | Ponto | Nome acessível |
|---|---|---|
| Nada não lido (inclui a estreia, antes da primeira busca) | Nenhum | "Recados da equipe que mantém este sistema" |
| Aviso sobre o sistema não lido | **Cheio**, 8 px, `--color-accent` | "1 recado novo. Abrir recados." / "{n} recados novos. Abrir recados." |
| Só oportunidade não lida | **Vazado** (anel de 2 px `--color-accent`) | Idem |
| Aviso crítico não aberto | Cheio, `--color-error` | "Aviso de segurança. Abrir recados." |
| Arquivo recusado, até a gaveta ser aberta | Cheio, `--color-error` | "Um arquivo de recados foi recusado. Abrir recados." |
| Falha de rede, "atualize para receber", sem confirmação há 3 dias | Nenhum | O mesmo de "nada não lido" |

- **O ponto não se mexe**, em estado nenhum. Quem chama a atenção é a faixa, uma vez; o ponto só registra que ainda há algo não lido.
- **Sem número.** Número em bolinha é a linguagem do sino ("alguém precisa de você") — **visto** (`components/shell/AlertsBell.tsx:63`).
- O clique abre a gaveta: na apresentação, enquanto ela não foi vista; na lista, depois.
- Dica ao passar o ponteiro: "Recados da equipe que mantém este sistema. Quem atende não vê."

Medidas (tiradas do protótipo): botão de 36 × 36 px no computador e 44 × 44 abaixo de 1024 px; ícone de 18 px; ponto de 8 × 8 px, a 6 px do topo e da direita do botão (10 px no botão de 44), com um anel de 2 px na cor do fundo para não colar no traço do ícone. A largura no celular está na seção 2.

### 4.5 As faixas de recado

Todas têm o esqueleto das faixas que o produto já usa: `border-b px-4 py-2 text-sm`, ícone à esquerda, texto, botão de contorno na cor do texto, X à direita — **visto** (`components/app/FaixaDeVersaoNova.tsx:92`, `components/app/SaldoDaIaBanner.tsx:45`). O que muda de uma para outra é o tom, o ícone e o rótulo que abre o texto.

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ ⓘ  Rótulo em negrito. Título do recado em texto normal.           [ Ver ]  ✕ │  47 px
└──────────────────────────────────────────────────────────────────────────────┘
   ícone 18 · texto 14/20 · botão: borda 1px na cor do texto, raio 8, padding 4×12 · X 16 px, alvo 24
```

| Faixa | Fundo / borda de baixo | Abre com | Texto | Ações |
|---|---|---|---|---|
| **Segurança** | `--color-error-bg` / `--color-error` | Escudo com alerta, na cor de erro | "**Aviso de segurança.** {título do recado}" | "Ver o aviso" · X "Fechar aviso" |
| **Estreia** | `--color-accent-soft` / `--color-accent` | Ícone de nota, na cor de destaque | "**Novo nesta versão: recados.**" + os três fatos | miniatura do vídeo · "Ver como funciona" · "Desligar" · X "Fechar" |
| **Aviso** | `--color-info-bg` / `--color-info` | Ícone `Info`, na cor de informação | "**Aviso sobre o sistema.** {título do recado}" | "Ver" · X "Fechar" |
| **Oportunidade** | `--color-surface-elevated` / `--color-border-strong` (**neutro**) | Selo "Oportunidade", com megafone | "Conteúdo comercial de parceiro." em cor apagada + {título do recado} | "Ver" · X "Fechar" |
| Confirmação da estreia | Neutro, igual ao da oportunidade | Ícone `Check` | "**Recados desligados.** …" ou "**Avisos sobre o sistema ligados.** …" | os dois botões da confirmação · X "Fechar" |
| Mais de um recado comum | O tom do tipo mais alto presente | Ícone `Info`, ou o selo "Oportunidades" | "**2 recados novos:** 1 sobre o sistema e 1 oportunidade comercial." · "**{n} avisos novos sobre o sistema.**" · "**{n} oportunidades novas.** Conteúdo comercial de parceiros." | "Ver" (abre a lista) · X "Fechar" |

Regras:

- **Quatro tons, quatro significados.** Erro é segurança; destaque é novidade do próprio produto; informação é aviso sobre o sistema; neutro é conteúdo comercial e confirmação. A faixa de oportunidade é de propósito a mais apagada das quatro: ela é vista pelo que diz, não pela cor.
- **O rótulo comercial está na faixa**, antes do título, e não depende de cor: "Oportunidade" no selo e "Conteúdo comercial de parceiro." em seguida.
- **Nenhuma faixa de recado tem botão primário.** O botão primário do canal continua sendo só a ação do aviso crítico, dentro da gaveta.
- **O X usa a cor do texto, com opacidade inteira.** A cor do tom fica no ícone e na borda.
- **"Ver"** abre a gaveta naquele recado; com mais de um, abre a lista. A faixa sai no mesmo clique.
- **O X tira a faixa, não o recado:** ele continua não lido na gaveta e o ponto continua no ícone. O fechamento é gravado no servidor: a faixa daquele recado não volta em outra tela, outra sessão ou outro aparelho.
- **A de segurança é a exceção:** o X fecha só naquela sessão, que é o comportamento da peça de faixa do produto — **visto** (`components/ui/AvisoFechavel.tsx:12`, `:70`) — e ela volta na sessão seguinte enquanto o aviso não for aberto.
- **Faixa comum que ninguém tocou sai sozinha 24 horas depois de aparecer.** O recado continua na gaveta.
- **Oportunidade ganha faixa no máximo 1 vez a cada 7 dias.** A segunda da semana entra na lista só com o ponto vazado no ícone. Se ela continuar não lida quando os 7 dias passarem, ganha a faixa então, ainda dentro do limite de uma por semana.
- As cores das faixas de recado vêm dos tokens semânticos. As faixas de operação do produto usam cores mais saturadas, fora dos tokens — **visto** (`components/app/ConexaoCaidaBanner.tsx:64`, `components/app/ImpersonateBanner.tsx:76`). A diferença ajuda: "algo parou" continua mais forte que "há um recado".

Alturas medidas no protótipo (largura de 1440 px no computador, 390 px no celular):

| Faixa | Computador | Celular | Observação |
|---|---|---|---|
| Estreia | **57 px** | **157 px** | Computador: texto em duas linhas, miniatura de 53 × 30, botões de 30 px. Celular: texto em quatro linhas, botões abaixo |
| Estreia, depois de "Desligar" | 47 px | 137 px | "Manter só os avisos sobre o sistema" e "Desfazer" cabem lado a lado nos dois tamanhos |
| Estreia, depois de "Manter só os avisos sobre o sistema" | 41 px | 105 px | Só texto e X |
| Aviso | **47 px** | 77 px | No celular o título do exemplo quebra em três linhas |
| Oportunidade | 47 px | 103 px | No celular, selo + rótulo comercial + título em quatro linhas |
| Segurança | 47 px | 77 px | |
| Dois recados novos | 47 px | 61 px | |

Em todas as medições a casca começa exatamente onde a faixa termina: ela empurra, não cobre.

### 4.6 Os estados da busca que não são "deu certo"

Todos moram **dentro** da gaveta e na linha "Última busca" de Configurações. Nenhum ganha faixa no topo.

Três ficam num bloco no topo da lista, com o que já tinha chegado abaixo:

| Estado | Quando | Forma do bloco | Texto | Ícone do cabeçalho |
|---|---|---|---|---|
| Falha na busca | Rede | Borda e fundo de aviso (`--color-warning-*`), ícone `Info` | "A última busca falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema. O que está abaixo veio da última busca que deu certo." | Sem mudança |
| **Arquivo recusado** (segurança) | O arquivo não pôde ser confirmado | Borda `--color-error`, fundo `--color-error-bg`, ícone de escudo | "**Um arquivo de recados foi recusado porque não pôde ser confirmado.** Nada dele foi mostrado. O que está abaixo veio da última busca confirmada. Você não precisa fazer nada." | Ponto de erro parado, até abrir a gaveta |
| **Atualize para voltar a receber** (neutro) | Esta versão não consegue ler o arquivo mais novo | Borda `--color-border-strong`, fundo de superfície, ícone `Info`, botão de contorno "Abrir a atualização" | "**Atualize o sistema para voltar a receber recados.** Esta versão não consegue ler o arquivo mais novo. O que está abaixo veio da última busca que deu certo." | Sem mudança |

Dois **substituem** a lista, porque não há nada para mostrar abaixo:

| Estado | Quando | Forma | Texto | Ícone do cabeçalho |
|---|---|---|---|---|
| **Antes da primeira busca** | Estreia, sem pedido para ver e com menos de 24 horas do aviso | Estado vazio centralizado: ícone de nota, duas linhas, botão de contorno | "Nada foi buscado ainda." / "Seu sistema só começa a buscar recados amanhã, ou antes, se você pedir para ver." · botão "Ver os recados" | Sem ponto |
| **Sem confirmação há 3 dias** | 72 horas sem uma busca que deu certo | Bloco de aviso (`--color-warning-*`, ícone `Info`), sozinho na lista | "**Não foi possível confirmar os recados nos últimos 3 dias.** Nada é mostrado até a próxima busca dar certo." | Sem ponto |

"Sem confirmação há 3 dias" é diferente de "Nenhum recado por enquanto." (buscou e não havia nada) e de "arquivo recusado" (segurança). Limite aceito: quem bloquear a rede do servidor por 72 horas tira também um aviso crítico da tela.

---

## 5. O controle de desligar

**Decisão:** página própria em **Configurações › Recados**, com cartão na seção "Sua conta" do hub, vizinha de "Notificações" e "Segurança" — **visto** (`lib/navigation/catalogo.ts:1234-1259`). Só quem administra vê o cartão e a página.

Por que "Recados" e não "Avisos": o produto já tem "Central de avisos" no sino — **visto** (`components/shell/AlertsBell.tsx:14`) — e um módulo de avisos da empresa para a equipe. Um terceiro "avisos" confundiria. Pelo mesmo motivo o tipo `aviso` aparece na tela como "Sobre o sistema".

### A página

```
Configurações › Recados
Recados                                                     [ Abrir recados ]
Da equipe que mantém este sistema, para quem o administra. Quem atende não vê esta tela.

┌ O que este sistema recebe ───────────────────────────────────────────────┐
│ São dois tipos, e você liga ou desliga cada um.                          │
│ ──────────────────────────────────────────────────────────────────────── │
│ Sobre o sistema                                                     (●─) │
│ Correções, falhas de segurança e versões novas.                          │
│ ──────────────────────────────────────────────────────────────────────── │
│ Oportunidades                                                       (●─) │
│ Ofertas de parceiros, cursos e eventos. É aqui que entra conteúdo        │
│ comercial.                                                               │
│ ──────────────────────────────────────────────────────────────────────── │
│ ⓘ <frases do estado>                                                     │
│ [ Desligar tudo ]                                                        │
└──────────────────────────────────────────────────────────────────────────┘
┌ Como funciona ───────────────────────────────────────────────────────────┐
│ O que este sistema faz · Quando começa · O que sai do seu servidor ·     │
│ Quem vê · De onde vem · Limites · Se a busca parar · Última busca ·      │
│ Backup · O que não depende disto                  Rever a apresentação   │
└──────────────────────────────────────────────────────────────────────────┘
```

Padrão de página e de cartão iguais aos de Segurança e Atualização — **visto** (`app/app/settings/security/_client.tsx:100-250`, `app/app/settings/atualizacao/_components/UpdatePanel.tsx:1234`).

### As frases do estado (o que impede a promessa de mentir)

| Sobre o sistema | Oportunidades | O que a tela diz |
|---|---|---|
| ligado | ligado | "Só quando você abre o sistema, ele baixa o arquivo de recados." |
| ligado | **desligado** | "Oportunidades desligadas. Nenhuma oportunidade aparece mais, nem as que já tinham chegado." + "**A busca continua: o arquivo é um só, e este sistema mostra dele apenas os avisos sobre o sistema.**" |
| **desligado** | ligado | "Avisos sobre o sistema desligados. Correções e falhas de segurança não serão avisadas aqui." + "A busca continua: o arquivo é um só, e este sistema mostra dele apenas as oportunidades." |
| **desligado** | **desligado** | "Recados desligados. **Este sistema não busca mais o arquivo de recados.**" + "**Correções e falhas de segurança não serão avisadas aqui.**" + "Vale também para tipos de recado que surgirem depois. Para voltar a receber, ligue uma das chaves acima. Nada religa sozinho, nem depois de uma atualização." |
| **travado no servidor** | **travado no servidor** | Ícone de cadeado + "**Desligado na configuração do servidor.**" + "As duas chaves foram desligadas no arquivo de configuração do servidor, que vale acima desta tela. Este sistema não busca o arquivo de recados." + "Correções e falhas de segurança não serão avisadas aqui." |

No estado travado as duas chaves aparecem desligadas e desabilitadas (opacidade 50%, sem resposta ao clique), o subtítulo do cartão vira "São dois tipos. Neste servidor, os dois estão desligados.", "Desligar tudo" e "Abrir recados" somem, e o selo do hub diz "Desligado no servidor". O protótipo desenha o caso em que **os dois** tipos estão travados. Com um só travado a regra é a mesma por linha: a chave daquele tipo desabilitada, com "Desligado na configuração do servidor." logo abaixo dela. Esse caso não tem desenho.

A linha **"Última busca"** muda junto e é a prova que a pessoa técnica procura:

| Situação | Texto |
|---|---|
| Deu certo | "Hoje, às {hora}. Deu certo." (hora de uso, nunca de madrugada: a busca só acontece quando alguém abre o sistema) |
| Desligado depois de ter buscado | "Desligada. A última foi hoje, às {hora}." |
| Desligado antes de qualquer busca | "Desligada. Seu sistema não chegou a buscar nada." |
| Religou | "Ainda não buscou desde que você religou." |
| Antes da primeira busca (estreia) | "Ainda não buscou. Começa amanhã, ou antes, se você pedir para ver." |
| Sem confirmação há 3 dias | "A última que deu certo foi há 3 dias. Nada é mostrado até a próxima busca dar certo." |
| Falhou | "Falhou hoje, às {hora}. Seu sistema tenta de novo mais tarde, quando você abrir o sistema." |
| Arquivo recusado | "Hoje, às {hora}. O arquivo foi recusado porque não pôde ser confirmado." |
| Atualize para receber | "Hoje, às {hora}. Esta versão não conseguiu ler o arquivo." |
| Travado no servidor | "Desligada na configuração do servidor." |

### Regras do controle

- **Efeito imediato, sem diálogo de confirmação.** Nenhuma pergunta do tipo "tem certeza?". Desfazer é a própria chave, ou o botão "Desfazer" quando a pessoa desligou a partir de um recado ou da faixa de estreia.
- **"Desligar tudo" é um botão de contorno**, igual aos demais. Some quando já está tudo desligado. Ele vale também para tipos de recado que nascerem depois, e a tela diz isso.
- **Nunca religa sozinho**: nem em atualização, nem por recado crítico. A ressalva honesta está em Como funciona: "Se você restaurar um backup antigo, volta a valer o que estava escolhido naquele dia."
- **O arquivo de configuração do servidor vale acima da tela**: a tela mostra a chave travada em vez de fingir que ela funciona.
- **Desligar um tipo esconde também o que já chegou** daquele tipo. Religar não traz faixa nem ponto para recado antigo, e a lista fica vazia até a próxima busca.
- **Ligar uma chave é pedir para ver:** na estreia, ligar uma chave nesta página libera a primeira busca.
- **Nenhuma sequência de cliques religa Oportunidades por omissão.** "Desligar" na faixa de estreia desliga os dois tipos; "Manter só os avisos sobre o sistema" religa só o primeiro.
- **Toda vez que tudo fica desligado, a tela diz o que isso custa**: avisos de falha de segurança deixam de chegar por aqui. Vale na faixa de estreia, na página e no cartão que confirma o desligamento a partir de um recado.

### Atalhos até o controle (no máximo 2 cliques a partir de qualquer recado)

| De onde | Clique 1 | Clique 2 |
|---|---|---|
| Oportunidade aberta | "Não receber mais oportunidades" → **já desliga**, ali mesmo, com "Desfazer" | — |
| Aviso aberto | "Escolher o que receber" → página com a chave "Sobre o sistema" em foco | A chave |
| Lista de recados | "Escolher o que receber" (rodapé fixo da gaveta) | A chave ou "Desligar tudo" |
| Faixa de estreia | "Desligar" → **já desliga tudo**, sem sair da tela; a faixa confirma e oferece "Manter só os avisos sobre o sistema" e "Desfazer" | — |
| Faixa de oportunidade | "Ver" → o recado aberto | "Não receber mais oportunidades" → **já desliga**, ali mesmo |
| Faixa de aviso | "Ver" → o recado aberto | "Escolher o que receber" → página com a chave "Sobre o sistema" em foco |
| Apresentação | "Escolher o que receber" | A chave ou "Desligar tudo" |
| Qualquer tela, canal desligado | Configurações (o cartão "Recados" já mostra o estado) | Cartão "Recados" |

---

## 6. Frequência e limites

Os números abaixo são **regra do leitor**, compilada na instalação, e a página Como funciona os mostra. Quem lê o código confere ali que o mural não pode virar propaganda.

| Regra | Valor |
|---|---|
| Frequência da busca | **Só quando alguém abre o sistema; o normal é no máximo uma busca a cada 6 horas.** Ele busca antes disso 1 hora depois de uma busca que falhou, quando o servidor reinicia e quando alguém desliga e religa os recados. Não existe horário fixo |
| Primeira busca | **Só depois de um pedido para ver** ("Ver os recados", ou ligar uma chave em Configurações) **ou 24 horas depois do aviso de estreia**, se ninguém desligou. "Ver como funciona" e o X não liberam |
| Quantas vezes um recado chama atenção | **Uma.** Ganha a faixa do topo uma vez. Aberto, fechado no X, visto na gaveta ou passadas 24 horas, a faixa daquele recado não volta: nem em outra tela, nem em outra sessão, nem em outro aparelho |
| Faixas de recado ao mesmo tempo | **Uma.** Ordem: segurança, estreia, aviso, oportunidade. Com mais de um recado comum para anunciar, a faixa diz quantos são |
| Convívio com as outras faixas do produto | Faixa de aviso e de oportunidade só aparece com o topo livre; a de segurança e a de estreia empilham (seção 2) |
| Vida de uma faixa comum | **Até 24 horas** depois de aparecer. Depois sai sozinha; o recado continua na gaveta, não lido |
| Quando o ponto do ícone some | Ao abrir a gaveta (todos os listados viram "vistos"). **Exceção:** o crítico só apaga quando o recado é aberto |
| Movimento | **Nenhum.** O ponto não pulsa, a faixa não desliza nem pisca. Não há som |
| Oportunidade: ritmo | No máximo **1 faixa a cada 7 dias**. A segunda da semana entra na lista só com o ponto vazado no ícone |
| Oportunidade: teto na lista | **3** ao mesmo tempo, as mais recentes |
| Oportunidade: cor de alerta, botão primário, movimento, som | **Nunca.** A faixa dela é a neutra, com o rótulo de conteúdo comercial escrito |
| Aviso sobre o sistema: teto na lista | Os **10** mais recentes |
| Validade de todo recado | Obrigatória, **no máximo 90 dias** depois de publicado. Sem validade ou acima do teto, o recado é descartado |
| Sem busca que deu certo há mais de 72 horas | **Nada é mostrado**, e a gaveta diz por quê |
| Recado expirado | Some da lista, do ícone e da faixa, sem aviso e sem rastro |
| Recado dispensado | Some da lista. "Desfazer" fica visível até a gaveta fechar |
| Faixa de segurança | No máximo **uma** por vez (a mais recente). Fechada no X, volta na sessão seguinte enquanto o aviso não for aberto. Enquanto ele não for aberto, nenhuma faixa de recado comum aparece |
| Faixa de estreia | Uma vez por instalação; sai ao ser fechada, quando a apresentação abre ou 24 horas depois de aparecer |
| Falha de rede · "atualize para receber" · sem confirmação há 3 dias | Nenhum ponto, nenhuma faixa. Só o que a gaveta mostra e a linha "Última busca" |
| Arquivo recusado | Ponto de erro no ícone até a gaveta ser aberta; bloco de segurança dentro da gaveta. Sem faixa |

Três marcas por recado bastam, por instalação: **anunciado** (a faixa dele já apareceu ou foi fechada), **visto** e **dispensado**. Não há "lido" separado nem contador de aberturas: menos estado para guardar e nada que pareça medição de leitura. Além delas, duas horas: a de quando a faixa em exibição apareceu (para as 24 horas) e a da última faixa de oportunidade (para os 7 dias).

---

## 7. Tabela estado × superfície

"—" quer dizer que a superfície **não existe na página** (não é escondida com CSS: não deve ser renderizada).

| Estado | Faixa do topo | Ícone do cabeçalho | Gaveta | Configurações › Recados | Cartão no hub |
|---|---|---|---|---|---|
| Estreia (nada foi buscado) | **Estreia**, até 24 horas | Sem ponto | Abre na Apresentação, que termina em "Nada foi buscado ainda." + "Ver os recados" | Última busca: "Ainda não buscou. Começa amanhã, ou antes, se você pedir para ver." | "Ligado" |
| Estreia, depois de "Desligar" | Confirmação + "Manter só os avisos sobre o sistema" / "Desfazer" | **—** | Não abre | "Desligada. Seu sistema não chegou a buscar nada." | "Desligado" |
| Estreia, faixa fechada ou apresentação vista, **sem pedido** | — | Sem ponto | Lista vazia de estreia: "Nada foi buscado ainda." + "Ver os recados" | "Ainda não buscou. Começa amanhã…" | "Ligado" |
| Estreia, depois de **"Ver os recados"** ou de ligar uma chave | — | Sem ponto | Lista com o que chegou, selo "Novo" | "Hoje, às {hora}. Deu certo." | Conforme as chaves |
| Estreia, **24 horas depois**, ninguém desligou | A do recado que chegou (oportunidade, se for só o convite) | Ponto (vazado se for só oportunidade) | Apresentação, agora com "Já tem um primeiro recado." | "Hoje, às {hora}. Deu certo." | "Ligado" |
| Sem recado nenhum | — | Sem ponto | "Nenhum recado por enquanto." | Disponível | "Ligado" |
| Um aviso novo | **Aviso**, uma vez | Ponto cheio | Lista, selo "Novo" | Disponível | "Ligado" |
| Uma oportunidade nova | **Oportunidade**, neutra, com o rótulo comercial | Ponto **vazado** | Lista, selo "Novo" | Disponível | "Ligado" |
| Oportunidade nova, menos de 7 dias depois de outra | — | Ponto vazado | Lista, selo "Novo" | Disponível | "Ligado" |
| Dois recados novos de uma vez | **Uma só**, com a contagem; "Ver" abre a lista | Ponto cheio | Lista, selo "Novo" nos dois | Disponível | "Ligado" |
| Aviso crítico | **Segurança**, e nenhuma outra | Ponto de erro | Crítico fixo no topo; aberto, só leva a tela interna | Disponível | "Ligado" |
| Tudo lido | — | Sem ponto | Lista sem selo "Novo" | Disponível | "Ligado" |
| Oportunidades desligadas | Só de aviso e de segurança | Só marca avisos | Só avisos. Rodapé: "Você recebe: só avisos sobre o sistema." A apresentação não mostra o primeiro recado | "A busca continua: o arquivo é um só…" | "Só avisos" |
| Tudo desligado | — | **—** | Não abre | Chaves desligadas + "Este sistema não busca mais o arquivo de recados." + "Correções e falhas de segurança não serão avisadas aqui." | **"Desligado"** (é a porta de volta) |
| Religou depois de desligar | — | Sem ponto | "Nenhum recado por enquanto." até a próxima busca | "Ainda não buscou desde que você religou." | Conforme as chaves |
| Sem rede / falha na busca | — | Sem mudança | Bloco de aviso + o que já tinha | "Falhou hoje, às {hora}. Seu sistema tenta de novo mais tarde, quando você abrir o sistema." | "Ligado" |
| **Sem confirmação há 3 dias** | — | Sem ponto | Só o bloco "Não foi possível confirmar os recados nos últimos 3 dias." | "A última que deu certo foi há 3 dias…" | "Ligado" |
| **Arquivo recusado** | **—** | Ponto de erro, até abrir a gaveta | Bloco de segurança + o que veio da última busca confirmada | "Hoje, às {hora}. O arquivo foi recusado porque não pôde ser confirmado." | "Ligado" |
| **Atualize para voltar a receber** | — | Sem mudança | Bloco neutro + botão "Abrir a atualização" | "Hoje, às {hora}. Esta versão não conseguiu ler o arquivo." | "Ligado" |
| **Desligado na configuração do servidor** | — | **—** | Não abre | Chaves travadas + cadeado + "Desligado na configuração do servidor." | "Desligado no servidor" |
| Quem atende (não administra) | — | **—** | — | Não existe | — |
| Marca própria | — | **—** | — | Não existe. Nada é buscado | — |
| Outra faixa do produto na tela (conexão caída, cobrança…) | Aviso e oportunidade esperam; segurança e estreia empilham abaixo | Como no estado em que estiver | Idem | Idem | Idem |
| Celular | As mesmas faixas, quebrando em linhas; alvos de 44 px | De 360 px para cima (no lugar do tema até 411 px) | Largura toda | Uma coluna | Uma coluna |

**A linha "Marca própria" depende de uma decisão ainda aberta** (D1, em `arquitetura-tecnica.md`, seção E). O protótipo desenha a opção "nada aparece, nada é buscado". Se a decisão for "só avisos sobre o sistema", a linha passa a ser igual à de "Oportunidades desligadas", com três diferenças: a chave Oportunidades não existe, a apresentação não fala de parceiros, e nenhum texto usa a marca do projeto. Marca que não pôde ser lida conta como marca própria.

---

## 8. Texto final de todas as frases (pt-BR)

Regras seguidas: "você", frases curtas, sem exclamação, botão curto com verbo no infinitivo. As exceções são "Não receber mais oportunidades" e "Manter só os avisos sobre o sistema", longas de propósito: dizem exatamente o que fazem. Nenhuma frase escreve o nome da marca; quando precisa de sujeito, é "a equipe que mantém este sistema", "quem mantém este sistema" ou "este sistema". O produto tem versão em espanhol das chaves de texto (`lib/i18n/dicionario.ts`): cada frase abaixo precisa do par `es`, que não está escrito. O arquivo de recados é só pt-BR na primeira versão.

**Palavras que a tela não usa**, porque prometem mais do que o canal cumpre ou porque confundem: "uma vez por dia", "busca diária", "nenhum dado seu sai", "não lê nem envia nenhum dado", "identificador", "interruptor", "dono desta instalação", "não é propaganda". "Arquivo público" só aparece em Como funciona. "Amanhã" só aparece na regra de início, nunca para a próxima tentativa depois de uma falha.

Entre chaves fica o que muda: `{n}`, `{hora}`, `{data}`, `{domínio}`, `{tela}`, `{texto}`, `{título do recado}`.

### Ícone do cabeçalho

| Parte | Texto |
|---|---|
| Nome acessível, sem novidade | `Recados da equipe que mantém este sistema` |
| Nome acessível, com novidade | `1 recado novo. Abrir recados.` · `{n} recados novos. Abrir recados.` |
| Nome acessível, aviso crítico | `Aviso de segurança. Abrir recados.` |
| Nome acessível, arquivo recusado | `Um arquivo de recados foi recusado. Abrir recados.` |
| Dica ao passar o ponteiro | `Recados da equipe que mantém este sistema. Quem atende não vê.` |

O ícone não tem texto visível.

### Faixa de estreia

| Parte | Texto |
|---|---|
| Texto | **`Novo nesta versão: recados.`** `Quem mantém este sistema agora pode deixar avisos sobre ele e oportunidades comerciais de parceiros. Nada é buscado até amanhã. Você escolhe o que recebe.` |
| Botões | `Ver como funciona` · `Desligar` |
| X | `Fechar` |
| Depois de "Desligar" | **`Recados desligados.`** · se nunca houve busca: `Seu sistema não chegou a buscar nada.` · se já houve: `Seu sistema não busca mais nada.` · nos dois casos, em seguida: `Isso inclui os avisos de falha de segurança.` · botões `Manter só os avisos sobre o sistema` · `Desfazer` · X `Fechar` |
| Depois de "Manter só os avisos sobre o sistema" | **`Avisos sobre o sistema ligados.`** `A partir de amanhã você recebe correções, falhas de segurança e versões novas. Oportunidades ficam desligadas. Para mudar: Configurações › Recados.` · X `Fechar` |
| Leitor de tela | ao desligar: o texto da confirmação · ao manter só os avisos: `Avisos sobre o sistema ligados. Oportunidades ficam desligadas.` · ao desfazer: `Desfeito. Os recados continuam ligados.` · ao fechar: `Fechado. Os recados continuam no cabeçalho.` ou, com tudo desligado, `Fechado. Para religar: Configurações, Recados.` |

### Faixa de recado

| Parte | Texto |
|---|---|
| Nome acessível da faixa | `Recado novo` |
| Um aviso | **`Aviso sobre o sistema.`** `{título do recado}` |
| Uma oportunidade | selo `Oportunidade` · `Conteúdo comercial de parceiro.` · `{título do recado}` |
| Avisos e oportunidades juntos | **`{n} recados novos:`** `1 sobre o sistema e 1 oportunidade comercial.` — no plural, `{a} sobre o sistema e {o} oportunidades comerciais.` |
| Vários avisos | **`{n} avisos novos sobre o sistema.`** |
| Várias oportunidades | selo `Oportunidades` · **`{n} oportunidades novas.`** `Conteúdo comercial de parceiros.` |
| Botão | `Ver` |
| X | `Fechar` |
| Leitor de tela, ao fechar | `Fechado. O recado continua em Recados, no cabeçalho.` |

### Faixa de segurança

**`Aviso de segurança.`** `{título do recado}` · botão `Ver o aviso` · X `Fechar aviso` · leitor de tela ao fechar: `Aviso fechado nesta sessão. Ele continua em Recados.`

### Gaveta

| Parte | Texto |
|---|---|
| Título | `Recados` |
| Subtítulo | `Da equipe que mantém este sistema, para quem o administra. Quem atende não vê.` |
| Rodapé (estado) | `Você recebe: avisos sobre o sistema e oportunidades.` · `Você recebe: só avisos sobre o sistema.` · `Você recebe: só oportunidades.` · `Você não recebe recados.` |
| Rodapé (link) | `Escolher o que receber` |
| Selos | `Sistema` · `Segurança` · `Oportunidade` · `Novo` |
| Antes da primeira busca | `Nada foi buscado ainda.` / `Seu sistema só começa a buscar recados amanhã, ou antes, se você pedir para ver.` · botão `Ver os recados` · leitor de tela ao clicar: `Recados buscados.` |
| Sem confirmação há 3 dias | **`Não foi possível confirmar os recados nos últimos 3 dias.`** `Nada é mostrado até a próxima busca dar certo.` |
| Lista vazia | `Nenhum recado por enquanto.` / `Quando a equipe que mantém este sistema publicar um, ele aparece aqui.` — depois de religar: `Seu sistema ainda não buscou desde que você religou.` |
| Canal desligado (apresentação reaberta por Configurações) | `Recados desligados.` / `Este sistema não busca mais o arquivo de recados.` |
| Falha na busca | `A última busca falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema. O que está abaixo veio da última busca que deu certo.` |
| Arquivo recusado | **`Um arquivo de recados foi recusado porque não pôde ser confirmado.`** `Nada dele foi mostrado. O que está abaixo veio da última busca confirmada. Você não precisa fazer nada.` |
| Atualize para receber | **`Atualize o sistema para voltar a receber recados.`** `Esta versão não consegue ler o arquivo mais novo. O que está abaixo veio da última busca que deu certo.` · botão `Abrir a atualização` |
| Link no fim da lista | `Rever a apresentação` |
| Voltar | `Recados` |
| Caixa do crítico | **`Aviso de segurança.`** `Ele só leva a telas deste sistema. Desconfie de qualquer recado que peça senha ou mande colar um comando: o caminho de correção está sempre em Configurações › Atualização do sistema.` |
| Legenda da ação | `Abre {domínio} em outra aba.` · `Abre {tela}, aqui mesmo.` |
| Validade | `Fica nesta lista até {data}.` |
| Desligar (oportunidade) | `Este recado é uma oportunidade: conteúdo comercial de parceiro.` · botão `Não receber mais oportunidades` |
| Depois de "Não receber mais oportunidades" | **`Oportunidades desligadas.`** `Nenhuma oportunidade aparece mais. Este recado sai da lista quando você fechar.` · `Os avisos sobre o sistema continuam ligados.` ou, se eles já estavam desligados, `Como os avisos sobre o sistema já estavam desligados, este sistema não busca mais o arquivo de recados.` · botão `Desfazer` · leitor de tela ao desfazer: `Desfeito. Oportunidades ligadas.` |
| Desligar (aviso) | `Este recado é sobre o sistema.` · `Escolher o que receber` (botão; link de texto no crítico) |
| Dispensar | `Dispensar tira este recado da lista. Não muda o que você recebe.` · `Dispensar` (botão; link de texto no crítico) |
| Depois de dispensar | `Recado dispensado.` · `Desfazer` |
| Fechar | `Fechar` |

### Apresentação

| Parte | Texto |
|---|---|
| Título | `O que são os recados` |
| Capa | `Como funcionam os recados` · `≈ 1 min` · etiqueta dentro do quadro: `Abre no YouTube` |
| Nome acessível da capa | `Assistir no YouTube, em outra aba. Cerca de 1 minuto.` |
| Legenda | `Abre no YouTube, em outra aba. Nada toca sozinho: seu navegador só fala com o YouTube se você clicar.` |
| Ponte | `Prefere ler? É isto que o vídeo diz:` |
| Verdade 1 | **`Seu sistema busca. Ninguém envia.`** `Só quando você abre o sistema, ele baixa um arquivo de recados, igual para todo mundo. Nada entra no seu servidor por iniciativa de outra pessoa.` |
| Verdade 2 | **`São dois tipos, e um deles é comercial.`** `Avisos sobre o sistema: correções, falhas de segurança e versões novas. Oportunidades: ofertas de parceiros, cursos e eventos. Se você deixar ligado, é lá que o conteúdo comercial aparece.` |
| Verdade 3 | **`Por este canal, nenhuma conversa, cliente ou cadastro seu é enviado.`** `Seu sistema só baixa um arquivo de recados. O que o lugar onde o arquivo fica consegue ver está em Configurações › Recados, em Como funciona.` |
| Verdade 4 | **`Quem atende não vê, e você desliga.`** `Só quem administra este sistema vê os recados. São duas chaves, uma para cada tipo.` |
| Antes da primeira busca | **`Nada foi buscado ainda.`** `Seu sistema só começa a buscar recados amanhã, ou antes, se você pedir para ver. Até lá, nada é buscado.` · botões `Ver os recados` · `Escolher o que receber` |
| Botão (depois da primeira busca) | `Escolher o que receber` |
| Primeiro recado — só depois da primeira busca e com Oportunidades ligado | **`Já tem um primeiro recado.`** `É uma oportunidade: um convite comercial, em parceria com a HostGator.` · botão `Ler o primeiro recado` |
| Sem primeiro recado, ou com Oportunidades desligado | `Ver os recados` |

### Configurações

| Parte | Texto |
|---|---|
| Cartão no hub | `Recados` + selo de estado (`Ligado` · `Só avisos` · `Só oportunidades` · `Desligado` · `Desligado no servidor`) — `O que a equipe que mantém este sistema pode avisar a você, e como desligar.` |
| Título e subtítulo | `Recados` — `Da equipe que mantém este sistema, para quem o administra. Quem atende não vê esta tela.` |
| Botão | `Abrir recados` |
| Cartão 1 | `O que este sistema recebe` — `São dois tipos, e você liga ou desliga cada um.` · travado: `São dois tipos. Neste servidor, os dois estão desligados.` |
| Chave 1 | `Sobre o sistema` — `Correções, falhas de segurança e versões novas.` |
| Chave 2 | `Oportunidades` — `Ofertas de parceiros, cursos e eventos. É aqui que entra conteúdo comercial.` |
| Frases do estado | As cinco linhas da tabela da seção 5 |
| Botão | `Desligar tudo` |
| Cartão 2 | `Como funciona` |
| O que este sistema faz | `Só quando você abre o sistema, ele baixa um arquivo de recados. É o mesmo arquivo para todo mundo.` |
| Quando começa | `A primeira busca só acontece 24 horas depois de o aviso de estreia aparecer, ou antes, se você pedir para ver os recados ou ligar uma chave nesta tela. Até lá, nada é buscado.` |
| O que sai do seu servidor | `Para baixar o arquivo, seu sistema se conecta ao GitHub, onde o arquivo fica. O GitHub vê o endereço do seu servidor e a hora do pedido — que é a hora em que você abriu o sistema. A equipe que publica os recados não recebe nem isso. O pedido não leva nome, conversa, cliente nem a versão do seu sistema.` |
| Quem vê | `Só quem administra este sistema. Quem atende não vê os recados nem esta tela.` |
| De onde vem | `[ENDEREÇO DO ARQUIVO NO GITHUB A DEFINIR]` — `O arquivo é público: qualquer pessoa pode abrir e ler o mesmo arquivo.` |
| Limites | `Este sistema mostra no máximo 3 oportunidades e 10 avisos. No topo aparece uma faixa de recado por vez. A que não é de segurança sai sozinha 24 horas depois de aparecer, e oportunidade só ganha faixa 1 vez a cada 7 dias. Todo recado tem data para sair, no máximo 90 dias depois de publicado.` |
| Se a busca parar | `Depois de 72 horas sem uma busca que deu certo, a lista se esvazia sozinha.` |
| Última busca | As dez variantes da tabela da seção 5 |
| Backup | `Se você restaurar um backup antigo, volta a valer o que estava escolhido naquele dia.` |
| O que não depende disto | `O aviso de versão nova, no rodapé do menu, é outra peça e continua como sempre foi.` |
| Link | `Rever a apresentação` |

### O primeiro recado (texto completo)

- **tipo:** `oportunidade`
- **titulo:** `Programa de criadores, em parceria com a HostGator: comissão por VPS vendida`
- **resumo:** `Convite comercial: link com comissão, cursos e eventos para quem grava vídeos sobre este sistema.`
- **acao:** rótulo `Abrir o formulário de cadastro` · endereço `[ENDEREÇO DO FORMULÁRIO A DEFINIR]` (precisa estar na lista fechada de destinos do código)
- **expira_em:** `[DATA A DEFINIR]` (obrigatório, no máximo 90 dias)
- **corpo:**

> Este é um convite comercial, feito em parceria com a HostGator.
>
> No programa de criadores você recebe um link de indicação só seu. Cada VPS contratada por ele gera comissão para você: [COMISSÃO A DEFINIR].
>
> Quem publica este recado também ganha uma parte de cada VPS vendida pelos criadores. É assim que o projeto continua gratuito.
>
> O seu papel é gravar vídeos e tutoriais sobre este sistema: como instalar, como configurar, como atender pelo WhatsApp. No seu canal, do seu jeito, com o seu link na descrição.
>
> O programa também oferece cursos de gravação, de edição com inteligência artificial e de crescimento de canal: [ACESSO AOS CURSOS A DEFINIR]. Os criadores com melhor resultado são chamados para eventos exclusivos: [CRITÉRIO A DEFINIR].
>
> Para participar, preencha o formulário de cadastro. Ele abre fora deste sistema, e nada é enviado daqui para lá. Quem recebe o que você preencher: [QUEM RECEBE OS DADOS DO CADASTRO]. [PRAZO DE RESPOSTA A DEFINIR].
>
> Participar é opcional e não muda nada no seu sistema.

O que este texto precisa manter: o título nomeia o parceiro; o corpo abre dizendo que é convite comercial; diz quem mais ganha ("quem publica este recado", que continua verdadeiro numa cópia do projeto mantida por outra equipe); diz quem recebe o cadastro. **O recado não é publicado com nenhum marcador `[… A DEFINIR]` em aberto.**

O corpo diz "este sistema" no lugar do nome do produto, por coerência com a regra de marca da interface. O arquivo de recados pode usar o nome, se quem publica preferir.

---

## 9. O que reutilizar e o que é novo

### Reutilizar

| Para | Peça | Caminho |
|---|---|---|
| Faixas (lugar na página) | A pilha de faixas do topo, que empilha, prende ao topo e publica a altura | `components/shell/FaixasDeCima.tsx:48`, montada em `app/app/layout.tsx:476-484` |
| Faixa de segurança | `AvisoFechavel`, que fecha por sessão e já tem papel de alerta e o X "Fechar aviso" | `components/ui/AvisoFechavel.tsx:95`, `:121` |
| Esqueleto das faixas | `border-b px-4 py-2 text-sm`, botão de contorno na cor do texto, `max-md:min-h-11` | `components/app/FaixaDeVersaoNova.tsx:92` |
| Ícone do cabeçalho | O desenho do botão do sino: caixa de 44 px abaixo de 1024 px e 36 px acima, cor apagada, realce ao passar o ponteiro | `components/shell/AlertsBell.tsx:58`, `components/ui/button.tsx:85` |
| Lugar do ícone | Grupo da direita do cabeçalho, depois do sino | `components/shell/TopBar.tsx:34-38` |
| Marca do produto ou própria | `marcaEhADoProduto()` | `lib/branding.ts:106` |
| Gaveta | `Sheet`, lado direito, animação `ds-gaveta` | `components/ui/sheet.tsx:59-69` |
| Cartões | `Card` | `components/ui/card.tsx:12` |
| Selos | `Badge` variantes `info`, `error`, `neutral`, `accent` | `components/ui/badge.tsx:13-35` |
| Botões | `Button` `outline` e `primary`, tamanhos `sm`/`default` | `components/ui/button.tsx:63-81` |
| Chaves | `Switch`, como está: em tela de toque ele já estende a área de toque a 44 px sobre o desenho de 20 px, e já tem estado desabilitado — **visto** (`components/ui/switch.tsx:14-22`) | `components/ui/switch.tsx` |
| Movimento | `ds-gaveta`, `ds-cortina`; durações e curvas existentes | `app/globals.css` |
| Área de toque | `ds-alvo-44` | `app/globals.css:753` |
| Ícones já exportados | `Note` (`:128`), `Megaphone` (`:43`), `Info` (`:94`), `Check` (`:71`), `X` (`:73`), `Play`, `ArrowSquareOut`, `ArrowLeft`, `Lock` (`:130`), `WarningOctagon` (`:93`) | `lib/ui/icons.ts` |

### Novo

| Peça | Observação |
|---|---|
| Régua de "quem vê" | **Não** é o `is_owner` da checagem de versão (`components/shell/VersionFooter.tsx:36`), que ignora escopo e sessão de suporte. É uma função única, usada pelo ícone, pelas faixas, pelo cartão do hub, pela página e pelas rotas (`arquitetura-tecnica.md`, seção C8) |
| `FaixaDeRecado` | **Uma** peça na pilha de faixas, entre a de cobrança e a de versão nova, que escolhe um conteúdo por vez: segurança, estreia, aviso, oportunidade ou contagem. Não renderiza nada para quem não vê recados. O conteúdo de segurança usa `AvisoFechavel`. Os outros **não** usam: o fechamento deles é gravado no servidor (não volta em outra sessão), enquanto `AvisoFechavel` fecha por sessão do navegador |
| Regra de espera | A faixa de recado comum só é desenhada quando nenhuma outra faixa está na pilha. As faixas de hoje não avisam umas às outras que estão ativas: é ligação nova (seção 2) |
| `IconeDeRecados` | Botão de ícone no cabeçalho, depois do sino. Ponto cheio, vazado ou de erro; sem número |
| Corte de largura do cabeçalho | O botão de tema passa a sair do topo abaixo de 412 px **quando o ícone de recados existe**, e o ícone sai abaixo de 360 px. Hoje a regra é só `max-[359px]:hidden` no tema (`components/shell/UserMenu.tsx:57`). O teste `components/shell/TopBar.celular.test.tsx:124-133` muda junto. Recomendado: item de tema no menu do avatar |
| `GavetaDeRecados` com 3 vistas | Largura `sm:max-w-md` (448 px) em vez do padrão `sm:max-w-sm` (384 px): é superfície de leitura |
| `CartaoDeRecado`, `RecadoAberto` | Composição de `Card` + `Badge` + `Button`. O recado aberto troca o bloco de desligar pelo cartão de confirmação com "Desfazer" |
| `CapaDeVideo` | Na apresentação, com a etiqueta "Abre no YouTube" dentro do quadro. A miniatura da faixa de estreia é a mesma imagem, em 53 × 30 px, e abre a apresentação |
| `BlocoDeEstadoDaBusca` | Três variantes no topo da lista: falha (aviso), arquivo recusado (erro), atualize para receber (neutro, com botão). Mais duas que tomam o lugar da lista: antes da primeira busca (estado vazio com "Ver os recados") e sem confirmação há 3 dias (aviso) |
| Selo de estado no cartão do hub | `Badge neutral` ao lado do título |
| Página `/app/settings/recados` | Precisa de **porta declarada**: entra na lista de exceções de `tests/unit/navegacao-completude.test.ts` com justificativa, como `/app/settings/atualizacao` — **visto** (`:51`). A porta é o ícone do cabeçalho mais o cartão no hub |
| Ponto vazado | Anel de 2 px em vez de cheio |
| Tons das faixas por token | Fundo e borda de `--color-accent-soft`, `--color-info-bg`, `--color-error-bg` e `--color-surface-elevated`. As faixas atuais do produto usam cores fixas da paleta |
| Ícone de escudo com alerta | `ShieldWarning` não está exportado em `lib/ui/icons.ts`; é uma linha nova. Alternativa já exportada: `WarningOctagon` |
| Capa do vídeo de estreia | Um arquivo de imagem servido pelo próprio produto |
| O que o servidor guarda a mais | Por recado, a marca "anunciado"; a hora em que a faixa em exibição apareceu; a hora da última faixa de oportunidade (seção 6) |

**O que não é tocado:** `components/shell/VersionFooter.tsx` (a linha da versão fica como está), a barra de abas do celular e o menu do celular.

---

## 10. Acessibilidade

Esta seção é especificação. O que dela foi medido está na seção 13; teclado e leitor de tela não foram exercitados.

- **Foco**
  - Abrir a gaveta leva o foco para o título da vista; trocar de vista (lista → recado) também. Fechar devolve o foco a quem abriu; se quem abriu foi um botão da faixa, que já saiu da tela, o foco vai para o ícone de recados do cabeçalho.
  - Com a gaveta aberta, o resto da página fica inerte e o Tab circula só dentro dela. Esc fecha.
  - "Não receber mais oportunidades" desliga no lugar e leva o foco para o cartão de confirmação, que é `role="status"`; "Desfazer" devolve o foco ao botão. "Escolher o que receber", a partir de um aviso, chega na página com o foco **na chave**, que também ganha contorno visível.
  - **Título que recebe foco por script não mostra contorno**: `[tabindex="-1"]:focus { outline: none }`. O contorno fica para o que é controle.
  - A **faixa não rouba foco** ao aparecer. As de estreia, de aviso e de oportunidade são `role="status"`, anunciadas com educação. Como a pilha de faixas vem antes do menu e do cabeçalho na página, os botões da faixa são os primeiros na ordem do Tab.
  - Quando a pessoa clica num botão da faixa de estreia e o texto troca, o foco vai para o começo do texto da faixa, nunca para um dos botões da confirmação. Fechada no X, o foco vai para o ícone de recados; se ele não existe mais (tudo desligado), fica no começo da página.
  - Anel de foco: o global do produto, 2 px `--color-accent-500`, afastado 2 px — **visto** (`app/globals.css:958`).
- **Teclado:** tudo que clica é `<button>` ou `<a href>`. Nenhum gesto exclusivo de mouse.
- **Leitor de tela**
  - Ícone do cabeçalho com nome completo ("1 recado novo. Abrir recados."); o ponto é decorativo, e a diferença entre cheio e vazado não é a única pista: a faixa e a lista dizem o tipo por escrito.
  - Chaves com `role="switch"`, `aria-checked`, rótulo e descrição ligados. A frase do estado é anunciada por região `aria-live="polite"` a cada mudança.
  - Faixa de segurança com `role="alert"`. É o **único** `alert` do canal; todas as outras faixas são `status`. A miniatura do vídeo, na faixa de estreia, fica fora do Tab e do leitor de tela: o botão "Ver como funciona", ao lado, faz o mesmo.
  - Botões só de ícone com `aria-label` ("Fechar", "Fechar aviso"). Selos têm texto; o ícone é `aria-hidden`.
  - A capa do vídeo anuncia para onde leva antes do clique.
- **Contraste** (calculado a partir dos tokens, claro / escuro):

| Par | Claro | Escuro |
|---|---|---|
| Texto apagado sobre superfície (resumo, selo "Oportunidade") | 6,98 | 6,36 |
| Destaque sobre superfície (links, ponto) | 5,80 | 5,89 |
| Botão primário (texto sobre destaque) | 5,80 | 6,31 |
| Selo "Segurança" | 6,50 | 5,32 |
| Selo "Sistema" | 6,11 | 6,43 |
| Selo "Oportunidade" | 6,30 | 5,65 |
| Selo "Novo" | 4,76 | 4,59 |
| Aviso de falha na busca | 5,25 | 6,21 |
| Faixa de segurança: texto e X / fundo | 13,96 | 13,12 |
| Faixa de estreia: texto / fundo | 14,28 | 13,13 |
| Faixa de aviso: texto / fundo | 14,30 | 12,23 |
| Faixa de oportunidade e de confirmação: texto / fundo | 15,67 | 13,77 |
| "Conteúdo comercial de parceiro." (texto apagado) / faixa de oportunidade | 6,30 | 5,65 |
| Não-texto: ícone do cabeçalho / fundo | 6,63 | 6,81 |
| Não-texto: ponto cheio e anel do vazado / fundo | 5,51 | 6,31 |
| Não-texto: ícone da faixa de estreia e da faixa de aviso / fundo da faixa | 4,76 / 3,85 | 4,99 / 5,32 |
| Não-texto: ponto de erro, borda crítica, chave desligada (mínimo 3) | 5,34 / 5,63 / 3,45 | 5,26 / 4,91 / 3,49 |

  Todo texto passa de 4,5:1. O mais apertado é o selo "Novo" (4,59 no escuro). A borda de baixo da faixa neutra (oportunidade e confirmação) tem 1,51 no claro e 1,81 no escuro contra o fundo da página: é um fio de separação, não informação. A faixa de oportunidade é reconhecida pelo selo e pelo texto.
- **Não depender de cor:** cada faixa abre com um rótulo escrito ("Aviso de segurança.", "Aviso sobre o sistema.", o selo "Oportunidade") e com um ícone diferente; oportunidade nova = ponto vazado (forma), não outra cor.
- **Toque:** no celular, 44 px ou mais em tudo que clica, inclusive os botões e o X das faixas e o ícone do cabeçalho (medido no protótipo, seção 13).
- **Movimento reduzido:** o ponto e as faixas não têm movimento em preferência nenhuma; com `prefers-reduced-motion`, a gaveta aparece sem deslizar. O produto já tem esse atalho global — **visto** (`app/globals.css:1663`).
- **Zoom e 320 px:** nenhuma largura fixa de texto; as faixas quebram em linhas, com os botões abaixo do texto; a gaveta ocupa a tela toda. Abaixo de 360 px o ícone do cabeçalho não aparece (seção 2).

---

## 11. Alternativas descartadas

| Alternativa | Por que não |
|---|---|
| **Modal de estreia** (o vídeo abrindo sozinho) | É o mesmo erro da verificação em duas etapas obrigatória na primeira tela, que foi removida do produto por expulsar o usuário. Às 8h a pessoa veio responder cliente: um modal entre ela e a conversa é abandono, e é a captura de tela que vai parar numa issue |
| **Balão no canto inferior do menu** (cartão flutuante ao lado do rodapé, por cima da tela) | Foi lido como parte do Inbox e discreto demais para um canal cujo valor é ser visto. Flutuando sobre a coluna de conversas, parecia uma peça daquela tela, não um aviso do sistema inteiro. E não existia no celular: quem só usa o celular nunca via a estreia |
| **Sinal na linha da versão, no rodapé do menu** | Mesmo defeito: longe do olhar, em texto de 11 px, e dentro do menu, que no celular fica fechado. A linha da versão fica só da versão |
| **Faixa de recado comum empilhada sobre as faixas de operação** | A pilha do topo é o lugar de "algo parou agora" (conexão caída, saldo da IA, cobrança). Um convite de parceiro em cima de "seu WhatsApp caiu" ensina a ignorar a pilha inteira. Por isso a faixa de aviso e a de oportunidade esperam o topo livre, são uma só por vez e saem sozinhas em 24 horas. Empilham só a de segurança e a de estreia, que aparece uma vez por instalação |
| **Faixa de oportunidade com cor de destaque** | Cor é a linguagem de urgência das faixas. Conteúdo comercial usa a superfície neutra e diz o que é por escrito |
| **Faixa de recado que fica até ser fechada** | Viraria mobília do topo, e a pessoa pararia de ler faixas. Vinte e quatro horas bastam para ser vista por quem abre o sistema todo dia; depois o ícone guarda o lugar |
| **Ponto pulsando no ícone** | Agora a faixa chama; dois chamados para o mesmo recado é insistência |
| **Miniatura do vídeo na faixa do celular** | Custa uma linha inteira numa faixa que já tem 157 px. O botão "Ver como funciona" leva ao mesmo lugar |
| **Recados dentro do sino** (ou um segundo sino) | O sino já é a "Central de avisos" dos agentes, do negócio. Misturar recado de parceiro com "um cliente precisa de você" contamina o canal que mais importa. O ícone de recados fica ao lado, com outro desenho e sem número |
| **Ícone de recados em toda largura de celular** | Abaixo de 360 px o cabeçalho já perdeu o tema para a busca caber. Um quinto botão ali quebraria a busca de novo (seção 2) |
| **Card na tela inicial** | A tela inicial padrão é a de conversas — **visto** (`lib/navigation/interface.ts:277-287`): não há painel onde um card caiba sem empurrar trabalho para baixo. E a tela inicial é configurável: o recado sumiria para quem escolheu outra |
| **Linha nova no rodapé do menu** | Custa 32 px e faz o menu rolar em 1280×900, o que o teste de navegação reprova |
| **Página própria como lugar de leitura** | Tira a pessoa da conversa em que estava. A gaveta abre e fecha sem perder o lugar |
| **Popover ancorado no ícone** | Estreito demais para ler um recado inteiro e para uma capa de vídeo; e no celular viraria outra coisa. Uma peça só (gaveta) serve aos dois |
| **Cartão no canto inferior direito** | Já ocupado pelo assistente flutuante, pelo aviso de proposta e pelo painel de chamada. E é o mesmo defeito do balão: flutua sobre uma tela e parece dela |
| **Item no menu do usuário** | Redundante com o cartão do hub. O menu do usuário já carrega uma porta especial do dono; duas viram hábito ruim |
| **Vídeo embutido do YouTube** | Carrega de terceiro antes de qualquer clique e entrega o endereço da pessoa ao Google: o oposto da promessa. A política de segurança caminha para bloquear |
| **Número em bolinha vermelha no ícone** | Vermelho com número é a linguagem de "cliente esperando". Um convite de parceiro não pode vestir essa roupa |
| **Uma chave só** | Quem não quer conteúdo comercial desligaria junto o aviso de falha de segurança. Dois tipos, duas chaves |
| **Confirmação ao desligar** | É a pergunta de culpa com outro nome. Desfazer custa um clique |
| **Buscar logo no primeiro acesso** | A pessoa ainda não teve a chance de recusar. A busca espera o pedido ou 24 horas depois do aviso |
| **Controle no painel de administração do servidor** | Fica a muitos cliques do recado e criaria dois lugares para a mesma preferência |

---

## 12. Regras de bastidor

O que o servidor busca, quando, como confere o arquivo, onde guarda as escolhas, quem vê e quais decisões ainda são do mantenedor estão em `arquitetura-tecnica.md`, nesta pasta. Este documento só mostra o efeito delas na tela.

---

## 13. O que foi conferido na tela e o que não foi

### Conferido

O protótipo foi aberto no Chrome sem janela, em cada cenário, capturado e lido; as medidas saíram de `getBoundingClientRect` na própria página. A lógica de estados tem uma verificação automática com DOM simulado, que foi quebrada de propósito para confirmar que reprova. Tudo isso prova o **protótipo**, não o produto: as medidas precisam ser repetidas na implementação.

**Faixas:** as alturas da tabela da seção 4.5, no computador (1440 px) e no celular (moldura de 390 px). Em cada uma foi conferido que a casca começa exatamente onde a faixa termina.

| Faixa | Peça | Computador | Celular (390 px) |
|---|---|---|---|
| Estreia | Faixa inteira | 1440 × 57 | 390 × 157 |
| | "Ver como funciona" · "Desligar" | 141 × 30 · 77 × 30 | 141 × 44 · 77 × 44 |
| | X "Fechar" | 24 × 24 | 44 × 44 |
| | Miniatura do vídeo | 53 × 30 | não existe |
| Depois de "Desligar" | "Manter só os avisos sobre o sistema" · "Desfazer" | 250 × 30 · 80 × 30 | 250 × 44 · 80 × 44, lado a lado |
| Aviso | "Ver" · X | 46 × 30 · 24 × 24 | 46 × 44 · 44 × 44 |
| Segurança | "Ver o aviso" · X "Fechar aviso" | 93 × 30 · 24 × 24 | 93 × 44 · 44 × 44 |

Os alvos de 24 e 30 px do computador são de ponteiro fino, como nas faixas que o produto já tem.

**Cabeçalho:** no computador, sino e ícone de recados com 36 × 36 px, lado a lado com 8 px de vão; ponto de 8 × 8. No celular (390 px), da esquerda para a direita: menu, organização, busca (44 px), sino, recados, idioma e avatar, todos de 44 × 44, sem sobreposição, com `scrollWidth` = `clientWidth` = 390; o botão de tema não aparece.

**Larguras forçadas da moldura** (cenário de aviso novo):

| Largura | Controles à direita | Coluna da busca | Transborda |
|---|---|---|---|
| 412 px | sino, recados, idioma, tema, avatar | 28 px | não |
| 411 px | sino, recados, idioma, avatar | 44 px | não |
| 360 px | sino, recados, idioma, avatar | 28 px | não |
| 359 px e 320 px | sino, idioma, avatar | — | não |

A coluna da busca tem 28 px em 412 e em 360 px. É a mesma sobra que o cabeçalho do produto tem hoje em 360 px, pela conta registrada no código; não é uma medida do cabeçalho real.

**Área de toque no celular** (moldura de 390 px): todo caminho para desligar tem 44 px de altura ou mais.

| Controle | Altura × largura |
|---|---|
| "Escolher o que receber" (rodapé da gaveta) | 44 × 121,8 |
| "Escolher o que receber" (link dentro do aviso crítico) | 44 × 131,9 |
| "Rever a apresentação" | 44 × 123,4 |
| "Desfazer" (depois de dispensar) | 44 × 49,8 |
| "Desfazer" (depois de "Não receber mais oportunidades") | 44 × 87,6 |
| "Dispensar" (link dentro do aviso crítico) | 44 × 57,3 |
| "Abrir a atualização" | 44 × 146,8 |
| "Abrir recados" | 44 × 140,9 |
| "Desligar tudo" | 44 × 96,4 |
| "Configurações" (caminho no topo da página) | 44 × 82,6 |
| Voltar "Recados" · Fechar (X) | 44 × 85 · 44 × 44 |
| Chave (cada uma das duas) | desenho 36 × 20; toque de 48 de altura no protótipo |

A chave do protótipo é uma réplica: os 48 px são dela. No produto vale o `Switch` como está, que dá 44 px em tela de toque — **visto** (`components/ui/switch.tsx:14-22`).

**Largura de 390 px:** `scrollWidth` = `clientWidth` = 390 na casca e no cabeçalho, com cada faixa na tela; e, com um recado aberto, na moldura, na página e no corpo da gaveta. Sem rolagem horizontal. (A gaveta fechada fica estacionada fora da moldura, que a recorta: medir a largura de rolagem do contêiner que guarda a gaveta dá um número maior, que não é rolagem.)

**Contraste:** calculado a partir dos tokens (tabela da seção 10), não medido na tela.

**Estados vistos na tela:** faixa de estreia no computador, no celular e em tema escuro; faixa depois de "Desligar", no computador e no celular; faixa de aviso com o ponto cheio no ícone; faixa de oportunidade com o ponto vazado, no computador e no celular; faixa de segurança com o ponto de erro; dois recados novos numa faixa só, no celular; tudo lido, com o ícone sem ponto; gaveta aberta pelo ícone; a faixa de estreia no hub de Configurações, uma tela que não é a de conversas; 24 horas depois da estreia; sem recados; falha na busca. Vistos numa versão anterior do protótipo, em peças que não mudaram desde então: apresentação antes e depois da primeira busca; oportunidade aberta e desligada no lugar; aviso crítico aberto, em claro e escuro; Configurações com tudo ligado, só avisos, tudo desligado e travado no servidor; arquivo recusado; atualize para receber; sem confirmação há 3 dias; cartão do hub com selo de estado; e, no celular, lista, recado aberto, tela de desligar e apresentação.

### Não conferido

- **O cabeçalho real.** As larguras do celular foram medidas numa réplica. No produto, o grupo da direita tem ainda duas peças que a réplica não desenha, o botão do painel do módulo e o aviso de proposta em destaque (`components/shell/TopBar.tsx:35`, `:37`): a largura delas não foi lida. Os cortes de 412 e 360 px precisam ser medidos na implementação.
- **Convívio com as faixas de operação.** O protótipo não desenha conexão caída, saldo da IA, cobrança nem versão nova carregada. A regra de espera e o empilhamento das faixas de segurança e de estreia são especificação. Também não foi lido se cada faixa de hoje deixa de ocupar espaço quando está inativa.
- **Telas com altura calculada.** A faixa empurra a casca, e as telas de conversas e de funil descontam a altura da pilha. Não foi conferido, tela a tela, se alguma outra tela de altura fixa ignora esse desconto.
- **Movimento.** As capturas foram feitas com transições desligadas, porque o Chrome sem janela não as avança de forma confiável. O deslizar da gaveta nunca foi visto. A faixa entra sem animação, e o empurrão que ela dá na tela ao aparecer depois da carga não foi visto.
- **Teclado e leitor de tela.** A ordem do Tab, o retorno de foco, os anúncios e os papéis da seção 10 estão escritos no protótipo, mas não foram exercitados com teclado nem com leitor de tela.
- **Tema escuro** além da faixa de estreia e do aviso crítico aberto, e o **menu recolhido**: existem no protótipo, não foram revistos.
- **Larguras reais abaixo de 500 px.** O Chrome sem janela não abre mais estreito que isso: o celular foi medido numa moldura de 390 px dentro da página, e as larguras de 412 a 320 px, forçando a largura da moldura.
- **Larguras entre 768 e 1279 px.**
- **Um tipo só travado no servidor:** descrito na seção 5, sem desenho.
- **"Carregando"** da primeira busca: sem desenho. Depois de "Ver os recados" o protótipo mostra a lista na hora.
- **A confirmação "Seu sistema não busca mais nada."** (de quem já buscou): o texto existe, mas nenhum caminho de clique do protótipo chega a ele, porque o botão "Desligar" da faixa só existe na estreia.
- **A faixa em outras telas** além de conversas e Configurações (funil, agenda, contatos): o protótipo não as desenha.
- **As medidas no produto.** O menu real pode ter recuo ou fonte de versão diferentes dos replicados; o fundo e o cabeçalho do protótipo são plausíveis, não cópia; o logotipo usa o símbolo real e o nome em texto, e no produto o nome é desenhado em curvas.
- **No código:** `app/app/settings/atualizacao/_components/UpdatePanel.tsx` só entre as linhas 1190 e 1358, mais o indício de changelog (`:9`, `:857`); `app/app/layout.tsx` só em trechos; os componentes do cabeçalho e da tela de conversas, só as classes de largura; as rotas de onboarding (para a regra "nunca durante o onboarding"); se algum teste de tela mede a posição do cabeçalho ou a altura da primeira dobra com login de quem administra (se medir, a faixa de estreia entra na medida).
- **Os pares em espanhol** das frases.

### O que a implementação fez diferente deste desenho

Lido no código, não visto na tela: a jornada pela tela ainda não foi provada (J79 em `docs/testing/user-journey-map.md`).

- **"Última busca" sem a hora em alguns estados.** A tabela da seção 5 pede a hora em "Falhou", "Arquivo recusado", "Atualize para receber" e "Desligado depois de ter buscado". A tela diz só "Falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema.", "O arquivo foi recusado porque não pôde ser confirmado.", "Esta versão não conseguiu ler o arquivo." e "Desligada. Seu sistema não busca mais nada." (`app/app/settings/recados/_client.tsx`, `useUltimaBusca`).
- **"Já tem um primeiro recado." não nomeia parceiro.** A seção 8 escreve "É uma oportunidade: um convite comercial, em parceria com a HostGator."; a tela diz "É uma oportunidade: conteúdo comercial de parceiro." (`components/recados/GavetaDeRecados.tsx`). O nome do parceiro vem só do texto do recado.
- **Idiomas.** As frases têm tradução em espanhol e em inglês (`lib/i18n/recados.ts`); os demais idiomas da interface caem no português.
- **Com tudo desligado o ícone sai na hora**: some assim que o painel lido pelo navegador diz que nada está ligado, sem esperar o servidor refazer o cabeçalho (`components/recados/GavetaDeRecados.test.tsx`, "tudo desligado").
- **O canal nasce dormente.** Sem chave pública embutida (`lib/recados/chaves.ts`), nenhuma superfície desta tabela aparece, nem a página de Configurações › Recados (404).
