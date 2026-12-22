# Music Jam

Bilik untuk dengar lagu YouTube serentak dengan kawan-kawan.

## Jalankan

Perlu Node.js 18 ke atas.

```bash
npm install
npm start
```

Buka http://localhost:3000, masukkan nama, dan tekan **Buka bilik baru**.

`localhost` hanya boleh dibuka di komputer awak. Untuk kawan di tempat lain, letak app ini di hosting.

## Jalankan dengan Docker

```bash
docker compose up -d --build
```

Buka http://localhost:3000. Untuk berhenti: `docker compose down`.

Kalau port 3000 dah dipakai, pilih port lain dengan `HOST_PORT`, contohnya `HOST_PORT=3001 docker compose up -d` (PowerShell: `$env:HOST_PORT=3001; docker compose up -d`).

### Link untuk kawan (sementara)

```bash
docker compose --profile online up -d
docker compose logs tunnel
```

Cari link `https://….trycloudflare.com` dalam log, dan kongsi dengan kawan. Link ini hanya hidup selagi komputer awak dan Docker hidup, dan bertukar setiap kali container `tunnel` dihidupkan semula. Untuk tutup: `docker compose --profile online down`.

Tanpa Compose:

```bash
docker build -t music-jam .
docker run -d -p 3000:3000 --name music-jam music-jam
```

## Letak online

Guna hosting yang boleh jalankan server Node.js sentiasa dan menyokong WebSocket.

- Build command: `npm install`
- Start command: `npm start`
- Port dibaca daripada `PORT`

Jalankan satu instance sahaja, sebab bilik disimpan dalam memori.

## Had versi ini

- Bilik hilang bila server restart, atau selepas 30 minit kosong. Chat pun hilang sekali.
- Chat simpan 100 mesej terakhir sahaja, dan setiap orang boleh hantar paling banyak 5 mesej dalam 5 saat.
- Sesiapa yang ada link boleh masuk dan kawal lagu.
- Sesetengah video tak boleh dimainkan di luar YouTube.
- Iklan boleh buat seseorang tertinggal. Dia akan disync semula selepas iklan.
- Di komputer, lagu terus main bila awak tukar tab. Di phone, YouTube selalunya berhenti bila skrin dikunci atau app ditukar. App cuba elak skrin terkunci sendiri semasa lagu main, dan sambung semula bila awak kembali.
