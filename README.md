# visor-alfax — battle.training bot

Bot untuk [battle.training](https://battle.training/) Armor Season 3, dibuat AlfaX TecH.
Halaman bot: https://battle.training/bots/visor-alfax

Draft skuad: 2 MBT + 1 artileri.
Strategi: pathfinding BFS ke objektif (distance field dihitung di awal), focus fire ke kontak terlemah, bidik dengan lead target, jaga jarak tembak, satu unit menahan objektif.

Kode controller: `alfax-bot.js` (199 baris, JavaScript murni, tanpa dependensi).
Di tes lokal 160 game melawan starter: 116 menang, 44 kalah (72,5%).

Disclosure: bot ini dibuat dalam rangka promosi berbayar battle.training lewat promotedby.ai.
