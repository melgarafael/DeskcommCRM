# Canal FZAP — contrato de integração

**Data:** 23/12/2026. **Escopo:** primeira entrega do provedor `fzap` no seam de canais
(API nativa, QR e webhook), paridade operacional com o WAHA em mensagens 1:1.

> **Estado da medição ao vivo:** **BLOQUEADA** (Task 12 sem instância FZAP real nem
> credenciais). Nada neste documento foi medido contra um servidor FZAP real. Onde a
> coluna ou o item depender de amostra real, o texto diz `PENDENTE DE MEDIÇÃO` e não
> declara o canal pronto. O contrato da coluna “Confirmado no OpenAPI/docs” é apenas
> **documental**; o desenho aprovado está na spec de 23/12/2026 do canal FZAP.

## Escopo v1

- `fzap` é um `ChannelProvider` de mensagem, selecionável em Conexões e classificado
  como provider de telefone.
- Conexão em dois modos:
  - **gerenciado pela instalação**: `FZAP_BASE_URL` + `FZAP_ADMIN_TOKEN` opcionais no
    ambiente; o Deskcomm cria a instância com `POST /admin/users` e opera com o token
    dela;
  - **manual**: o operador informa URL base e token da instância que já existe.
- Ciclo de vida: conectar, exibir QR, consultar status, reconectar e desconectar com
  limpeza do que foi criado por nós.
- Mensagens 1:1:
  - entrada: texto, imagem, áudio, vídeo, documento, legenda, mídia recebida,
    recibo/ack e reação;
  - saída: texto, imagem, áudio/nota de voz, documento e vídeo; reação e marcar como
    lido por ids.
- Saúde: sonda de status alimenta `checkHealth`, o cron de saúde e o aviso de número.
- Isolamento: credenciais por sessão, RLS, organização sempre da sessão, auditoria,
  validação Zod e falha fechada quando faltar credencial/segredo.
- Documentação e guias internos corretos: um registro único do que foi **confirmado**
  na documentação/OpenAPI do FZAP, do que é **conflito** e do que foi **medido ao vivo**,
  sem transformar suposição em contrato.

## Não-objetivos (primeira entrega)

- Grupos, listas de transmissão, newsletters, catálogo, botões, listas, templates,
  enquetes, status, figurinhas, nota de vídeo, edição/apagar mensagem, agenda de
  contatos e etiquetas do aparelho.
- Campanha com transmissão pelo provedor (`transmissao: false`).
- Provedor padrão ou migração automática de sessões WAHA.
- Instalar, atualizar ou reiniciar o servidor FZAP; o Deskcomm só fala com a API.
- Alterar a documentação pública/upstream do FZAP. A revisão é do nosso contrato técnico
  e dos nossos guias.

## Matriz de endpoints

`Confirmado no OpenAPI/docs` significa **somente documentado** (OpenAPI/documentação
do FZAP); não é prova de comportamento. `Medido ao vivo` só recebe resposta real com
amostra redigida.

