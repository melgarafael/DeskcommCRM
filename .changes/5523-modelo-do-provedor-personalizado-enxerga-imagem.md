---
impacto: capacidade_nova
secao: adicionado
titulo: Provedor personalizado ganha "Este modelo enxerga imagens" por modelo
---

Quem atende com um **provedor personalizado** (endpoint próprio compatível com
a OpenAI) pode agora dizer, na tela **IA › Provedores**, quais modelos daquele
endpoint leem imagem. O interruptor **"Este modelo enxerga imagens"** aparece ao
lado do modelo escolhido — no padrão da organização e em cada ponto — e grava a
marca no catálogo da instalação como linha do operador, que a sincronização do
catálogo não apaga.

Antes, o motor tratava o provedor personalizado como roteador e não adivinhava
capacidade pelo nome do modelo: sem uma linha no catálogo, toda foto recebida
virava "o cliente enviou uma mídia que não consegui interpretar". Não havia
onde marcar isso na tela — só o ajuste à mão no banco. Agora a resposta que só o
operador tem ("meu gateway aceita imagem neste modelo") chega ao mesmo lugar que
o motor consulta, sem mudar o motor.

A porta é restrita ao provedor personalizado: nos demais provedores a capacidade
vem do catálogo sincronizado do fabricante, e a tela não oferece o controle. Só
um modelo que a empresa já usa no provedor personalizado (num ponto, no padrão
ou anunciado pelo próprio endpoint) pode ser marcado — um identificador
inventado é recusado, porque o catálogo é compartilhado entre as empresas da
instalação. Nenhuma migration foi necessária: as colunas já existiam (0023 e
0127), e a escrita não altera o modelo padrão nem os pontos.

Contribuição de @webtecnica, a partir da issue #5523.
