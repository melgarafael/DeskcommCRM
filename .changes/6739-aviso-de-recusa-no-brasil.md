---
impacto: capacidade_nova
secao: adicionado
titulo: No Brasil, recusar um pedido LGPD também avisa o titular, com o motivo
---

Quando quem administra uma empresa no Brasil recusa um pedido sobre dados pessoais, o titular passa a receber um e-mail com o motivo escrito na recusa, como pede a LGPD (art. 18, § 4º). O texto é em português do Brasil, cita esse artigo e não promete prazo nem adiamento. Antes, só empresas fora do Brasil avisavam o titular, e no Brasil o motivo ficava só na auditoria. Isso agora vale para todos os países, e a janela de recusa diz que o motivo vai ao titular.

O aviso só sai quando o pedido tem e-mail do titular e a instalação tem envio de e-mail configurado. Nos outros casos a recusa vale do mesmo jeito, e a tela diz por que o aviso não saiu. Se a sua integração chama `POST /api/v1/lgpd/requests/{id}/refuse`, a resposta deixa de trazer `aviso.causa = "so_fora_do_brasil"`: no Brasil ela traz agora `aviso.enviado = true` ou as mesmas causas de fora do Brasil (`sem_email`, `email_nao_configurado`, `falha_envio`).

Nada a fazer na atualização.