| Endpoint | Confirmado no OpenAPI/docs | Conflito | Medido ao vivo |
|---|---|---|---|
| `POST /admin/users` | `CreateUser` exige `name` e `token` (o token pode ser gerado por nós), aceita `expiration` etc.; resposta `201` com `data.id`; token de admin no header `Authorization`. Esse `id` é o `fzap_instance_id`. | Nenhum conflito documental específico; a forma exata de resposta/erros ainda não foi vista. | `PENDENTE DE MEDIÇÃO — status, corpo e erros reais do 201; a sonda v1 só consulta GET /admin/users.` |
| `POST /session/connect` | Corpo `Connect`, sem campos obrigatórios; `{"immediate": true}` inicia o websocket. Resposta pode trazer `connected: true, loggedIn: false` (aguardando QR/pareamento). | Comportamento em instância já pareada não está confirmado; o código de reconexão trata `409`/“already connected” como inferência de melhor esforço. | `PENDENTE DE MEDIÇÃO — resposta em instância já pareada (devolve loggedIn:true imediatamente?), códigos reais e efeito na sessão.` |
| `GET /session/status` | Devolve `data.connected`, `data.loggedIn`, `data.qrCode` (data URL completa), `data.jid`, `data.webhooks`, `data.providerType`. A documentação recomenda `/session/status` em vez de `/session/qr`. | Se `instanceId` aparece e se o QR expirado é exposto; usados no modo manual/status vivo. | `PENDENTE DE MEDIÇÃO — corpo real, presença de instanceId, QR expirado e códigos de erro.` |
| `GET /session/qr` | Devolve `data.QRCode` (PascalCase); a documentação recomenda preferir `/session/status`. | `QRCode` em PascalCase, enquanto `/session/status` usa `qrCode` em camelCase. O fluxo do CRM lê `/session/status`. | `PENDENTE DE MEDIÇÃO — forma real de `QRCode`, expiração e se ainda é necessário chamar este endpoint.` |
| `POST /webhook` | `WebhookSet` exige `url`; aceita `webhookUrl`, `label` (até 60), `events`, `headers`; devolve `data.id`. Lista confirmada de eventos inclui `Message`, `Receipt`, `ReadReceipt`, `MediaRetry`, `Connected`, `Disconnected` e `All`. | `WebhookSet` não tem `active`, embora `webhook.md` fale em ativar/desativar; `url` e `webhookUrl` aparecem juntos na documentação. `headers` são cabeçalhos de saída; a chegada de `x-fzap-secret` no POST recebido é hipótese. | `PENDENTE DE MEDIÇÃO — corpo aceito, necessidade de active, resposta real de data.id e se cabeçalhos customizados chegam ao destino.` |
| `PUT /webhook/{id}` | Exige `url` e regrava `url`/`events`; só altera `label`/`headers` quando enviados. | Mesmo conflito de `active` e de cabeçalhos customizados do POST; semântica real de atualização de id/404 não medida. | `PENDENTE DE MEDIÇÃO — corpo aceito, resposta real e comportamento 404/criação.` |
| `DELETE /webhook/{id}` | Documentado como remoção do webhook. | Nenhum conflito documental específico; código de sucesso/404 real não medido. | `PENDENTE DE MEDIÇÃO — status e corpo reais; o código atual trata 404 como já removido.` |
| `POST /chat/send/text` | `{ phone, body, id?, ... }`; resposta `MessageSentResponse` (`{ code, success, data: { id, timestamp, details?, warning? } }`). | `chat.md` usa `{ Phone, Body, Id }` (PascalCase), enquanto o OpenAPI usa camelCase (`phone`, `body`, `id`). Implementação provisória pelo OpenAPI. | `PENDENTE DE MEDIÇÃO — payload aceito, data.id/data.timestamp reais e códigos de erro.` |
| `POST /chat/send/image` | `{ phone, image, caption?, mimeType?, fileName?, ... }`. | Mesmo conflito de caixa (`Phone`, `Mimetype` etc. em `chat.md` x camelCase no OpenAPI); formato de mídia (URL/base64) a confirmar. | `PENDENTE DE MEDIÇÃO — aceitação de URL/base64, campos opcionais e resposta.` |
| `POST /chat/send/audio` | `{ phone, audio, ptt?, ... }`; OGG/Opus para nota de voz. | Mesmo conflito de caixa; o adapter envia `audio: media.url` e `ptt: true`, mas a forma aceita para mídia não foi medida. | `PENDENTE DE MEDIÇÃO — aceitação de URL/base64, conversão OGG/Opus e resposta.` |
| `POST /chat/send/document` | `{ phone, document, fileName?, mimeType?, caption?, ... }`. | Mesmo conflito de caixa; formato de mídia a confirmar. | `PENDENTE DE MEDIÇÃO — aceitação de URL/base64, campos e resposta.` |
| `POST /chat/send/video` | `{ phone, video, caption?, ... }`. | Mesmo conflito de caixa; formato de mídia a confirmar. | `PENDENTE DE MEDIÇÃO — aceitação de URL/base64, campos e resposta.` |
| `POST /chat/react` | `{ phone, body, id, participant? }`; `body: "remove"` remove reação; em DM `id` é o id da mensagem, com prefixo `me:` quando for mensagem nossa. | `chat.md` usa `Reaction`/`MessageId`/PascalCase; a implementação envia `{ phone, body, id }` sem `participant` e ainda não prefixa `me:` — depende da medição. | `PENDENTE DE MEDIÇÃO — campos reais e se o id do eco precisa de prefixo me:.` |
| `POST /chat/markread` | `{ id: string[], chat }`. | `chat.md` usa PascalCase/outros nomes; o adapter envia `{ id: [...ids], chat }` com `chat` montado como `${phone}@s.whatsapp.net`, em melhor esforço após o envio. | `PENDENTE DE MEDIÇÃO — campos reais, formato do chat e se o id do eco precisa de prefixo me:.` |
| `GET /chat/messages/{id}/media` | `GET /chat/messages/{messageId}/media?force=` e endpoints de download documentados. | Forma da resposta não documentada com clareza (binário? JSON com URL assinada? base64?); o adapter hoje assume corpo binário com `Accept: */*`, valida tipo e tamanho e recusa redirecionamento. O parâmetro `?force=` ainda não é usado. | `PENDENTE DE MEDIÇÃO — tipo de corpo, cabeçalhos, autenticação, efeito de ?force= e demais endpoints de download.` |
| `GET /chat/send/status?Id=` | Documentado como consulta de envio, com query `Id=`. | Query em PascalCase (`Id=`) enquanto o restante do OpenAPI usa camelCase; não há chamada no adapter atual. | `PENDENTE DE MEDIÇÃO — parâmetros, forma da resposta e quando o status de envio fica disponível.` |
| `GET /chat/messages` | Histórico documentado como paginado/filtros. | Nomes e formato dos filtros/paginação não estão fixados; o adapter atual não usa este endpoint. | `PENDENTE DE MEDIÇÃO — filtros, paginação, ordenação e forma da resposta.` |

