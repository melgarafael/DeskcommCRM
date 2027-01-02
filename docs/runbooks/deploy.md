# Runbook — Deploy em produção (VPS)

O caminho normal de deploy **não constrói nada na VPS**: o CI publica a imagem no
GHCR e a VPS só puxa. Construir localmente é exceção de emergência, e tem custo —
está documentado no fim.

---

## 1. O comando

```bash
cd /var/www/crm
docker compose -f docker-compose.prod.yml -f docker-compose.traefik.yml --env-file .env up -d app
```

> **Com os trabalhadores de IA ligados, são TRÊS.** Se `TRABALHADORES_PROGRAMAS` está
> preenchido no `.env`, todo `up -d` deste documento leva também
> `-f docker-compose.trabalhadores.yml`, depois dos outros. Sem ele o `app` é recriado fora da
> rede dos trabalhadores, e eles param de falar com o CRM sem aviso. A lista exata desta
> instalação sai de `cd /var/www/crm && bash -c 'source hostgator-setup-kit/_common.sh; enter_project; dc_files'`.

### Os DOIS `-f` são obrigatórios. Sempre.

Esta é a pegadinha que já derrubou o site inteiro em produção (2026-08-05).

A VPS (Hostinger) vem com um **Traefik próprio** ocupando as portas 80/443.
`docker-compose.traefik.yml` é o ÚNICO lugar que:

- coloca no contêiner `app` as labels de roteamento
  (`traefik.http.routers.<projeto>.rule=Host(...)`, com o nome do projeto do
  compose, ou `TRAEFIK_ROTA` se estiver no `.env`);
- associa o contêiner à rede que o Traefik enxerga (`TRAEFIK_DOCKER_NETWORK`);
- desliga o `caddy` do compose base por profile (senão dois processos brigam
  pela mesma porta).

Rodar só com `-f docker-compose.prod.yml` recria o contêiner **sem labels
nenhuma**. O Traefik deixa de enxergá-lo e o domínio inteiro passa a responder
`404 page not found` — não é erro do Next, é o 404 genérico do Traefik. A app
está no ar, saudável, e inalcançável.

**Atrás do proxy do Coolify o mesmo defeito tem outra cara:** no `https` o domínio
responde **`503`** com o corpo `no available server` (é a rota "catchall" do
Coolify), e no `http`, `404`. Medido em 07/10/2026
([`evidence/2026-10-07-coolify-consumo/`](../../evidence/2026-10-07-coolify-consumo/README.md),
`21b-coolify-503-catchall.txt` traz os códigos, `47-g3-remocao.txt` o corpo); quem procura só o `404` conclui que o roteamento
está bom.

---

## 2. Verificação pós-deploy (não pule)

`healthy` no `docker ps` **não prova que o site está acessível** — o healthcheck
é um probe TCP interno e passa mesmo com o roteamento quebrado. Verifique as
duas coisas:

```bash
# 1) as labels do Traefik existem?
#    O nome do contêiner é <pasta-do-projeto>-app-1, então pergunte ao compose
#    em vez de chutar. Aqui um -f só basta: o `ps -q` resolve pelo nome do
#    projeto + serviço, não pelo conteúdo do arquivo (medido: com um -f ou com
#    os dois, devolve o MESMO contêiner). Quem precisa dos dois é o `up -d`.
docker inspect "$(docker compose -f docker-compose.prod.yml ps -q app)" \
  --format '{{.Config.Labels}}' | grep -o 'traefik.enable:[^ ]*'
# esperado: traefik.enable:true   (vazio = roteamento quebrado)

# 2) o domínio responde?
curl -s -o /dev/null -w "%{http_code}\n" https://<DOMAIN>/
# esperado: 200 (a página inicial pública; 307 para quem já tem sessão)
# 404      = labels perdidas, refaça o deploy com os dois -f
#            (atrás do Coolify: 503 "no available server"; lá são TRÊS -f, ver docs/saas/coolify.md)
curl -s -o /dev/null -w '%{http_code}\n' https://<DOMAIN>/app
# esperado: 307 (para /login) — o sinal de que quem responde é o app, e não
#           outra coisa no domínio que também daria 200 em /
```

