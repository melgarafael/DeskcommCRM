# Canal FZAP — arquitetura

*23/12/2026. Contrato documental e pendências de medição ao vivo em
[`../integracao/fzap-canal.md`](../integracao/fzap-canal.md). O diagrama descreve o desenho
implementado no seam; itens marcados como hipótese no contrato continuam dependentes de
amostra real.*

## Entrada (webhook → arquivo redigido → ingestão → efeitos)

```mermaid
flowchart TD
  FZAP["Servidor FZAP"] -->|"POST /api/v1/webhooks/channel/[token]"| ROTA["app/api/v1/webhooks/channel/[token]/route.ts"]
  ROTA -->|"resolve sessão por webhook_path_token"| SESSAO["channel_sessions (provider, segredo cifrado)"]
  ROTA -->|"processarEntradaDoCanal"| ENTRADA["app/api/v1/webhooks/_entrada-do-canal.ts"]
  ENTRADA -->|"abrirArquivoDoWebhook"| ARQUIVO["lib/channels/arquivo-de-webhook.ts\nredação via redigirEntregaFzap"]
  ARQUIVO -->|"corpo e cabeçalhos redigidos"| LOG["webhook_events_log"]
  ENTRADA -->|"verifyInboundWebhookSignature"| DISPATCH["lib/channels/inbound.ts\ndespacha por provider"]
  DISPATCH -->|"x-fzap-secret em tempo constante\n(FZAP_ACEITA_TOKEN_DO_CORPO=false)"| VERIFY["verifyFzapInbound"]
  VERIFY -->|"válido"| HANDLE["handleInboundWebhook\nlib/channels/inbound.ts"]
  VERIFY -->|"inválido → 401"| FIM401["falha fechada"]
  HANDLE -->|"provider fzap"| FZAPIN["fzapInbound\nlib/channels/inbound.ts"]
  FZAPIN --> LER["lerEntregaFzap\nJSON A/B ou form-urlencoded"]
  LER -->|"Message"| INGERIR["ingerirEnvelopeFzap\nlib/channels/fzap/inbound.ts"]
  LER -->|"Receipt / ReadReceipt"| RECIBO["aplicarReciboFzap"]
  LER -->|"Connected / Disconnected"| ESTADO["aplicarEstadoFzap"]
  LER -->|"MediaRetry / desconhecido"| IGNORA["observado / ignored"]
  INGERIR -->|"contato, conversa, mensagem\n(reação, dedup)"| DB["contacts / conversations / messages"]
  INGERIR --> EFEITOS["aplicarEfeitosPosEntrada\nlib/channels/pos-entrada.ts"]
  EFEITOS -->|"fila, agente, inbox, automações"| RESTANTE["fluxo comum dos canais"]
```

Observação: a ingestão de FZAP entra pelo caminho genérico de webhook por token; o segredo
`x-fzap-secret` é a **hipótese de desenho** enquanto a Task 12 não confirmar que cabeçalhos
customizados chegam no POST recebido. O fallback pelo `token` do corpo está desligado por
padrão (`FZAP_ACEITA_TOKEN_DO_CORPO = false`). A sonda de status, recibos e formatos de
mídia também está pendente de medição ao vivo.

## Saída (handler → adapter → API nativa)

```mermaid
flowchart LR
  HANDLER["app/api/v1/messages/_handler.ts"] -->|"getAdapter('fzap')"| SEAM["lib/channels/index.ts"]
  REACT["app/api/v1/messages/[id]/reactions/route.ts"] -->|"adapter.sendReaction"| SEAM
  SEAM --> ADAPTER["lib/channels/adapters/fzap.ts"]
  ADAPTER -->|"fzapRequest (http.ts)\nheader token da instância"| HTTP["lib/channels/fzap/http.ts"]
  HTTP -->|"POST /chat/send/text"| T["/chat/send/text"]
  HTTP -->|"POST /chat/send/image"| I["/chat/send/image"]
  HTTP -->|"POST /chat/send/audio (ptt: true)"| A["/chat/send/audio"]
  HTTP -->|"POST /chat/send/document"| D["/chat/send/document"]
  HTTP -->|"POST /chat/send/video"| V["/chat/send/video"]
  HTTP -->|"POST /chat/react"| RE["/chat/react"]
  HTTP -->|"POST /chat/markread (melhor esforço)"| MR["/chat/markread"]
  ADAPTER -->|"checkHealth"| ST["GET /session/status"]
  ADAPTER -->|"fetchInboundMedia"| MEDIA["GET /chat/messages/{id}/media"]
```

O envio passa pelo seam de canais sem regra de negócio no adapter: o handler escolhe
`getAdapter("fzap")`, o adapter normaliza destinatário, monta o payload do tipo de envelope
e traduz erro/rate limit para `codes` e `throttled`; janela, teto, retry e throttle ficam na
cadeia `before_send`. Reações usam `/chat/react`. Leitura por mensagem segue
`marcaLidasPorMensagem: true` e chama `/chat/markread` em melhor esforço depois do envio.
O formato real das respostas e o prefixo `me:` no id de eco estão `PENDENTE DE MEDIÇÃO`.

## Aba Conexões (rota neutra → módulo FZAP)

```mermaid
flowchart TD
  PAGE["app/app/connections/page.tsx\nrótulo ROTULO_DO_CANAL"] --> SHELL["components/connections/ConexoesShell.tsx\n?aba=whatsapp-qr"]
  SHELL --> UI["components/connections/CanalWhatsappQrClient.tsx"]
  UI -->|"GET estado / POST ações"| ROTA["app/api/v1/channels/whatsapp-qr/route.ts\nrequireRole('admin') + requireSupportWrite + audit"]
  UI -->|"GET status?session_id="| STATUS["app/api/v1/channels/whatsapp-qr/status/route.ts"]
  ROTA -->|"barrel neutro"| BARREL["lib/channels/whatsapp-qr/index.ts"]
  STATUS -->|"barrel neutro"| BARREL
  BARREL --> CONNECT["lib/channels/fzap/connect.ts"]
  CONNECT -->|"modo manual: GET /session/status"| FZAP["Servidor FZAP"]
  CONNECT -->|"modo gerenciado: POST /admin/users\n+ POST /session/connect"| FZAP
  CONNECT -->|"registra/atualiza/remove POST/PUT/DELETE /webhook"| FZAP
  CONNECT -->|"arquiva sessão + remove só o webhook nosso\n(nunca /session/logout, /session/reset, DELETE /admin/users)"| DB["channel_sessions"]
  CONNECT -->|"status vivo: GET /session/status"| FZAP
```

A tela fala em “canal de WhatsApp por QR”: o componente de servidor entrega o rótulo
estático e a rota neutra informa os modos (`label`, `modes.managed`, `modes.manual`) sem
nomear o provider na rota ou no componente;
o nome `fzap` e as colunas próprias ficam em `lib/channels/fzap/` e no adapter. Toda
consulta com service role filtra `organization_id` manualmente. O polling de status só
ocorre durante o pareamento e para ao sair da tela ou chegar a `WORKING`.