## Conflitos documentados

Tratar o OpenAPI como **canônico provisório** até a medição ao vivo:

- **camelCase x PascalCase:** `chat.md` usa `{ Phone, Body, Id }`, `Reaction`/`MessageId` e
  `Mimetype`, enquanto o OpenAPI usa `phone`, `body`, `id`, `mimeType`. A implementação
  provisória segue o OpenAPI; a medição ao vivo decide o que o servidor aceita.
- **Envelope do webhook:** `webhook.md` descreve `{ event, timestamp, instanceId, data }`;
  `estrutura-webhook.md` descreve JSON `{ type, event, ..., token }` **ou**
  form-urlencoded com `jsonData` + `type`, `token`, `instanceName`, `file`. O parser
  aceita os dois envelopes JSON documentados e o form-urlencoded; não existe terceiro
  formato inventado. O formato real só é decidido com amostra viva.
- **`WebhookSet` sem `active`:** o OpenAPI não tem `active`, embora `webhook.md` fale em
  ativar/desativar. Não enviar `active` sem medir; registrar só o que a API aceita.
- **Sem HMAC documentado:** a documentação não define assinatura HMAC de webhook.
  `headers` em `WebhookSet` são cabeçalhos **de saída** do FZAP; usar `x-fzap-secret`
  neles é uma **hipótese de desenho** até a medição ao vivo confirmar que o FZAP entrega
  cabeçalhos customizados no POST recebido.
- **`url` x `webhookUrl`:** o `WebhookSet` documenta `url` como obrigatório e também cita
  `webhookUrl`; a implementação envia `url`. A forma canônica fica para a medição.
- **Caixa dos eventos/objetos:** `event/Info` aparece em PascalCase e `event.Message` em
  camelCase; JIDs são strings, datas RFC3339 e binários base64. Extras citados: `state`,
  `base64`, `mimeType`, `fileName`, `downloadURL`.

## `PENDENTE DE MEDIÇÃO` (gate da Task 12)

