# ADR-0006 — O app no celular é a PWA instalada a partir do mesmo Next.js

- **Status:** aceito em 2026-10-20 pelo dono do produto, com as decisões (a)…(e) da seção *Decisões do dono*
- **Data:** 2026-10-20
- **Contexto medido em:** `b89b5a085` (topo de `origin/main` em 20/10/2026)
- **Doc que muda junto:** [`docs/design-system/screen-flow/07-responsive-strategy.md`](../design-system/screen-flow/07-responsive-strategy.md) — a premissa de foco ("mobile não é foco") deixa de valer

---

## Contexto

Membros da comunidade pedem um app para os atendentes: abrir pelo ícone, receber o aviso de
mensagem nova com o navegador fechado e responder dali. A pergunta não é "temos app?", e sim
"o que falta para o que já existe virar um app".

O que já existe, conferido em `b89b5a085` (os caminhos são a régua — reconfira antes de citar):

| Peça | Onde | Estado |
| --- | --- | --- |
| Manifest com a marca da instalação | `app/manifest.ts` | `display: standalone`, `start_url: /app`, nome de `marcaDaSaida()`; dinâmico porque a imagem é construída sem marca |
| Ícone do app em runtime | `app/app-icon/[size]/route.ts` + `lib/branding/icone-do-app` | 192 e 512 px, desenhados da marca da instalação |
| Service worker de notificação | `public/notify-sw.js`, registrado por `lib/notifications/service_worker.ts` | bandeja, clique que abre a conversa, evento `push` |
| Web Push | `lib/notifications/web_push.ts`, `lib/notifications/vapid.ts`, `app/api/v1/notifications/push/route.ts`, `lib/notifications/push_client.ts` | funciona quando o par `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` está no `.env`; o kit grava o par **vazio** (`hostgator-setup-kit/install.sh`) e o `update.sh` não o gera |
| Tela de avisos | `app/app/settings/notifications/page.tsx` | diz a verdade sobre o push estar ou não disponível (`vapidPronto()`) |
| Casca de celular | `components/shell/BarraInferior.tsx` (barra de abas), `components/shell/MobileSidebar.tsx`, `lib/ui/rodape-ocupado.tsx`, `viewportFit: "cover"` em `app/layout.tsx` | safe-area, piso de 44 px; medição em `evidence/celular-quase-nativo-20261005/LEIA.md` |

Ou seja: o produto já é quase uma PWA instalável. Faltam peças de acabamento (par VAPID que
nasce com a instalação, ícone do iPhone, manifest completo, um caminho guiado para instalar) e
telas que hoje funcionam no celular mas não foram desenhadas para o toque.

Duas restrições de plataforma moldam o espaço de soluções:

1. **Service worker e Web Push exigem contexto seguro (HTTPS).** Uma instalação acessada por
   `http://IP` não pode ter app instalado nem push, por regra do navegador, não nossa.
2. **No iPhone, Web Push só existe para o site adicionado à tela de início** (iOS 16.4+), e o
   Safari exige que todo push recebido mostre uma notificação.

## Decisões

### D1 — Uma PWA, servida pelo mesmo Next.js e pelas mesmas rotas `/app`

O app instalado é o próprio produto aberto em janela própria. Mesma imagem Docker, mesma
autenticação, mesmas rotas, mesmo registro de navegação (`lib/navigation/registry.ts`). Uma
tela nova feita para o laptop aparece no celular no mesmo deploy, e vice-versa.

### D2 — Sem rotas paralelas de celular (`/m/*`)

A tela se adapta por largura e por tipo de ponteiro (`pointer-coarse`), como a casca já faz.
Não existe um segundo conjunto de páginas para manter em paralelo.

### D3 — Um service worker escrito à mão, sem gerador

`public/notify-sw.js` continua sendo o único service worker. Nada de Serwist, `next-pwa` ou
outro plugin que gere SW no build.

### D4 — Nenhum dado de atendimento guardado no aparelho

O SW não faz cache de API, de HTML autenticado nem de mídia. A única coisa que ele responde
sozinho é uma **página offline neutra** — sem nome de contato, sem texto de mensagem — quando
uma navegação falha por falta de rede. Requisições que não são navegação passam direto.

