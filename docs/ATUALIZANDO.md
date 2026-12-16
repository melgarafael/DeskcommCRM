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

## Dicas

- **Quando rodar?** Sempre que avisarem que saiu versão nova. Rodar sem ter novidade não
  faz mal — o comando só diz "já está na última" e sai.
- **Automático (opcional):** dá pra agendar pra toda semana. Rode `crontab -e` e adicione
  (troque o caminho pela pasta do seu projeto):
  ```
  0 4 * * 0  cd /caminho/do/deskcommcrm && bash hostgator-setup-kit/update.sh
  ```
  Isso atualiza todo domingo às 4h da manhã, já com backup automático.
- **Deu algo estranho?** Rode `bash hostgator-setup-kit/healthcheck.sh` pra ver o estado
  de tudo de uma vez.
