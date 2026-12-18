---
impacto: nada_mudou
secao: alterado
titulo: O onboarding passa a ter etapas à esquerda e o passo à direita, com o mesmo rodapé de ações em todos os passos
---

O indicador de etapas do onboarding era uma linha horizontal de círculos em que o rótulo «Quem trabalha com ele» quebrava em duas linhas e empurrava o círculo 6 para fora do alinhamento; no celular ele virava só números, sem dizer em que etapa a pessoa estava. Agora, a partir de `lg`, as etapas ficam numa coluna à esquerda (círculo com número ou marca de concluída, rótulo ao lado, linha fina ligando os círculos) e o passo numa coluna de até 42 rem à direita; abaixo de `lg` aparece «Etapa N de M · rótulo» com uma barra de progresso e os círculos numa linha só. A navegação continua sendo uma única lista com `aria-label` «Etapas da configuração» e `aria-current="step"` na etapa da rota.

A página inteira usa um fundo só (some o retângulo mais claro do meio) e os passos ganham um rodapé de ações comum (`OnboardingActions`): Pular ou Voltar à esquerda, a ação principal à direita; no celular os botões empilham com a largura toda, Pular ou Voltar em cima e a ação principal embaixo, perto do polegar (a ordem da tela é a mesma da tecla Tab). Os formulários usam `Field`, `FieldRow`, `CheckboxField` e `Radio`, então rótulo, campo e ajuda ficam alinhados e as caixas de marcar saem na cor da marca. No passo de treinar, provedor e chave ficam na mesma altura e «Guardar a chave» tem o tamanho dos outros botões. Nenhuma ação do servidor, redirecionamento ou regra de passo mudou.

Contribuição de @strnchn.