---

## 3. Fluxo completo (do código à produção)

```
commit → push → PR → merge na main → CI publica imagem → VPS puxa
```

1. **Commit + push** numa branch de feature. Trabalho que fica só no disco da
   VPS não existe: o CI não o vê, some se a VPS for reconstruída, e é invisível
   pra qualquer outra pessoa.
2. **PR e merge na `main`.** `publish-image.yml` dispara em push na `main` (ou
   tag `v*`) e publica **quatro** imagens — `deskcommcrm`, `deskcomm-worker`,
   `deskcomm-scheduler` e `deskcomm-voice-agent` — sempre na mesma versão. O build pesado roda nos
   runners do GitHub, nunca na VPS do usuário.
3. **Deploy na VPS.** Numa instalação real isto é `bash hostgator-setup-kit/update.sh`,
   não um `up -d` na mão: ele puxa a tag publicada, re-aplica o `baseline.sql`,
   faz backup antes e grava as quatro imagens no `.env`.

Para uma instalação nova em Oracle Ampere A1/Ubuntu (`linux/arm64`), siga
[`oracle-arm64.md`](oracle-arm64.md). O workflow publica os índices AMD64/ARM64;
numa VPS ARM64 o `install.sh` e o `update.sh` conferem a plataforma da release
numérica e a WAHA efetiva **antes** dos efeitos persistentes (em AMD64 o caminho
segue o de antes). O modo single-server também
verifica cada imagem da ref fixada do Supabase. Push na branch ou atualização
do GitHub **não atualiza a VPS automaticamente**: a atualização é explícita.

### Primeiro upgrade de uma instalação com kit antigo (ARM64)

Um `update.sh` antigo pode sincronizar o Supabase e gravar cron **antes** de
baixar o kit novo. Para a primeira transição, faça a sonda somente-leitura a
partir de um clone separado da **mesma origem/fork** e da **mesma versão
numérica** que será instalada. Substitua `vX.Y.Z` pela release publicada e
`/var/www/crm` pela pasta real da instalação; não use `stable` ou `latest`:

```bash
CHECK_DIR="$(mktemp -d)"
git clone --depth 1 --branch vX.Y.Z https://github.com/melgarafael/DeskcommCRM.git "$CHECK_DIR"
bash "$CHECK_DIR/hostgator-setup-kit/preflight-upgrade.sh" \
  --installation /var/www/crm --to vX.Y.Z
cd /var/www/crm
bash hostgator-setup-kit/update.sh --to vX.Y.Z
```

Se a sonda falhar, **não rode** o updater antigo. Ela confere as quatro imagens
do CRM e a `WAHA_IMAGE` efetiva para a arquitetura da VPS sem alterar `.env`,
volumes, contêineres ou banco. Uma WAHA personalizada/Plus incompatível precisa
de uma imagem apropriada escolhida pelo operador; o kit não a substitui. Depois
da primeira transição, o `update.sh` novo faz esse pré-voo antes de backup,
checkout e da atualização do Supabase (o cron do agente e o modo de cadastro do
GoTrue seguem antes da decisão de versão, como sempre). O backup do updater continua necessário;
uma sonda verde não equivale a backup nem garante rollback automático do banco.

> **`latest` não é a última release.** Ele é publicado a partir da branch default, então
> segue o **topo da `main`** — código ainda não lançado. Quem quer a última release usa
> `stable`; quem opera um cliente usa o número da versão. Ver
> [`../doctrine/packaging.md`](../doctrine/packaging.md).

---

## 4. Exceção: imagem construída na VPS

Só quando é preciso validar algo em produção **antes** de a imagem oficial
existir (ex.: CI ainda rodando e um bug bloqueando o usuário).

```bash
APP_IMAGE=deskcomm-app:local docker compose \
  -f docker-compose.prod.yml -f docker-compose.build.yml --env-file .env build app

APP_IMAGE=deskcomm-app:local APP_PULL_POLICY=never docker compose \
  -f docker-compose.prod.yml -f docker-compose.traefik.yml --env-file .env up -d app
```

