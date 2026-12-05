---
impacto: exige_acao
secao: adicionado
titulo: Provedor personalizado ganha "Este modelo enxerga imagens" por modelo
---

Quem atende com um **provedor personalizado** (endpoint próprio compatível com
a OpenAI) pode agora dizer, na tela **IA › Provedores**, quais modelos daquele
endpoint leem imagem. O interruptor **"Este modelo enxerga imagens"** aparece ao
lado do modelo escolhido — no padrão da organização e em cada ponto — e grava a
marca na configuração de IA da **própria organização**.

A marca é por organização de propósito: cada empresa aponta o seu endpoint, e
"este modelo aceita imagem" é um fato daquele gateway, não do catálogo da
instalação. Gravar no catálogo compartilhado faria a escolha de uma empresa
ligar a leitura de foto de todas as outras — e uma linha nova no catálogo também
muda a escolha automática de modelo dos pontos que herdam o padrão da
organização. Nada disso acontece agora: o catálogo não é tocado.

Antes, o motor tratava o provedor personalizado como roteador e não adivinhava
capacidade pelo nome do modelo: sem a marca, toda foto recebida virava "o
cliente enviou uma mídia que não consegui interpretar". Não havia onde marcar
isso na tela — só o ajuste à mão no banco. Agora a resposta que só o operador
tem ("meu gateway aceita imagem neste modelo") chega ao mesmo lugar que o motor
consulta: o turno do agente, a derivação de mídia e a própria tela.

A porta é restrita ao provedor personalizado: nos demais provedores a capacidade
vem do catálogo sincronizado do fabricante, e a tela não oferece o controle. Só
um modelo que a empresa já usa no provedor personalizado (num ponto, no padrão
ou anunciado pelo próprio endpoint) pode ser marcado. De quebra, a leitura de
imagem por esse provedor passa a usar o endereço da credencial da empresa mesmo
sem binding de visão, e o aviso da Central deixa de mandar a pessoa "escolher um
modelo do catálogo" — num gateway próprio, o caminho é o interruptor.

Nenhuma migration foi necessária: a marca mora no jsonb `settings.llm` que já
existe. Ligar ou desligar o interruptor não altera o modelo padrão nem os
pontos, mas o motor passa a ler só essa marca para o provedor personalizado —
veja o aviso abaixo.

Contribuição de @webtecnica, a partir da issue #5523.

## Requer atenção

Se você gravou à mão, no banco, uma linha em `ai_models` com `provider = custom`
e `supports_vision = true` para o provedor personalizado ler fotos (o contorno
descrito na #5523), essa linha deixa de valer nesta versão: a marca agora é da
organização. Depois de atualizar, abra **Agente de IA → Provedores** e ligue
**"Este modelo enxerga imagens"** no modelo. Até lá, as fotos não são lidas e a
Central avisa.
