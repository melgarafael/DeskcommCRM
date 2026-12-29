# Atualizando o DeskcommCRM na sua VPS

Saiu uma versão nova? Atualizar é **um comando só**. Você não precisa saber se a
novidade é no código, no banco de dados ou nos dois — o comando cuida de tudo, na
ordem certa e com backup automático antes de mexer em qualquer coisa.

## Pela tela (sem SSH)

Quando existe versão nova, o rodapé do menu lateral acende **"Nova versão"** — só para o
dono do servidor — e **Configurações › Atualização** mostra o que muda, faz backup do banco e
acompanha cada fase até o CRM voltar. A tela só **registra o pedido**; quem executa é o agente
que o instalador deixou no servidor. E se o `.env` da instalação (o mesmo arquivo da instalação,
na raiz do projeto) tiver uma janela de manutenção — `SYSTEM_UPDATE_WINDOW`, por exemplo
`*/5 2-5 * * *`, lida no fuso `SYSTEM_UPDATE_WINDOW_TZ` —, o pedido feito fora dela **espera**:
a tela avisa **"Atualização agendada para 02h00"**, o pedido fica pendente e roda sozinho quando
a janela abrir. Ele não se perde, e não precisa ser pedido de novo.

Se `SYSTEM_UPDATE_IDLE_MINUTES` estiver definido (por exemplo `30`), a atualização também espera
até o CRM ficar esse tempo sem uso: mensagens recentes, ações humanas e atendimento em andamento
(envio na fila ou turno de IA) adiam o início, e o motivo aparece no log do agente e na resposta
da tela. Se a janela passar sem o pedido iniciar, o agente registra o fato e tenta avisar o
responsável pelo WhatsApp configurado em `SYSTEM_UPDATE_WHATSAPP_TO` e
`SYSTEM_UPDATE_WHATSAPP_CHANNEL_ID`, usando o mesmo caminho de envio dos outros avisos do CRM.

## Agendando a atualização para um dia e uma hora

Prefere atualizar fora do horário de trabalho? Em **Configurações › Atualização**, quando há
versão nova, o bloco **"Agendar atualização"** (só para o dono do servidor, com a verificação em
duas etapas em dia) permite escolher a data e a hora de início. A tela usa o fuso do seu navegador
e informa qual é; o horário precisa estar entre **30 minutos e 30 dias** a partir de agora.

- **Quando começa.** A atualização começa em até 5 minutos depois do horário escolhido, porque o
  agente do servidor confere os pedidos a cada 5 minutos. Se o `.env` tiver uma janela de manutenção
  (`SYSTEM_UPDATE_WINDOW`), a atualização só começa quando essa janela abrir, e o aviso aos usuários
  passa a mostrar o horário previsto pela janela.
- **Prazo de 30 minutos.** Se a atualização não começar em até 30 minutos depois do horário escolhido
  (por exemplo, porque o servidor estava desligado), ela não começa mais sozinha: a tela avisa que o
  horário passou, e você escolhe um novo horário ou cancela o agendamento. Assim, a atualização nunca
  começa muito depois do horário que os usuários viram no aviso.
- **Qual versão.** A versão disponível no momento do agendamento é a que será instalada. Se sair uma
  versão mais nova, a tela avisa; para instalá-la, cancele o agendamento e agende de novo. Se, na hora
  marcada, essa versão já estiver instalada (ou houver outra mais nova instalada), o agendamento é
  descartado sem atualizar nada.