O `docker-compose.build.yml` também cobre `worker` e `scheduler` — troque
`app` pelo serviço que você precisa construir. Eles têm `build:` no próprio
compose de produção (é o escape que faz a instalação sobreviver a um registry
fora do ar), mas é o override que traz o `pull_policy: never`; sem ele o
`up -d` volta a buscar a imagem publicada.

**Isto é dívida, não um caminho paralelo.** A imagem existe só no disco daquela
VPS: não está no registry, não está no git, e qualquer `docker compose up -d`
sem `APP_PULL_POLICY=never` a substitui pela do GHCR — silenciosamente, sem erro
nenhum, revertendo o que você acabou de subir.

Requisitos: >= 4 GB de RAM **ou** swap (medido: ~4min num VPS de 3.8 GB com 4 GB
de swap) — e isto é o requisito **deste caminho de exceção**, não da operação
normal. A régua de operação é outra, e não mudou. Ela tem três parcelas, e **duas
são medidas e uma é herdada** — a distinção importa porque a herdada é a que
costuma ser citada como se fosse nossa:

| parcela                                                      | estado                                                   | como conferir                                                          |
| ------------------------------------------------------------ | -------------------------------------------------------- | ---------------------------------------------------------------------- |
| 7 contêineres                                                | **medido**                                               | `docker compose -f docker-compose.prod.yml config --services \| wc -l` |
| `mem_limit` somando 2560m (app 768 + worker 512 + waha 1280) | **medido**                                               | `grep -n 'mem_limit' docker-compose.prod.yml`                          |
| ~150 MB por número de WhatsApp                               | **herdado do upstream WAHA**, nunca medido neste projeto | `docker stats --no-stream` na sua VPS                                  |

O terceiro número vem de `docs/research/reference-synthesis.md` (síntese do curso
WAHA, 2026-05), não de uma medição nossa — e circula em sete documentos que se
citam entre si. Uma medição pontual na produção do projeto (2026-08-14, **uma**
sessão pareada, VPS compartilhada com outras stacks) deu **304,5 MiB no contêiner
`waha` inteiro**, contra o `mem_limit` de 1280 MiB. Um ponto não decompõe baseline
e sessão: para isso seriam necessários dois números pareados, e não é ensaio que
se faça numa instalação viva.

**Nada disso mexe no tier recomendado.** A régua que sustenta os 4 GB é a soma da
stack em operação, não o WAHA isolado — e a folga existe justamente porque a
parcela por sessão não é conhecida com precisão.

Ao terminar, feche o ciclo — merge na `main` e volte a VPS pra imagem oficial.

---

## Trocar o domínio sem derrubar o anterior (Traefik)

Webhook de canal e de cobrança guarda o endereço completo no provedor, e e-mail já enviado também. Por
isso o domínio antigo não pode parar no dia da troca. Com `docker-compose.traefik.yml`:

1. aponte o DNS do domínio novo para a VPS (registro A, sem proxy da CDN durante a emissão do
   certificado) e confirme que ele resolve;
2. no `.env`, passe o domínio atual para `DOMAIN_ANTERIOR` e ponha o novo em `DOMAIN`,
   `NEXT_PUBLIC_APP_URL` e `NEXT_PUBLIC_ADMIN_URL`;
3. no Supabase Auth, ponha o novo em Site URL e deixe **os dois** nos redirects;
4. recrie `app`, `worker` e `scheduler` com os dois arquivos de compose.

O domínio anterior segue atendendo `/api/…` (menos o webhook global do WAHA, que continua fechado) e
manda as páginas ao novo com o mesmo caminho. Confira: página do anterior responde `307` ou `302` para o
novo, e `/api/v1/health` do anterior responde `200`. Quem estava logado entra de novo, e o app instalado
no celular precisa ser reinstalado: os dois pertencem ao endereço.

## 5. Atrás de NAT — Cloudflare Tunnel

Quando a VPS está atrás de NAT (ou de CGNAT, ou numa rede que proíbe entrada), **nada
publica 80/443** e o Caddy nunca obtém certificado Let's Encrypt. A saída é o Cloudflare
Tunnel: o contêiner `cloudflared` abre uma conexão de saída para a borda da Cloudflare, e
é ela que atende o domínio. Nenhuma porta de entrada é necessária.