### D5 — Ícone e nome do app são os da instalação

O manifest e o ícone continuam saindo de `platform_branding` (via `marcaDaSaida()` e
`marcaDaInstalacao()`), nunca de `organizations.settings.branding`. Ver decisão (d).

### D6 — O par VAPID nasce com a instalação e nunca é trocado

O kit gera o par na instalação e, no `update.sh`, gera **só se estiver vazio**. Nenhum script
regrava um par existente: trocar a chave invalida a inscrição de todo aparelho já instalado, e
cada atendente teria de reativar os avisos à mão. Operador não edita `.env` para ter push
(doutrina de packaging, `docs/doctrine/packaging.md`).

## Alternativas recusadas

| Alternativa | Por que não |
| --- | --- |
| **App nativo** (React Native, Expo, Swift/Kotlin) | Segunda base de código para um time que já mantém uma. E colide com a marca própria: um binário de loja carrega um nome e um ícone fixos, enquanto cada instalação tem os seus — seria um build por revendedor, o oposto de "uma imagem serve todas as marcas" |
| **Wrapper ou TWA agora** (Capacitor, Bubblewrap) | Só se justifica com presença em loja, que a decisão (e) deixou fora da primeira versão. Exige vínculo de domínio por instalação e build por marca. Fica como caminho aberto **depois** da F1, se a demanda por loja aparecer — a PWA é a base que um TWA embrulha, nada se perde |
| **Rotas `/m/*`** | Duas árvores de telas divergem na primeira feature que só uma recebe; duplica o registro de navegação e o teste de completude. A casca responsiva já resolve o layout |
| **Gerador de SW** (Serwist, `next-pwa`) | O valor deles é o precache e as estratégias de cache — exatamente o que D4 proíbe. Sobraria uma dependência acoplada ao build para gerar um arquivo que cabe em cem linhas lidas por humano |
| **Offline de verdade** (fila de envio, conversas no aparelho) | O atendimento depende do servidor: o envio passa pelo WhatsApp com cadência controlada, e uma fila no aparelho reenviando ao voltar a rede pode mandar fora de hora ou em dobro. E dado de contato no aparelho é dado pessoal fora do controle da instalação. A página offline neutra cobre o caso real (metrô, elevador) |
| **Afrouxar `SameSite` do cookie de sessão** | O cookie é `SameSite=Strict` por doutrina (`CLAUDE.md`, *Stack canônica*), e nada na PWA precisa de outra coisa: o app abre na própria origem. Se algum fluxo parecer pedir isso, a resposta é uma tela intermediária na origem, não mudar o cookie |

## Decisões do dono (2026-10-20)

- **(a) Conteúdo na tela bloqueada é configurável por empresa.** O padrão é **o nome do
  contato, sem o texto da mensagem**. A empresa pode escolher mostrar mais ou menos.
- **(b) Várias empresas no mesmo aparelho, ou um celular compartilhado entre atendentes, fica
  para uma fase posterior.** A primeira versão assume um atendente por aparelho.
- **(c) Instalação em `http://IP`, sem cadeado, fica sem app** — e a tela diz isso com clareza,
  em vez de oferecer um botão que não funciona.
- **(d) Ícone e nome do app são os da INSTALAÇÃO**, não da organização (D5).
- **(e) Sem presença em loja (Play Store) na primeira versão.**

## Fases

