<?php
session_start();
require __DIR__ . '/functions.php';

header('Content-Type: application/json');

if ($_SERVER['REQUEST_METHOD'] == 'POST') {
    validateCsrf();
    if (isset($_POST['file_index']) && isset($_POST['index']) && isset($_POST['text'])) {
        $fileIndex = (int)$_POST['file_index'];
        $subtitleIndex = (int)$_POST['index'];

        if (isset($_SESSION['batch_files'][$fileIndex]['subtitles'][$subtitleIndex])) {
            $_SESSION['batch_files'][$fileIndex]['subtitles'][$subtitleIndex]['text'] = $_POST['text'];
            // Editan manual user = final; naturalizer jangan memaksa mengganti lagi.
            $_SESSION['batch_files'][$fileIndex]['subtitles'][$subtitleIndex]['edited'] = true;
            $highlighted = replaceWords(htmlspecialchars($_POST['text'], ENT_QUOTES, 'UTF-8'), true, null, 'suggest');
            echo json_encode(['success' => true, 'html' => assTagsToDisplay($highlighted)]);
            exit;
        }
    }
}
echo json_encode(['success' => false, 'error' => 'Invalid request']);
