<?php
session_start();

if ($_SERVER['REQUEST_METHOD'] == 'POST') {
    require_once __DIR__ . '/functions.php';
    validateCsrf();

    $index = $_POST['index'];
    $newText = $_POST['text'];

    if (isset($_SESSION['subtitles'][$index])) {
        // Simpan teks asli yang dimodifikasi
        $_SESSION['subtitles'][$index]['text'] = $newText;
        // Tandai baris ini diedit manual: naturalizer tidak boleh memaksa
        // mengganti teks editan user lagi (saran tetap tampil sebagai underline).
        $_SESSION['subtitles'][$index]['edited'] = true;

        // Terapkan replaceWords dalam mode 'suggest' (escape dulu agar sisa teks aman dari XSS)
        $highlightedText = replaceWords(htmlspecialchars($newText, ENT_QUOTES, 'UTF-8'), true, null, 'suggest');

        // Kembalikan teks yang sudah di-highlight + tag ASS dikonversi ke HTML agar italic/bold tampil
        echo assTagsToDisplay($highlightedText);
    } else {
        echo 'error';
    }
}