| Fase | Nome | O que entra |
| --- | --- | --- |
| **F0** | Avisos certos | O que já se envia hoje passa a respeitar a decisão (a); o clique no aviso abre a conversa certa; a tela de avisos diz o que está e o que não está disponível naquela instalação |
| **F1** | Instala e avisa | Par VAPID gerado pelo kit e nunca rotacionado (D6); manifest completo (`id`, `description`, cores, ícone `maskable`); ícone do iPhone (`apple-touch-icon`, que o `app/layout.tsx` ainda não declara); tela de instalação guiada, por sistema (Android, iPhone), com o aviso da decisão (c); SW que **sempre** mostra a notificação ao receber push — hoje `public/notify-sw.js` não mostra quando há janela visível, e o Safari exige que todo push vire notificação; página offline neutra (D4) |
| **F2** | Atende pelo celular | Conversa em tela cheia; composer pensado para toque (teclado virtual, anexo, áudio); botão voltar coerente entre lista e conversa; gravação e reprodução de áudio no iPhone; reenvio de mensagem que falhou |
| **F3** | Funil e agenda | Mover lead de etapa sem arrastar (menu de toque); "minhas tarefas"; contatos em cartão |
| **F4** | Gestor e acabamento | Telas do gestor no celular; acabamento das superfícies que sobrarem |

**Critério de pronto da F1 inclui aparelho real.** O CI não tem par VAPID nem celular, então
`e2e` verde não prova que o aviso chega. A F1 só fecha com evidência em `evidence/<data>-<entrega>/` (versionado)
de, num **Android real** e num **iPhone real** (app adicionado à tela de início), numa
instalação HTTPS fresca: instalar pelo caminho guiado, abrir pelo ícone com a marca da
instalação, receber o aviso com o app fechado e a tela bloqueada mostrando o que a decisão (a)
manda, e tocar no aviso para cair na conversa.

## Consequências

- **O celular vira superfície de primeira classe para o atendente.** Configuração pesada
  continua desenhada para tela grande, mas nunca bloqueada no celular. O doc 07 foi revisto
  junto com esta ADR.
- **Uma base, um deploy.** Nenhuma tela nova precisa de versão "mobile" separada; precisa ser
  provada também em largura de celular.
- **A F1 mexe no kit.** Gerar o par VAPID no `install.sh` e no `update.sh` cai na regra 15 da
  *Definition of Done*: a mudança tem de chegar a quem já instalou sem edição manual, e roda
  `pnpm test:shell`. Ela muda o que o operador vê, então leva fragmento em `.changes/`.
- **Instalação sem HTTPS não tem app nem push** — e passa a saber disso pela tela, não por
  tentativa.
- **Sem loja, sem conta de desenvolvedor por revendedor.** Se a loja vier, entra como embrulho
  (TWA) sobre esta mesma PWA, numa decisão nova.
- **O que fica de fora até nova decisão:** várias empresas por aparelho (b), offline de dados,
  app nativo.

---

## Adendo F5 — o app instalado se mantém em dia (2026-12-18)

Status do adendo: proposto no PR da #6612; vale quando o mantenedor aceitar.

Contexto: com a PWA no ar (F0 a F4), a issue #6612 apontou quatro lacunas: quem deixa o
aplicativo instalado por dias não sabe que o servidor mudou de versão, perde os avisos quando
o navegador troca a inscrição de push e não tem atalhos no ícone; e quem ainda não instalou não
encontra onde fazer isso. A D4 (sem offline de dados) continua valendo; este adendo não a muda. As decisões abaixo não mudam D1 a D6.

### D7 — Aviso de versão nova por endpoint, sem recarregar sozinho

