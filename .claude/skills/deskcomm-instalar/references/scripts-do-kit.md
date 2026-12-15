# Os scripts do kit — o que cada um faz, quando usar e o que imprime

Todos vivem em `hostgator-setup-kit/` e rodam **de dentro da VPS**, a partir da pasta do clone
(`cd deskcommcrm`). Use-os em vez de reimplementar: cada um carrega correções de instalação real.

| script | quando a pessoa diz | o que faz | como ler a saída |
|---|---|---|---|
| `install.sh` | "instala", "troca a configuração", "coloquei um dado errado" | instala do zero **ou** re-roda sobre o que existe (idempotente): retoma respostas, corrige pelo número da conferência, re-aplica o schema, sobe tudo | termina em "Instalação concluída!" com a pendência de e-mails (se sem token). `--yes` = sem perguntas, exige `.env` preenchido — a chave de IA pode ficar vazia |
| `healthcheck.sh` | "está tudo no ar?", "o site caiu?" | lista os contêineres, chama `/api/v1/health` **de dentro** do contêiner do app, confere o cron do agente e o log dele | `✓ app saudável (status geral: healthy)` **só** com o status GERAL `healthy`; `degraded` sai em amarelo e `unhealthy` em vermelho (o JSON acima diz qual check caiu). Sai **0 só** quando está saudável: serve de alarme para cron/monitor |
| `diagnostico.sh` | "o agente parou de melhorar", "a versão está solta", "atualizei e nada mudou" | **só lê** (nada de escrever, puxar ou reiniciar): diz se a instalação foi afetada pelo worker que nunca era atualizado. Roda até avulso: `curl -fsSL https://raw.githubusercontent.com/melgarafael/DeskcommCRM/main/hostgator-setup-kit/diagnostico.sh \| bash` | código de saída 1 = afetada; explica o conserto |
| `update.sh` | "atualiza", "tem versão nova?" | confere se há versão nova (senão sai na hora), **faz backup antes**, puxa o código, **baixa as imagens da tag com o CRM ainda no ar**, só então para o CRM, re-aplica o `baseline.sql` (idempotente e auto-curativo; muitos "já existe" são esperados), sobe a versão nova e confere a saúde | código 3 = recusou **com o CRM no ar, na versão de antes** (ex.: sem internet para confirmar o que é mais novo, a versão pedida é anterior, ou a imagem do app não desceu com o registro fora — aí o código volta para a versão anterior sozinho). `--force` volta no tempo de propósito, e na MESMA versão refaz a atualização inteira — é a saída que o próprio script mostra quando o banco não termina limpo; `--to <tag>` fixa uma versão; `--skip-backup` não recomendado. Erro de disputa ou conexão no banco é re-aplicado sozinho, até 3 passadas (a partir da atualização seguinte à que instalar essa correção); banco que não termina limpo é explicado no FIM da saída, com o que fazer por causa |
| `backup.sh` | "faz backup", "antes de mexer" | dump do banco pela conexão de schema (o app usa uma role menor e o dump sairia parcial) + snapshot do volume do WhatsApp; guarda 14 | `backups/db-<data>.sql.gz` e `backups/waha-<data>.tgz` **na própria VPS** |
| `restore.sh <arquivo>` | "restaura o backup" | restaura o dump **só num banco vazio** (num banco com as tabelas do sistema, para sem alterar nada); pede para digitar `RESTAURAR` | restaura **só o banco**: se o volume do WhatsApp se perdeu, é parear de novo por QR (ou restaurar o `.tgz` à mão) |
| `reset-password.sh <email>` | "esqueci a senha", "me tranquei fora" | redefine a senha pela admin API do Supabase | pede a senha nova no terminal, sem ecoar |
| `reset-mfa.sh <email>` | "perdi o celular do autenticador" | apaga os fatores de verificação em duas etapas do usuário | no próximo login a pessoa entra só com a senha (a verificação é opcional; o comentário do script ainda diz "forçado para admin" — regra antiga) |
| `marca-emails.sh` | "os e-mails estão em inglês", "o link de recuperar senha vem quebrado" | sobe os e-mails de acesso (criar conta, recuperar senha) com a marca e, na nuvem, configura Site URL / Redirect URLs | depende da topologia. Supabase na nuvem (`*.supabase.co`): precisa de `export SUPABASE_ACCESS_TOKEN=sbp_...` no ambiente; sem token instrui e sai com 0. Single-server (`SINGLE_SERVER=1`): não pede token — confere os moldes no GoTrue da VPS (`✓`) ou manda rodar o `update.sh`. Supabase próprio fora do kit: não pede token — ensina as env `GOTRUE_MAILER_TEMPLATES_*`. `--render-em /tmp/x` só renderiza |
| `supabase-provision.sh "Nome" [região]` | "cria o banco pra mim" | cria o projeto Supabase pela Management API, espera ficar saudável, descobre o pooler testando conexão | imprime as 4 linhas `CHAVE='valor'` para o `.env`; o instalador chama sozinho quando há token e credenciais vazias |
| `comecar.sh` | "ainda não tenho servidor", "que plano contrato?" | roda **no computador da pessoa**: nomeia o plano, abre o link de parceria, devolve o comando de instalação. Roda de qualquer pasta, sem clone: `curl -fsSL https://raw.githubusercontent.com/melgarafael/DeskcommCRM/main/hostgator-setup-kit/comecar.sh \| bash` | não instala nada |
| `agent.sh` | (ninguém chama à mão) | o agente de atualização pela tela; roda por cron a cada 5 minutos | erros ficam em `.update-agent.log` na pasta do clone |

## Compose: os dois arquivos quando há proxy da hospedagem

Numa VPS com Traefik/Nginx próprio (`REVERSE_PROXY=traefik` no `.env`), **todo** `up -d` leva os
dois arquivos — senão o contêiner sobe sem as etiquetas de roteamento e o domínio inteiro responde
404 com tudo "healthy":

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.traefik.yml --env-file .env up -d app
```

Atrás de NAT (`REVERSE_PROXY=cloudflared`), o override é o
`docker-compose.cloudflared.yml` — ele desliga o Caddy e sobe o `cloudflared`, que publica
por `app:3000`:

```bash
docker compose -f docker-compose.prod.yml -f docker-compose.cloudflared.yml --env-file .env up -d
```

O `dc()`/`dc_files()` do kit já escolhem o overlay certo por `REVERSE_PROXY`, então os
scripts (`install.sh`, `update.sh`, `healthcheck.sh`) fazem isso sozinhos.

## Validar um valor sem instalar

O instalador expõe seus validadores como biblioteca — útil para conferir uma connection string ou
uma chave antes de gravar:

```bash
INSTALL_SH_LIB=1 . hostgator-setup-kit/install.sh
v_db_url 'postgresql://postgres.xxx:senha@aws-1-sa-east-1.pooler.supabase.com:5432/postgres' && echo ok
```