O comando leva o override do túnel (o Caddy fica desligado por profile):

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.cloudflared.yml --env-file .env up -d
```

O kit faz isso sozinho quando o `.env` diz `REVERSE_PROXY=cloudflared` — inclusive no
`update.sh`. A configuração do túnel **não mora no repo**: é administrada no painel
(Zero Trust > Networks > Tunnels). O `.env` guarda só o token:

```env
REVERSE_PROXY=cloudflared
CLOUDFLARE_TUNNEL_TOKEN=<token do túnel>
```

Passos no painel:

1. crie o túnel e copie o token para `CLOUDFLARE_TUNNEL_TOKEN`;
2. em **Public Hostnames**, aponte o domínio para o serviço `http://app:3000` (nome
   `app`, **não** `https` e **não** o IP do host — o TLS termina na Cloudflare);
3. aponte `DOMAIN`, `NEXT_PUBLIC_APP_URL` e `NEXT_PUBLIC_ADMIN_URL` para esse mesmo
   hostname (`https://…`) e liste-o nos redirects do Supabase Auth;
4. (opcional) bloqueie `/api/v1/webhooks/waha` também no WAF (`Security > WAF > Custom
rules`). Neste modo o 403 que o Caddy dava não existe; quem recusa o que chega pela borda
   é o próprio app — ver `docs/threat-model.md` §1.1.

Notas:

- **Single-server (Supabase self-hosted) não é suportado.** O instalador recusa
  `REVERSE_PROXY=cloudflared` nesse modo: as APIs do Supabase dependem do Caddy.
- A borda da Cloudflare corta HTTP acima de ~100s (504/524). O webhook do WAHA é interno e
  não passa pelo túnel.
- **Túnel "degraded" com menos de 4 ligações, e o log cheio de `failed to dial to edge with
  quic`:** o provedor da VPS descarta UDP de saída (porta 7844). O `cloudflared` tenta QUIC
  primeiro e só depois cai para `http2`, e em cada ligação que cai fica minutos sem
  reserva. Para confirmar, veja por qual protocolo as ligações registraram:
  `docker compose -f docker-compose.prod.yml -f docker-compose.cloudflared.yml --env-file .env
logs cloudflared | grep -oE "protocol=[a-z0-9]+" | sort | uniq -c`. Se só aparece `http2`,
  ponha `CLOUDFLARED_PROTOCOL=http2` no `.env` e recrie o túnel (`… up -d cloudflared`).
  Ausente, vale `auto` (o padrão do `cloudflared`). **O valor vai em minúsculas e só aceita
  `auto`, `http2` ou `quic`:** qualquer outro (`HTTP2`, `h2`) faz o `cloudflared` sair e
  reiniciar em loop, e o domínio fica fora do ar. Depois de mudar, confirme que as ligações
  novas vêm com `protocol=http2` e que o `failed to dial ... quic` sumiu do log.
- Verificação: `docker compose -f docker-compose.prod.yml -f docker-compose.cloudflared.yml
--env-file .env config --services` deve listar `cloudflared` e **não** listar `caddy`.

## Recuperar uma tentativa pela tela

O botão de força só é oferecido depois de uma falha quando o agente em execução
anuncia suporte e confirma uma instalação oficial recente. Ele registra um pedido
restrito, não um comando do navegador. A intenção chega ao próximo heartbeat e
faz o kit reaplicar a versão derivada da tentativa, inclusive quando a tag já está
no disco, com backup e conferências preservados.

A confirmação de versão não equivale a uma chamada de voz comprovada. O
healthcheck da voz mede apenas o listener AudioSocket interno. Contêiner antigo
sem essa definição precisa receber a imagem publicada nova pelo caminho normal
de atualização; ele não ganha saúde por mudar apenas o monitor. Quem já usa voz
preserva o perfil `telefonia`; instalações sem voz não o ativam para satisfazer a
confirmação. Ausência, divergência ou personalização mantêm a explicação e pedem
conferência, sem prometer uma execução que o host vai recusar.

O fluxo e os limites de prova estão em
[`forca-atualizacao-host.md`](../testing/forca-atualizacao-host.md).
