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

        // Terapkan replaceWords untuk menambahkan highlight (escape dulu agar sisa teks aman dari XSS)
        $highlightedText = replaceWords(htmlspecialchars($newText, ENT_QUOTES, 'UTF-8'));

        // Kembalikan teks yang sudah di-highlight
        echo $highlightedText;
    } else {
        echo 'error';
    }
}
