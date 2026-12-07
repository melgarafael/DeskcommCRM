---
impacto: nada_mudou
secao: corrigido
titulo: O WhatsApp por QR Code volta a receber mensagens com o WAHA 2026.11.1
---

Com o WAHA 2026.10.1, o padrão desde a versão anterior, o WhatsApp por QR Code conectava e enviava, mas em algum momento parava de receber: as mensagens dos clientes não chegavam mais à Inbox. O defeito é do próprio WAHA (engine NOWEB, devlikeapro/waha#2346) e foi corrigido na 2026.11.1, que passa a ser o padrão: `latest-2026.11.1` em x86 e `noweb-arm-2026.11.1` em ARM64. Quem atualiza não precisa fazer nada: a atualização troca a imagem do WAHA que o próprio instalador tinha gravado no `.env` (a 2026.10.1 e as anteriores) e avisa numa linha. As sessões dos números ficam no mesmo volume; se algum número pedir o QR Code de novo, é só ler o QR. Uma imagem do WAHA escolhida por você, WAHA Plus ou um digest fixado à mão inclusive, fica como está; se ela for da 2026.10.1, troque-a pela 2026.11.1. Relatado na comunidade, com a medição de @webtecnica que isolou o WAHA como causa; o #5510, de @maclevison, já pedia a subida do WAHA; a 2026.11.1 roda Node 24.22.3.
