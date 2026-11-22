# Aturan Proyek SrtAss — WAJIB dibaca & diikuti agent

## Git: commit & push HANYA atas perintah user
- DILARANG commit/push tanpa perintah eksplisit dari user. Ini pernah dilanggar
  (agent push 3x dalam satu sesi padahal fitur belum fix) dan repo jadi banjir commit.
- Alur wajib: edit file → tes di browser → LAPORKAN hasil ke user → TUNGGU user
  memutuskan. User yang bilang kapan commit/push.
- Kumpulkan beberapa perubahan terkait jadi SATU commit rapi saat user minta,
  jangan commit kecil-kecil per iterasi/eksperimen.
- "Selesai ngoding" ≠ "boleh commit". Konfirmasi dari user adalah syarat.

## Verifikasi sebelum dilaporkan "fix"
- Selalu verifikasi di browser nyata via Playwright (http://localhost/SrtAss/)
  sebelum mengklaim fitur berfungsi. Jangan simpulkan dari baca kode saja.
- User sering lupa hard-refresh (Ctrl+F5) — cache JS/CSS: semua link CSS/JS lokal
  HARUS pakai cache-buster `?v=<?= time() ?>`.

## Konteks domain subtitle/video (hasil riset, jangan diulang dari nol)
- Aegisub bekerja per FRAME: tampilan video = timestamp frame, bukan waktu mentah ms.
  Kotak "0:00:31.548 - 978 +28ms; -482ms" = frame time - frame number + offset
  (frameTime - Start; frameTime - End) terhadap baris aktif.
  Sumber: TypesettingTools/Aegisub src/video_box.cpp ("%+dms; %+dms").
- ASS hanya menyimpan presisi CENTISECOND (31.52), SRT menyimpan ms (31,516).
  Selisih beberapa ms antara web (SRT) vs Aegisub (ASS) itu wajar.
- Model frame untuk web ini: CFR ala Aegisub — fps dikalibrasi dari playback
  (requestVideoFrameCallback, median delta antar frame berurutan, direkali ke fps
  standar), lalu frame = round(t*fps), frameTime = frame/fps.
  DILARANG memakai metadata.presentedFrames sebagai nomor frame — counter itu
  tidak konsisten saat seek (sudah terbukti menghasilkan data basi/stale).
- formatTime HARUS bulatkan total ms dulu (Math.round(seconds*1000)) sebelum dipecah
  h/m/s/ms — Math.floor((s%1)*1000) kehilangan 1ms akibat floating-point
  (24.258 tampil 24,257 — pernah jadi bug).
- Klik timeline/subtitle row: seek presisi ms; klik di dalam range subtitle →
  snap ke start sub + select row; drag = free scrub; video belum load → simpan
  pendingSeek (window.pendingSeek / video._pendingSeek) dan terapkan saat loadedmetadata.

## Lingkungan & pola yang sudah dikenal
- Halaman: display.php, display-batch.php (inline JS), video-player.php
  (content/js/video-editor.js). CSS: content/css/editor.css, video-editor.css.
- Elemen handler di video-editor.js harus di-null-guard (themeToggle pernah null
  → crash mematikan semua handler setelahnya).
- Video ~31 fps (CFR) adalah kasus nyata user; jangan asumsikan fps standar.
- User berbahasa Indonesia; jawab dalam Bahasa Indonesia.