`GET /api/v1/system/versao-em-execucao` devolve `{ data: { version } }` com a `APP_VERSION` da
imagem. Exige sessão (não é público) e responde `private, no-store`, inclusive no 401. Confere só
a sessão com `auth.getUser()` pelo cache curto de sessão do projeto (`validarIdentidade`, #3696 e
#4326, a mesma chave do `proxy.ts`), sem perfil, empresa nem papel e sem tocar no banco do
produto: uma sessão já conferida na janela não volta ao serviço de autenticação, e o custo
restante é de uma chamada por aba a cada 5 minutos. O
layout do app passa a versão ao cliente, que a **trava na primeira renderização**: o que se
compara é o código que a aba de fato carregou, não o que o servidor entregaria agora. A faixa
`components/app/FaixaDeVersaoNova.tsx` consulta a cada 5 minutos (com a aba à vista), ao voltar
o foco e depois de um erro de pedaço do aplicativo (`ChunkLoadError`, com espera de 30 s entre
consultas). Só avisa quando as duas versões são de release (`X.Y.Z`) e **diferentes**, para
cobrir também a volta de versão. Versões que não são de release (o SHA da imagem `latest`, `dev`)
nunca avisam. Com réplicas em atualização gradual, a consulta pode cair ora numa réplica nova,
ora numa velha, e a faixa pode piscar durante a janela da troca. Erro, 401 e 5xx significam "sem
notícia". O botão "Recarregar" é a única coisa que recarrega: a pessoa pode estar no meio de uma resposta, e a faixa nunca
rouba o foco.

### D8 — O service worker pode chamar a API do mesmo domínio para renovar o push

O evento `pushsubscriptionchange` em `public/notify-sw.js` confere `GET /api/v1/notifications/push`
(sem sessão ou com push desligado, para aí), obtém a inscrição nova e a envia por
`PATCH /api/v1/notifications/push`. O servidor lê a inscrição antiga **do mesmo usuário** e herda
a empresa e os tipos silenciados dela; se o navegador não informou a antiga ou ela não existe mais,
herda da linha do endpoint novo, quando o aparelho já estava inscrito, e só então cai na empresa
da sessão, sem tipos silenciados. Os tipos herdados são conferidos contra o vocabulário de
categorias (o que não consta é descartado). Depois grava a nova, apaga a antiga e audita
`notification_prefs.changed` com `metadata.motivo: "renovacao"`, sem registrar endpoint nem
chaves. Isso não contradiz D4: o SW continua sem guardar nenhum dado; só repassa ao servidor uma
inscrição que o próprio navegador acabou de criar.

A renovação é de **melhor esforço**: sem sessão, com push desligado, com a rede fora ou com o
servidor recusando, o SW desiste sem nova tentativa e a inscrição fica como estava. Se A sai e B entra no mesmo
navegador, a linha de A não é tocada (o PATCH só mexe em linhas do usuário da sessão) e morre no
primeiro envio que o serviço de push recusar com 404 ou 410.

### D9 — Atalhos do ícone estáticos e sem marca

O manifest declara três `shortcuts` (Inbox, Agenda e Funis), com o rótulo do catálogo de
navegação traduzido pelo idioma do aparelho (`Accept-Language`), o ícone do próprio app e
nenhum nome de marca. São estáticos de propósito: o manifest é público e não conhece a pessoa,
então não decide por papel nem por módulo; quem não tem acesso a uma tela cai na mesma recusa
de quem digita o endereço. `id`, `scope` e `start_url` não mudam, para quem já instalou manter
o mesmo app.

### Alternativas recusadas (F5)

| Alternativa | Por que não |
| --- | --- |
| **Recarregar sozinho ao detectar versão nova** | Perde o texto de uma resposta em andamento e o foco. O aviso informa; a pessoa escolhe o momento |
| **Detectar a versão pelo próprio service worker** (byte a byte) | O SW não muda a cada versão do produto e não enxerga o código que a aba carregou. A comparação precisa ser da versão da aba com a do servidor |
| **Versão pública em `/api/v1/health`** | Já existe, mas é endpoint de infraestrutura, aberto e sem a regra de "só com sessão". O aviso só interessa a quem está logado |
| **Atalhos por papel ou módulo** | Exigiria manifest por usuário, e o manifest é público e cacheável pelo navegador |
| **Faixa permanente de convite para instalar** | Insistência que cansa. A tela fica acessível pelo menu do usuário, que só oferece o item quando há ação direta |

### F5 — O aplicativo instalado se mantém em dia

| Fase | Nome | O que entra |
| --- | --- | --- |
| **F5** | Instalado e em dia | Aviso de versão nova (D7); renovação do push pelo SW (D8); atalhos no ícone (D9); tela "Instalar o aplicativo" com cópia para computador e item no menu do usuário nos estados `android-botao`, `iphone` e `iphone-outro-navegador`, que some depois de `appinstalled` |

Prova: testes unitários e de rota; a renovação do push no aparelho real depende de o
navegador disparar `pushsubscriptionchange`, o que não tem gatilho confiável em teste. Os
atalhos só aparecem em aparelho real.