A Task 12 está **BLOCKED — live instance unavailable**. Nenhum item abaixo foi medido;
nenhum campo, evento ou capability que dependa deles é declarado pronto.

| Item | Status |
|---|---|
| Formato real do envelope (`{type,event,...}` x `{event,timestamp,instanceId,data}` x form-urlencoded) | `PENDENTE DE MEDIÇÃO` |
| `x-fzap-secret` chega no POST? Manter `FZAP_ACEITA_TOKEN_DO_CORPO = false` se chegar; só então avaliar fallback `token` do corpo com data/comentário e teste de redação | `PENDENTE DE MEDIÇÃO` |
| Habilitar `FZAP_ACEITA_TOKEN_DO_CORPO` exige também passar o token decifrado da instância em `verifyInboundWebhookSignature`/`processarEntradaDoCanal` (hoje `instanceToken` é `null`); a validar na Task 12 | `PENDENTE DE MEDIÇÃO` |
| Formato de `Message` para texto/imagem/áudio/vídeo/documento (legenda, `mimeType`, `fileName`, `base64`, `downloadURL` ou outro) | `PENDENTE DE MEDIÇÃO` |
| Formato de `Receipt`/`ReadReceipt` (ids, estado `delivered`/`read`, participantes); `confirmaAckPorMensagem` só vira `true` se confirmado | `PENDENTE DE MEDIÇÃO` |
| Resposta de `GET /chat/messages/{messageId}/media` (binário, `{base64}`, `{downloadURL}` ou outro; inclui `?force=`) | `PENDENTE DE MEDIÇÃO` |
| Códigos HTTP reais de token inválido, desconectado, número inválido e rate limit contra `motivoPorStatus` de `lib/channels/fzap/http.ts` | `PENDENTE DE MEDIÇÃO` |
| `POST /session/connect` em instância já pareada (`loggedIn: true`?) e `GET /session/status` expõe `instanceId`? | `PENDENTE DE MEDIÇÃO` |
| `POST /webhook`/`PUT /webhook/{id}`: `active` é necessário? | `PENDENTE DE MEDIÇÃO` |
| `POST /chat/react` e `POST /chat/markread`: campos e se `id` do eco precisa de prefixo `me:` | `PENDENTE DE MEDIÇÃO` |
| Prova visual em tela estilo VPS: conectar manual/gerenciado, QR/WORKING, texto/imagem/áudio-PTT/documento/vídeo, reação, marcar lido, recibos, reconectar/status, desconectar sem logout e confirmar remoção do webhook | `PENDENTE DE MEDIÇÃO` |
| Fixtures reais redigidas em `tests/fixtures/fzap/*.json` | `PENDENTE DE MEDIÇÃO` |
| `tests/unit/canal-fzap-contrato-vivo.test.ts` sobre fixtures reais | `PENDENTE DE MEDIÇÃO` |
| Capturas em `docs/evidence/2026-12-23-fzap/` | `PENDENTE DE MEDIÇÃO` |

Enquanto a medição não fecha, o adapter, o parser e as capabilities mantêm as escolhas
provisórias já cobertas por testes de unidade com fixtures sintéticas; nenhuma promessa de
recibo por mensagem (`confirmaAckPorMensagem: false`) nem de formato de mídia é feita como
se fosse contrato vivo.

## Decisão de segurança

- **Nunca** chamar `/session/logout`, `/session/reset` nem `DELETE /admin/users` em nenhum
  modo. Desconectar arquiva a sessão no CRM, rotaciona o token do caminho e os segredos
  cifrados e remove **somente** o webhook que nós registramos; a instância no servidor do
  operador continua conectada.
