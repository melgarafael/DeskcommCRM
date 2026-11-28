---
impacto: nada_mudou
secao: corrigido
titulo: O clique do anúncio da Meta que leva à página chega inteiro e vira identidade (fbc) nas conversões
---

Quem anuncia na Meta levando para o site, e do site para o WhatsApp, tinha um
problema que não aparecia em lugar nenhum: o identificador do clique (`fbclid`)
era cortado em 200 caracteres pelo script do site e de novo pelo servidor, e os
da Meta hoje passam disso. Além disso, a etapa e a venda desse lead saíam para a
Meta só com o telefone em hash, sem o `fbc`, que é o que a plataforma usa para
ligar a conversão ao clique.

Agora o `fbclid` atravessa inteiro, até 512 caracteres (o mesmo teto dos
identificadores do Google); acima disso é recusado, nunca cortado. Quando o lead
chega pelo link, o CRM monta o `fbc` com a hora em que o clique foi visto e o
grava no contato. A etapa e a venda levam esse `fbc` junto do telefone. O teto
do código `[dk1:]` subiu de 3000 para 3400 caracteres para caber o `fbclid`
inteiro.

Contatos que já tinham chegado pela página passam a enviar o `fbc` também,
montado com a hora em que a origem foi gravada. A exceção é o `fbclid` antigo
com exatamente 200 caracteres, que pode ter sido cortado: esse continua só com
o telefone. Origem deduzida pelo horário do clique não recebe `fbc`.

O envio segue `system_generated`, como antes, e o script do site continua sem
ler cookies e sem disparar Pixel. Quem instalou o script não precisa copiar o
trecho de novo: o arquivo é servido pelo próprio CRM e se atualiza junto.

Contribuição de @felipebarbosavasconcelos13-coder, a partir da issue #5190.
