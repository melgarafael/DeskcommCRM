---
impacto: nada_mudou
secao: corrigido
titulo: Atendimento › "Voltar ao padrão da organização" feito por gestor não apaga mais a espera da IA nem a fila de entrada
---

Em Configurações › Atendimento, quando um gestor clicava em "Voltar ao padrão da
organização" num número, a regra inteira do número era apagada, inclusive o que
ele não edita: a espera pela IA antes de distribuir e a fila de entrada (setor).
O admin precisava configurar tudo de novo, sem saber que tinha sumido.

Agora o reset do gestor limpa só o que é dele (responsáveis, modo de distribuição
e atendente de destino padrão), e o número volta a distribuir para todos os
atendentes elegíveis. A espera e a fila continuam como estavam. O reset feito por
admin segue apagando a regra inteira. A tela mostra o resultado logo depois do
clique, sem precisar recarregar.

Contribuição de @webtecnica, a partir da issue #5381.