- **Fallback de `token` no corpo desligado por padrão:** `FZAP_ACEITA_TOKEN_DO_CORPO = false`
  em `lib/channels/fzap/webhook.ts`. A entrada exige `x-fzap-secret` conferido em tempo
  constante contra o segredo cifrado da sessão; sem header, sem segredo ou com divergência
  a resposta é `401` (falha fechada). O fallback pelo token da instância só pode ser
  habilitado se a medição provar que cabeçalhos customizados não chegam, com data,
  comentário e teste de redação; o token nunca vai para log nem para o arquivo.
  Ligar `FZAP_ACEITA_TOKEN_DO_CORPO` também exige passar o token decifrado da instância
  em `verifyInboundWebhookSignature`/`processarEntradaDoCanal` (hoje `instanceToken` é
  `null`), a validar na Task 12.
- **Redação antes do arquivamento:** `redigirEntregaFzap` remove cabeçalhos sensíveis
  (`token`, `secret`, `authorization`, `x-fzap-secret`) e redige as mesmas chaves no corpo
  JSON (incluindo `jsonData`) e nos campos do form-urlencoded antes de `webhook_events_log`
  receber `raw_body`, `payload_parsed` ou `headers`. O token/segredo da instância também é
  cifrado em repouso, nunca aparece em resposta de tela/API e é filtrado de mensagens de
  erro do adapter e do HTTP.
- **Rede:** URL base e download de mídia passam por validação de destino seguro (sem
  loopback, faixa privada, link-local/metadata) e redirecionamento é recusado.

## Amostras redigidas e sonda de contrato

**Amostras reais:** `PENDENTE DE MEDIÇÃO — nenhuma amostra FZAP real foi capturada;`
`tests/fixtures/fzap/` ainda não existe. Quando a instância real estiver disponível, cada
amostra vai para `tests/fixtures/fzap/*.json` com `token`, `secret`, `authorization` e
`x-fzap-secret` substituídos por `[redigido]`, JIDs/telefones substituídos por valores
fictícios e, no caso de form-urlencoded, o metadado de `content-type`. Nenhum dado real de
cliente ou segredo pode ser versionado.

As formas de envelope abaixo são apenas as **documentadas** (não são amostras medidas nem
fixtures válidas):

```json
{ "event": "Message", "timestamp": "2026-12-23T12:00:00Z", "instanceId": "instancia-ficticia", "data": { "message": { } } }
```

```json
{ "type": "Message", "event": { "Info": { }, "Message": { } }, "token": "[redigido]" }
```

```text
Content-Type: application/x-www-form-urlencoded

jsonData=[json redigido]&type=Message&token=[redigido]&instanceName=instancia-ficticia
```

**Sonda:** `scripts/fzap-sonda-contrato.mjs` (Node 22, apenas `fetch` nativo e `node:fs`)
consulta `GET /session/status`, `POST /session/connect` com `{"immediate": true}` e
`GET /webhook` quando `FZAP_INSTANCE_TOKEN` existe, e `GET /admin/users` (somente GET)
quando `FZAP_ADMIN_TOKEN` existe. A resposta é redigida (cabeçalhos e literais de tokens
conhecidos) e gravada em `/tmp/fzap-sonda/<timestamp>.json`; erros de rede são registrados
por requisição sem abortar as demais. Uso:

```bash
FZAP_BASE_URL=https://fzap.exemplo.com \
FZAP_ADMIN_TOKEN='<admin-token>' \
FZAP_INSTANCE_TOKEN='<token-da-instancia>' \
node scripts/fzap-sonda-contrato.mjs
```

A sonda **não** substitui a medição humana de webhook, mídia, recibos, códigos de erro e
prova visual. O roteiro completo (incluindo captura das linhas de `webhook_events_log`
redigidas, fixture real e teste de contrato vivo) está no relatório da Task 12 do plano.

## Evidência visual

`PENDENTE DE MEDIÇÃO — nenhuma captura foi produzida (Task 12 sem instância FZAP real).`
Quando houver tela real, salvar as capturas em `docs/evidence/2026-12-23-fzap/` (sem dados reais)
e registrar aqui cada item ✓ com data e fixture: conectar manual e gerenciado, QR/WORKING,
texto/imagem/áudio-PTT/documento/vídeo, reação, marcar lido, recibos, reconectar/status e
desconectar sem logout (com confirmação da remoção do webhook).
