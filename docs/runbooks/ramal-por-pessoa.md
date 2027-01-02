# Ramal por pessoa: usar o CRM como telefone do PABX

Cada pessoa cadastra o ramal que já tem no PABX da empresa e passa a atender e ligar pelo CRM.

```
navegador ──WebSocket /ramal/ws──▶ Asterisk do CRM ──registro SIP do ramal──▶ PABX da empresa
          ──áudio WebRTC (UDP)───▶
```

## Ligar

1. **Telefonia no ar.** Perfil `telefonia` em `COMPOSE_PROFILES`, com `asterisk/pjsip.conf` e
   `asterisk/ari.conf` preenchidos (modelos `.example`).
2. **`ARI_URL`, `ARI_USERNAME` e `ARI_PASSWORD`** no `.env`: o app usa para saber se o Asterisk
   responde. Sem resposta, "Meu ramal" não aparece.
3. **Leitura da situação dos ramais.** Copie `asterisk/manager-ramais.conf.example` para
   `asterisk/local.d/manager-ramais.conf`, com o mesmo usuário e senha do `ari.conf`. Sem isto
   nenhum ramal sobe: é por aqui que o CRM sabe que uma senha foi recusada e para de repeti-la.
4. **Endereço público do áudio.** Copie `asterisk/rtp-ramais.conf.example` para
   `asterisk/local.d/rtp-ramais.conf` e preencha.
5. **Portas.** `10000-10200/udp` abertas para onde as pessoas usam o CRM. Se um firewall libera
   só o IP do PABX, a ligação conecta e ninguém ouve nada.
6. **Recrie o `asterisk`** para ler os arquivos novos.
7. No CRM: **Administração › Sistema › Ramal por pessoa** (ou só para uma empresa, em
   Organizações). Depois **Configurações › Trunk SIP**: endereço e porta do PABX, e os ramais.
   O endereço vale para os ramais mesmo com o tronco desligado em "Ativo": essa chave só decide
   por onde saem as ligações feitas pela IA. As recebidas vêm do `pjsip.conf` do Asterisk.

## Proxy

O navegador conecta em `wss://SEU_DOMINIO/ramal/ws`, que o proxy leva a `asterisk:8088/ws`. O
`Caddyfile` já faz isso. Em outro proxy, publique **só esse caminho exato**: na mesma porta 8088
mora a ARI, que controla todas as ligações. No Traefik:

```
traefik.http.routers.ramal.rule=Host(`crm.example.com`) && Path(`/ramal/ws`)
traefik.http.routers.ramal.middlewares=ramal-ws,ramal-sem-cookie
traefik.http.middlewares.ramal-ws.replacepath.path=/ws
traefik.http.middlewares.ramal-sem-cookie.headers.customrequestheaders.Cookie=
traefik.http.services.ramal.loadbalancer.server.port=8088
```

Para outro endereço, `VOIP_RAMAL_WS_URL=wss://...` no app.

## Como as empresas ficam separadas

- **Banco:** `voip_ramais` tem `organization_id` e só aceita pessoa daquela empresa (chave
  estrangeira do par). O número do ramal é único por empresa, não na instalação.
- **Asterisk:** os objetos levam o id da linha (`ramal-<id>`, `web-<id>`), nunca o número.
- **Ligação:** a empresa sai da linha do ramal, nunca do número discado nem do navegador.
- **Navegador:** recebe uma senha que só vale para aquele ramal no nosso Asterisk. A senha do
  PABX fica cifrada e não sai do servidor.

## Quem atende cada ramal

| Opção | O que acontece |
|---|---|
| Só a pessoa | Toca no CRM dela. Com o CRM fechado o ramal sai do PABX, que segue a regra dele |
| A pessoa primeiro, depois a IA | Toca 15 s; sem resposta, recusa ou CRM fechado, a IA assume |
| A IA primeiro, depois a pessoa | Triagem: a IA pergunta o que as instruções do agente mandam e passa a ligação. Se a pessoa não atende em 15 s ou está sem o CRM aberto, a IA continua com o cliente; a ligação fica como perdida, com a conversa na transcrição |
| Só a IA | A IA atende do começo ao fim e não passa a ligação |

Com a IA em qualquer posição, o ramal fica registrado no PABX o tempo todo. Em "Só a pessoa", ele entra
quando ela abre o CRM e sai cerca de 30 segundos depois que ela fecha (até 2 minutos a mais se o
computador perder a rede). As perguntas da triagem, quando passar e o que
dizer se ninguém atende vêm das instruções do agente de voz; o editor dele traz modelos prontos.

A IA usa o agente de voz escolhido no ramal, ou o padrão da empresa. Quem já trata a falta de resposta
no PABX (desvio, caixa postal) precisa de um tempo maior que 15 s lá, senão ele tira a ligação antes.

## Quando não funciona

| Sintoma | Causa provável |
|---|---|
| "Meu ramal" não aparece | Recurso desligado, ou o app não alcança `ARI_URL` |
| "Conectando ao PABX…" não muda | `voice-agent` fora do ar, ou falta `local.d/manager-ramais.conf` |
| "O PABX recusou o usuário ou a senha" | O CRM tentou uma vez e parou. Corrija e salve |
| "O PABX não respondeu" | Endereço, porta, firewall, ou o PABX bloqueou o IP do servidor |
| Telefone "Sem conexão com a telefonia" | O proxy não leva `/ramal/ws` ao Asterisk |
| "Sem conexão com a telefonia" só para algumas pessoas | O proxy repassa os cookies: o Asterisk recusa cabeçalho acima de ~4096 caracteres com 400. Retire o `Cookie` nesse caminho |
| Telefone verde, mas a ligação não toca | Contêiner do Asterisk sem `hostname: asterisk` (nome começando com número) |
| "Fora do PABX" | Normal em "Só a pessoa" com o CRM dela fechado |
| Conecta e ninguém ouve | Portas UDP fechadas, ou falta `local.d/rtp-ramais.conf` |

Reiniciar o Asterisk apaga os ramais da memória dele; o `voice-agent` os recria em segundos.
Ligação em andamento cai.
