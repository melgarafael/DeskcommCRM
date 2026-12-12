---
impacto: nada_mudou
secao: corrigido
titulo: Trocar o celular da conexão recomeça o aquecimento em vez de herdar o do número anterior
---

Quando outro celular é pareado na **mesma** conexão, o número novo herdava a idade do anterior: o início do aquecimento (`warmup_started_at`) só era carimbado no primeiro `WORKING` e a data de ativação do número (`channel_knobs.number_activated_at`) só mudava pela ficha de ritmo. Um chip recém-ativado nascia "aquecido" e prospectava no mesmo dia — numa instalação real, três números passaram pela mesma conexão em um mês e cada um começou no ritmo do anterior.

Agora a troca recomeça o aquecimento: o número novo começa no primeiro degrau do teto diário e sobe com a idade dele. A Central mostra «Número novo nesta conexão: o ritmo de aquecimento recomeçou», dizendo que o teto voltou ao primeiro degrau e onde declarar a data real de uso, se o chip já vinha sendo usado, e a auditoria registra `channel.numero_trocado` com os quatro últimos dígitos do número que saiu e do que entrou.

Primeiro pareamento não reinicia nada — não há aquecimento a herdar — e o mesmo celular gravado com ou sem o nono dígito também não é troca.
