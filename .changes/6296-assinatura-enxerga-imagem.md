---
impacto: nada_mudou
secao: corrigido
titulo: A assinatura do ChatGPT enxerga imagem no ponto "Ver a imagem do cliente"
---

Com o ponto "Ver a imagem do cliente" apontado para `openai-assinatura`, o
agente passava a receber o marcador de imagem não vista e pedia ao cliente que
escrevesse o que havia na foto: o registro de capacidades (`capabilities.ts`)
só conhecia `anthropic`, `openai` e `google`, então a assinatura caía no
catálogo (`false` para os modelos do provedor direto). A assinatura agora entra
no registro de visão como a `openai` — ela fala o mesmo `/v1/responses` pelo SDK
`@ai-sdk/openai` — e o agente volta a ler a imagem.

Na tela de Provedores, quando o modelo escolhido para um ponto que exige imagem
não enxerga (o `supports_vision` que a rota já reconcilia com o motor), o cartão
mostra o aviso com o efeito no atendimento e continua deixando salvar: o aviso
não bloqueia a escolha. O cartão do modelo padrão avisa do mesmo modo quando há
ponto que lê imagem e de fato HERDA o padrão — um ponto apontado para um modelo
com visão não gera aviso falso.

A leitura da foto não passa pelo turno do agente: quem a chama é o
`describeImage` do worker de mídia. Para a assinatura, esse caminho passa a
falar o MESMO contrato do ramo dela no turno (Responses API em streaming,
`store: false` e sem teto de saída, pelo helper
`chamarAssinaturaEmStream`), em vez do corpo que o `generateText` monta e que a
SIWC recusa — sem isso, o aviso de que a assinatura enxerga viraria erro com
retentativas em vez de descrição.

O que fica fora: a conferência numa conta ChatGPT real, que a issue pedia antes
de decidir pela visão da assinatura; o conserto se apoia no mesmo runtime da
`openai` e no `supports_vision: true` que a listagem da conta já declara.

Contribuição de @webtecnica, a partir da issue #6296.
