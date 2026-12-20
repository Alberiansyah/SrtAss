<?php
// Set sumber teks satu baris subtitle: 'original' (teks ori dipakai mentah,
// tidak dinaturalisasi) atau 'modified' (naturalisasi otomatis aktif lagi).
session_start();
header('Content-Type: application/json');

if ($_SERVER['REQUEST_METHOD'] == 'POST') {
    require_once __DIR__ . '/functions.php';
    validateCsrf();

    $choice = $_POST['choice'] ?? '';
    $isBatch = isset($_POST['file_index']);
    $index = (int) ($_POST['index'] ?? -1);

    $subtitles = null;
    if ($isBatch) {
        $fileIndex = (int) $_POST['file_index'];
        $subtitles = $_SESSION['batch_files'][$fileIndex]['subtitles'] ?? null;
    } else {
        $subtitles = $_SESSION['subtitles'] ?? null;
    }

    if (is_array($subtitles) && isset($subtitles[$index]) && in_array($choice, ['original', 'modified'], true)) {
        if ($choice === 'original') {
            $subtitles[$index]['use_original'] = true;
        } else {
            // Kembali ke perilaku otomatis: hapus pilihan ori & penanda edited
            unset($subtitles[$index]['use_original'], $subtitles[$index]['edited']);
        }

        if ($isBatch) {
            $_SESSION['batch_files'][$fileIndex]['subtitles'][$index] = $subtitles[$index];
        } else {
            $_SESSION['subtitles'][$index] = $subtitles[$index];
        }

        // Kolom modified baru (sudah dikonversi tag ASS -> HTML)
        $sub = $subtitles[$index];
        $html = assTagsToDisplay(replaceWords(
            htmlspecialchars($sub['text'], ENT_QUOTES, 'UTF-8'),
            true,
            null,
            naturalizer_line_mode($sub, 'display')
        ));

        echo json_encode([
            'success' => true,
            'choice' => $choice,
            'html' => $html,
        ]);
        exit;
    }
}

echo json_encode(['success' => false, 'error' => 'Invalid request']);
