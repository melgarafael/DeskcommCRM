---
impacto: capacidade_nova
secao: adicionado
titulo: Reconectar um número restrito pelo WhatsApp pede confirmação e não chama o WAHA
---

Um número restrito pelo WhatsApp (Reachout Timelock 463 / Message Capping 475) é o número que mais sofre com o reflexo de reconectar: o WhatsApp desvincula os dispositivos conectados, a restrição não se desfaz por reiniciar a sessão, e o WAHA recomenda não reiniciar, não deslogar e não parear de novo durante o bloqueio. Numa instalação real foram **38 reconexões num mês, 15 no mesmo dia**.

As três portas que religam a sessão — `POST /api/v1/channel-sessions/[id]/reconnect`, `GET .../qr` e `POST .../pairing-code` — passam a responder **409 `numero_restrito`** com o código da restrição e o prazo quando conhecido, **sem chamar o WAHA**, enquanto o número estiver restrito. Quem precisa reconectar mesmo assim manda `confirmar_restrito: true` (ou `?confirmar_restrito=true` no QR), e a auditoria de `channel.reconnected` registra `confirmou_restricao: true`.

Na tela de Conexões, o botão «Reconectar» abre um diálogo que explica que reconectar não tira a restrição e pode desconectar o aparelho de novo. O botão padrão é «Esperar»; «Reconectar mesmo assim» é o secundário. O prazo só aparece quando existe — a sonda ainda não guarda `timeEnforcementEnds`/`cycleEnd`, e a tela não inventa data.

Número sem restrição não muda nada.