- **Trocar ou cancelar.** Enquanto a atualização não começa, **"Trocar horário"** muda só o horário e
  mantém a versão, e **"Cancelar agendamento da atualização"** desfaz o agendamento. Depois que a
  atualização começa, o painel segue o acompanhamento de sempre, e não é mais possível cancelar.
  Qualquer pedido feito pelos outros botões da tela (**"Atualizar agora"**, **"Voltar para a versão
  anterior"** ou **"Forçar atualização"**) dispensa o agendamento, para que ele não reinstale depois
  uma versão que você acabou de deixar para trás.
- **Quem agendou.** Se a pessoa que agendou deixar de ser administradora da plataforma antes do
  horário, o agendamento é descartado e fica registrado na auditoria.
- **Quando algo atrasa.** A tela mostra o motivo quando o início é adiado (o servidor ainda não
  confirmou a execução dos serviços, não conseguiu comparar as versões, há outra atualização em
  andamento ou uma extensão está sendo preparada). Uma instalação personalizada não pode agendar:
  antes, ela precisa conciliar as alterações.
- **O que os usuários veem.** Todos os usuários de todas as organizações veem, ao entrar no sistema
  ou ao recarregar a página, um **"Aviso de manutenção"** com a frase "Atualização do sistema agendada
  para 18/12/2026 às 12:18 (BRT), com previsão de 15 a 30 minutos para retorno." O aviso aparece uma
  vez por sessão; quem já está usando o sistema quando o agendamento é criado vê só a faixa. A faixa
  no topo da tela, que cada pessoa pode fechar, permanece até a atualização terminar e informa quando
  ela está para começar e quando está em andamento. Nenhum dos dois mostra a versão nem quem agendou,
  e ambos somem em cerca de um minuto depois de um cancelamento. Quem está numa sessão de suporte vê
  só a faixa.

## O que fazer

Entre no seu servidor (o mesmo acesso SSH que você usou pra instalar), vá até a pasta
do projeto e rode:

```bash
bash hostgator-setup-kit/update.sh
```

Pronto. Pode deixar rodando — leva alguns minutos. No fim, você vê **`✓ Atualização
concluída — app no ar e saudável`**. Se ele disser que você **já está na versão mais
recente**, é porque não havia nada novo pra baixar; está tudo certo.

## O que o comando faz (por baixo)

1. Confere se há mesmo uma versão nova.
2. **Faz um backup do banco** — a rede de segurança, antes de tocar em qualquer coisa.
3. Baixa o código novo.
4. Atualiza o banco de dados (inclusive corrigindo sozinho conversas bagunçadas de
   versões antigas).
5. Baixa a versão nova do aplicativo e reinicia.
6. Confere se o CRM voltou no ar.

## Se você troca a imagem por conta própria

Vale para quem publica a imagem do CRM com Docker Swarm, Portainer, Kubernetes ou parecido, **sem
rodar o `update.sh`**. Se você atualiza pela tela ou pelo `update.sh`, pule esta parte: o banco já
é atualizado junto.

**Trocar só a imagem não atualiza o banco.** O sintoma: o app sobe, o `/api/v1/health` responde 200,
mas algumas telas dão **erro 500**, porque falta no banco uma coluna, tabela ou função que a versão
nova usa. Se você já está assim, os passos abaixo, com a versão que está no ar, são o conserto.

A cada versão, **antes de subir a imagem nova**:

1. **Baixe o `baseline.sql` da mesma versão da imagem.** A imagem `1.2.3` usa a tag `v1.2.3`. Troque
   `vX.Y.Z` pela sua:

   ```bash
   git clone --depth 1 --branch vX.Y.Z https://github.com/melgarafael/DeskcommCRM.git deskcomm-vX.Y.Z
   cd deskcomm-vX.Y.Z
   ```

2. **Informe a conexão do dono do banco:** a `SUPABASE_DB_ADMIN_URL`, se você a declarou; senão, a
   `SUPABASE_DB_URL`. Se o banco só é alcançável por uma rede do Docker, acrescente
   `--network <nome-da-rede>` logo depois de `docker run --rm` nos comandos seguintes.

   ```bash
   export DB_URL='postgresql://...'
   ```

3. **Faça o backup** e só siga se aparecer `backup ok`. O arquivo tem os dados dos seus clientes:
   guarde-o em lugar seguro.

   ```bash
   (umask 077; docker run --rm postgres:17-alpine pg_dump "$DB_URL" --no-owner --no-privileges > backup-antes.sql) && echo "backup ok"
   ```

4. **Pare o CRM** (`app`, `worker` e `scheduler`). Com ele no ar, o banco pode travar no meio e
   deixar uma regra de acesso de fora. Num Supabase próprio, pare também o `rest`, o `realtime` e o
   `studio`, e religue-os depois do passo 5.

5. **Re-aplique o banco:**

   ```bash
   docker run --rm postgres:17-alpine psql "$DB_URL" -c "create extension if not exists vector with schema public; create extension if not exists citext with schema public; create extension if not exists pg_trgm with schema public;"

   docker run --rm -v "$PWD/supabase/baseline.sql:/b.sql:ro" postgres:17-alpine psql "$DB_URL" -q -f /b.sql > baseline.log 2>&1 && echo "chegou ao fim"

   grep -iE 'ERROR|FATAL' baseline.log | grep -viE 'already exists|multiple primary keys|multiple default values|is already a member|already a partition'
   ```

   Deu certo quando aparece `chegou ao fim` **e** o último comando não mostra nada. Não acrescente
   `ON_ERROR_STOP`: num banco que já existe, os erros de "já existe" são esperados, e a opção pararia
   o arquivo antes das novidades. Se aparecer `deadlock detected` ou queda de conexão, rode o segundo
   comando de novo: re-aplicar é seguro. `must be owner` ou `permission denied` quer dizer que a
   conexão do passo 2 não é a do dono do banco. Outro erro: não suba a imagem nova, guarde o
   `baseline.log` e peça ajuda.

6. **Suba a imagem nova**, com todas as imagens do CRM que você usa na mesma versão.

## Coisas normais que você pode ver (não se assuste)

- **Um monte de linhas com "already exists" / "multiple primary keys"** durante a parte
  do banco: **é esperado e inofensivo** — são coisas que já existiam. O comando filtra
  esse ruído e, se estiver tudo certo, mostra **`✓ banco atualizado`**.
- Se o banco estiver ocupado com o CRM atendendo, o comando **aplica de novo sozinho** (até
  3 passadas) e mostra na tela o que precisou refazer. Isso é normal, e vale a partir da
  atualização seguinte à que instalar esta correção (quem executa a atualização é o
  instalador que já está no servidor).
- Se aparecer **`⚠ Apareceram avisos no banco que NÃO são os esperados`**, aí sim vale prestar
  atenção: o app provavelmente ainda funciona, mas guarde a mensagem. Quando o banco **NÃO
  termina limpo**, o **fim** da saída diz o que fazer, e a resposta depende da causa:
  - **banco ocupado ou fora de alcance:** repita a atualização num horário de pouco movimento,
    com o comando que a própria tela mostra
    (`bash hostgator-setup-kit/update.sh --to <versão> --force`);
  - **permissão** (`must be owner`, `permission denied`): repetir não resolve — a conexão do
    `.env` não é a dona do banco. Declare `SUPABASE_DB_ADMIN_URL` e repita;
  - **qualquer outra coisa:** guarde a mensagem e peça ajuda.
  O backup feito antes da atualização **não** volta por cima do banco em uso: o `restore.sh` só
  restaura num banco vazio (ver `hostgator-setup-kit/README.md`). Se precisar voltar o banco ao
  estado anterior, peça ajuda.

- **`(WAHA atualizado para devlikeapro/waha:latest-2026.11.1: …)`** (ou `noweb-arm-2026.11.1`
  em ARM64): a atualização trocou a versão do WhatsApp por QR Code que o próprio instalador
  tinha gravado no `.env`. É esperado. A 2026.10.1 conectava e enviava, mas parava de receber
  mensagens; a 2026.11.1 corrige isso. As sessões dos números ficam no mesmo volume; se algum
  número pedir o QR Code de novo, é só ler o QR na tela de Canais. Se você
  escolheu outra imagem do WAHA (WAHA Plus, ou uma versão fixada à mão), a atualização não mexe
  nela: confira com `grep '^WAHA_IMAGE=' .env` e, se for da 2026.10.1, troque pela 2026.11.1.

## Atualizar com cliente no ar

Com clientes usando o CRM, atualizar no dia em que a versão sai é o risco que mais vale reduzir: já
houve versão com defeito que deixou o sistema com erro na tela até a correção sair. O que segue
**reduz** o risco. Não o elimina.

### 1. Não atualize no dia em que a versão sai

**Recomendação: espere a versão completar 3 dias de publicada.** Não é garantia. O projeto publica
versão com muita frequência (veja a [página de versões](https://github.com/melgarafael/DeskcommCRM/releases)).
Num caso real, em novembro de 2026, a [v1.118.0](https://github.com/melgarafael/DeskcommCRM/releases/tag/v1.118.0)
saiu com defeito: o primeiro relato ([#4967](https://github.com/melgarafael/DeskcommCRM/issues/4967))
apareceu cerca de 5 horas depois da publicação, e a versão indicada na issue como correção, a
[v1.120.1](https://github.com/melgarafael/DeskcommCRM/releases/tag/v1.120.1), saiu cerca de 33 horas depois dela. Três dias cobre isso com
folga, mas é um caso só. O agendamento semanal por `crontab`, nas Dicas, instala a versão mais nova
sem esperar: com cliente no ar, prefira o passo abaixo.

### 2. Escolha a versão e atualize para ela

1. Na página de versões, pegue a mais nova que já tenha 3 dias. Leia as notas dela e das seguintes:
   procure **⚠️ Requer atenção** (algo a fazer antes) e se uma posterior corrige a que você escolheu.
2. Anote a versão que você tem hoje, para o caso de voltar: rode
   `bash hostgator-setup-kit/healthcheck.sh` e procure `"version"` no texto.
3. Atualize dizendo o destino. Troque `vX.Y.Z` pelo número escolhido, com o `v` na frente:

   ```bash
   bash hostgator-setup-kit/update.sh --to vX.Y.Z
   ```

No fim você vê `✓ Atualização concluída — app no ar e saudável`. Sem `--to`, o script instala a
última versão publicada, na hora. Número que não existe: ele diz `Não conheço a versão` e não mexe
em nada. Número mais antigo que o instalado: ele recusa e mostra o comando com `--force`.

### 3. Antes de atualizar

O kit já faz sozinho: confere espaço em disco e se as imagens da versão existem (se não, recusa e
nada é parado); faz **backup** do banco e das sessões do WhatsApp em `backups/`, antes de mexer em
qualquer coisa (se falhar, a atualização pela tela para e o terminal pergunta se você segue sem
backup); e baixa a versão nova com o CRM no ar, parando-o só para o banco — nesse intervalo, quem
abre o sistema vê um aviso de manutenção.

À mão, vale: **escolher um horário sem atendimento** (pelo terminal o `update.sh` não espera ninguém
sair; a espera por janela e por ociosidade, descrita no começo deste guia, é só da tela) e copiar o
backup mais recente para fora da VPS — o kit não faz essa cópia.

### 4. Depois: cinco minutos de conferência

1. **O app responde.** Entre no CRM e rode `bash hostgator-setup-kit/healthcheck.sh`: procure
   `✓ app saudável (status geral: healthy)`. `degraded` é algum serviço fora, como o WhatsApp.
2. **O WhatsApp segue conectado.** Veja a tela **Canais**; se um número pedir o QR Code, leia-o.
3. **Uma conversa de teste é atendida.** Mande uma mensagem do seu celular ao número conectado e
   veja o agente responder, dentro do horário de resposta do canal (fora dele, o atendimento adia
   a resposta de propósito).

### 5. Se quebrar

**Sozinho, só se o app cair.** Se ele não sobe no fim da atualização, o script devolve a versão
anterior. E, por 2 horas depois, o servidor confere o app a cada 5 minutos: fora do ar em duas
conferências seguidas, ele volta sozinho (o `healthcheck.sh` diz se esse agente está ligado). App
que abre mas atende errado — conversa sem resposta, tela com erro — não aciona nada: para isso
existem os cinco minutos acima.

**À mão**, trocando `vX.Y.Z` pela versão que você anotou no passo 2:

```bash
bash hostgator-setup-kit/update.sh --to vX.Y.Z --force
```

O `--force` autoriza voltar no tempo; ele faz backup antes, como numa atualização. A volta troca a
versão do aplicativo, mas **não desfaz o que a atualização mudou no banco**, e o `restore.sh` não
serve para isso: só restaura num banco **vazio**, nunca por cima do que está em uso. Se precisar do
banco como estava, peça ajuda antes de tentar.

### 6. Pela tela ou pelo terminal

- **Pela tela** instala a versão mais nova publicada, no clique ou no horário agendado; não deixa
  escolher outra, e **Voltar para a versão anterior** só volta para a versão de onde você veio.
- **Pelo terminal** é o único jeito de escolher a versão (`--to`) e de voltar para outra que não seja
  a anterior imediata. Backup e volta automática valem nos dois: a tela executa o mesmo `update.sh`.

## Dicas

- **Quando rodar?** Sempre que avisarem que saiu versão nova (com cliente usando o
  sistema, leia antes "Atualizar com cliente no ar"). Rodar sem ter novidade não
  faz mal — o comando só diz "já está na última" e sai.
- **Automático (opcional):** dá pra agendar pra toda semana. Rode `crontab -e` e adicione
  (troque o caminho pela pasta do seu projeto):
  ```
  0 4 * * 0  cd /caminho/do/deskcommcrm && bash hostgator-setup-kit/update.sh
  ```
  Isso atualiza todo domingo às 4h da manhã, já com backup automático.
- **Deu algo estranho?** Rode `bash hostgator-setup-kit/healthcheck.sh` pra ver o estado
  de tudo de uma vez.
