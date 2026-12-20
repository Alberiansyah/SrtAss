<?php
require_once __DIR__ . '/vendor/autoload.php'; // Tambahkan di awal file
require_once __DIR__ . '/includes/naturalizer.php'; // Naturalizer penggantian kontekstual

define('ENABLE_WORD_HIGHLIGHT', true); // Kontrol highlight
define('ENABLE_NON_INDONESIAN_WORD_LOGGING', true); // Kontrol logging

if (!defined('ENABLE_PRONOUN_NATURALIZATION')) {
    define('ENABLE_PRONOUN_NATURALIZATION', true); // Kontrol naturalisasi klitik pronomina
}

// ===== CSRF (Cross-Site Request Forgery) protection =====
// Token disimpan per-session; dibuat sekali dan dipakai ulang selama session hidup.
function csrfToken()
{
    if (session_status() === PHP_SESSION_NONE) {
        session_start();
    }
    if (empty($_SESSION['csrf_token']) || !is_string($_SESSION['csrf_token'])) {
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf_token'];
}

// Validasi token dari header X-CSRF-Token ATAU $_POST['csrf_token'].
// Dipanggil di awal setiap handler mutasi; gagal -> 403 JSON + exit.
function validateCsrf()
{
    if (session_status() === PHP_SESSION_NONE) {
        session_start();
    }
    $provided = null;
    if (isset($_SERVER['HTTP_X_CSRF_TOKEN']) && is_string($_SERVER['HTTP_X_CSRF_TOKEN'])) {
        $provided = $_SERVER['HTTP_X_CSRF_TOKEN'];
    } elseif (isset($_POST['csrf_token']) && is_string($_POST['csrf_token'])) {
        $provided = $_POST['csrf_token'];
    }
    $expected = (isset($_SESSION['csrf_token']) && is_string($_SESSION['csrf_token']))
        ? $_SESSION['csrf_token'] : '';
    if ($provided === null || $expected === '' || !hash_equals($expected, $provided)) {
        http_response_code(403);
        header('Content-Type: application/json');
        echo json_encode(['error' => 'CSRF token invalid']);
        exit;
    }
}

// Validasi payload restore: array subtitle dengan key start/end/text bertipe string
function validateSubtitlesArray($data)
{
    if (!is_array($data)) {
        return false;
    }
    foreach ($data as $item) {
        if (!is_array($item)) {
            return false;
        }
        if (!isset($item['start'], $item['end'], $item['text'])) {
            return false;
        }
        if (!is_string($item['start']) || !is_string($item['end']) || !is_string($item['text'])) {
            return false;
        }
    }
    return true;
}

// Path file version-history PER-SESSION: data/history_<session_id>.json
// (dulu global: data/version-history.json — dipakai sebagai arsip/migrasi saja).
function getHistoryFile()
{
    if (session_status() === PHP_SESSION_NONE) {
        session_start();
    }

    $dir = __DIR__ . '/data';
    if (!is_dir($dir)) {
        mkdir($dir, 0777, true);
    }

    $file = $dir . '/history_' . session_id() . '.json';

    // Migrasi ringan (copy-on-first-use): jika file session belum ada dan file
    // global lama ada, salin isi global lama sebagai isi awal file session
    // supaya history user tidak hilang. File global TIDAK dihapus (arsip lama).
    if (!file_exists($file)) {
        $legacyFile = __DIR__ . '/data/version-history.json';
        if (file_exists($legacyFile)) {
            $legacyData = null;
            $rh = fopen($legacyFile, 'r');
            if ($rh) {
                flock($rh, LOCK_SH);
                $raw = stream_get_contents($rh);
                flock($rh, LOCK_UN);
                fclose($rh);
                $decoded = json_decode($raw, true);
                if (is_array($decoded)) {
                    $legacyData = $decoded;
                }
            }
            if ($legacyData !== null) {
                // Mode 'c' + cek ukuran di dalam flock: aman TOCTOU, tidak
                // menimpa file yang dibuat request lain di antara cek dan tulis.
                $wh = fopen($file, 'c');
                if ($wh) {
                    flock($wh, LOCK_EX);
                    if (fstat($wh)['size'] === 0) {
                        fwrite($wh, json_encode($legacyData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
                        fflush($wh);
                    }
                    flock($wh, LOCK_UN);
                    fclose($wh);
                }
            }
        }
    }

    return $file;
}

function handleSingleRequest()
{
    if (isset($_FILES['subtitle_file']) && $_FILES['subtitle_file']['error'] == UPLOAD_ERR_OK) {
        $fileName = $_FILES['subtitle_file']['name'];
        $fileNameWithoutExtension = pathinfo($fileName, PATHINFO_FILENAME);
        $_SESSION['file_name'] = $fileNameWithoutExtension;
        $_SESSION['uploaded_file_name'] = $fileName;

        $fileContent = file_get_contents($_FILES['subtitle_file']['tmp_name']);
        $extension = strtolower(pathinfo($fileName, PATHINFO_EXTENSION));

        if ($extension == 'srt') {
            $_SESSION['subtitles'] = parseSrt($fileContent);
            $_SESSION['styles'] = [];
        } elseif ($extension == 'ass') {
            $parsedAss = parseAss($fileContent);
            $_SESSION['subtitles'] = $parsedAss['subtitles'];
            $_SESSION['styles'] = $parsedAss['styles'];
            $_SESSION['scriptInfo'] = $parsedAss['scriptInfo']; // Simpan Script Info
            $_SESSION['projectGarbage'] = $parsedAss['projectGarbage']; // Simpan Project Garbage
        } else {
            // Ekstensi tidak dikenal: jangan set session "berhasil" kosong
            $_SESSION['error'] = 'Unsupported file format. Use a .srt or .ass file.';
            header('Location: index.php');
            exit;
        }
    }

    // Memastikan kamus default
    if (!isset($_SESSION['dictionary']) || !is_array($_SESSION['dictionary'])) {
        $_SESSION['dictionary'] = loadDictionaryFromJson();
    }

    if (isset($_POST['add_to_dictionary'])) {
        validateCsrf();
        $key = trim($_POST['key']);
        $value = trim($_POST['value']);
        if (!empty($key) && !empty($value)) {
            $_SESSION['dictionary'][$key] = $value;
            saveDictionaryToJson($_SESSION['dictionary']); // Simpan ke JSON
        }
    }

    if (isset($_POST['remove_from_dictionary'])) {
        validateCsrf();
        $key_to_remove = $_POST['remove_from_dictionary'];
        if (is_string($key_to_remove) && array_key_exists($key_to_remove, $_SESSION['dictionary'])) {
            $value_to_restore = $_SESSION['dictionary'][$key_to_remove];
            foreach ($_SESSION['subtitles'] as &$subtitle) {
                $subtitle['text'] = str_replace($value_to_restore, $key_to_remove, $subtitle['text']);
            }
            unset($_SESSION['dictionary'][$key_to_remove]);
            saveDictionaryToJson($_SESSION['dictionary']); // Simpan ke JSON
        }
    }

    if (isset($_POST['download'])) {
        validateCsrf();
        $format = $_POST['format'] ?? '';
        if (!in_array($format, ['srt', 'ass', 'vtt', 'sbv', 'txt'], true)) {
            die('Invalid format');
        }
        if (!isset($_SESSION['subtitles']) || !is_array($_SESSION['subtitles'])) {
            // Tidak ada subtitle di session: jangan lanjut convertToSrt (fatal undefined index)
            $_SESSION['error'] = 'No subtitle file uploaded. Please upload a .srt or .ass file first.';
            header('Location: index.php');
            exit;
        }
        $subtitles = $_SESSION['subtitles'];
        $originalFileName = pathinfo($_SESSION['uploaded_file_name'], PATHINFO_FILENAME);
        $subtitleType = $_POST['subtitle_type'] ?? 'anime';  // Default to anime if not set
        if (!in_array($subtitleType, ['anime', 'movie', 'none'], true)) {
            $subtitleType = 'anime';
        }
        $includeTiming = isset($_POST['include_timing']) && $_POST['include_timing'] === '1';

        if ($format === 'srt') {
            $content = convertToSrt($subtitles);
            $fileName = $originalFileName . '.srt';
            header('Content-Type: text/srt');
        } elseif ($format === 'ass') {
            $styles = $_SESSION['styles'] ?? [];
            $scriptInfo = $_SESSION['scriptInfo'] ?? '';
            $projectGarbage = $_SESSION['projectGarbage'] ?? '';
            $content = convertToAss($subtitles, $subtitleType, $styles, $scriptInfo, $projectGarbage); // Pass subtitle type
            $fileName = $originalFileName . '.ass';
            header('Content-Type: application/x-ansi');
        } elseif ($format === 'vtt') {
            $content = convertToVtt($subtitles);
            $fileName = $originalFileName . '.vtt';
            header('Content-Type: text/vtt');
        } elseif ($format === 'sbv') {
            $content = convertToSbv($subtitles);
            $fileName = $originalFileName . '.sbv';
            header('Content-Type: text/plain');
        } elseif ($format === 'txt') {
            $content = convertToTxt($subtitles, $includeTiming);
            $fileName = $originalFileName . '.txt';
            header('Content-Type: text/plain');
        }

        // Bersihkan output buffer
        while (ob_get_level() > 0) {
            ob_end_clean();
        }

        header('Content-Disposition: attachment; filename="' . $fileName . '"');
        header('Content-Length: ' . strlen($content));
        echo $content;
        exit;
    }

    if (isset($_POST['clear_session'])) {
        validateCsrf();
        $_SESSION = [];
        session_unset();
        session_regenerate_id(true);
        session_destroy();
        setcookie(session_name(), '', time() - 3600, '/');
        header("Location: index.php");
        exit;
    }

    if (isset($_POST['restore_subtitles'])) {
        validateCsrf();
        $data = json_decode($_POST['restore_subtitles'], true);
        if (json_last_error() === JSON_ERROR_NONE && validateSubtitlesArray($data)) {
            $_SESSION['subtitles'] = $data;
            echo json_encode(['success' => true]);
            exit;
        }
        echo json_encode(['success' => false, 'error' => 'Invalid data']);
        exit;
    }

    if (isset($_POST['shift_timing'])) {
        validateCsrf();
        if (!isset($_SESSION['subtitles']) || !is_array($_SESSION['subtitles'])) {
            echo json_encode(['success' => false]);
            exit;
        }
        $offsetMs = intval($_POST['shift_timing']);
        foreach ($_SESSION['subtitles'] as &$sub) {
            $sub['start'] = adjustTimestampSrt($sub['start'], $offsetMs);
            $sub['end'] = adjustTimestampSrt($sub['end'], $offsetMs);
        }
        echo json_encode(['success' => true, 'subtitles' => $_SESSION['subtitles']]);
        exit;
    }

    if (isset($_POST['scale_timing'])) {
        validateCsrf();
        if (!isset($_SESSION['subtitles']) || !is_array($_SESSION['subtitles'])) {
            echo json_encode(['success' => false]);
            exit;
        }
        $ratio = floatval($_POST['scale_timing']);
        if ($ratio <= 0) { echo json_encode(['success' => false]); exit; }
        foreach ($_SESSION['subtitles'] as &$sub) {
            $startSec = srtTimestampToSeconds($sub['start']);
            $endSec = srtTimestampToSeconds($sub['end']);
            $sub['start'] = secondsToSrtTimestamp($startSec * $ratio);
            $sub['end'] = secondsToSrtTimestamp($endSec * $ratio);
        }
        echo json_encode(['success' => true, 'subtitles' => $_SESSION['subtitles']]);
        exit;
    }
}

function srtTimestampToSeconds($ts) {
    if (preg_match('/^\s*(\d+):(\d{1,2}):(\d{1,2})([.,])(\d{1,3})\s*$/', (string)$ts, $m)) {
        $hours = intval($m[1]);
        $minutes = intval($m[2]);
        $seconds = intval($m[3]);
        $frac = $m[5];
        if (strlen($frac) === 3) {
            $ms = intval($frac);
        } elseif (strlen($frac) === 2) {
            $ms = intval($frac) * 10;
        } else {
            $ms = intval($frac) * 100;
        }
        return $hours * 3600 + $minutes * 60 + $seconds + $ms / 1000;
    }
    return 0;
}

function secondsToSrtTimestamp($sec) {
    $totalMs = (int)round(max(0, $sec) * 1000);
    $h = intdiv($totalMs, 3600000);
    $m = intdiv($totalMs % 3600000, 60000);
    $s = intdiv($totalMs % 60000, 1000);
    $ms = $totalMs % 1000;
    return sprintf('%02d:%02d:%02d,%03d', $h, $m, $s, $ms);
}

function adjustTimestampSrt($ts, $offsetMs) {
    $totalMs = srtTimestampToSeconds($ts) * 1000 + $offsetMs;
    return secondsToSrtTimestamp(max(0, $totalMs / 1000));
}

function handleBatchRequest()
{
    // Proses unggahan banyak file
    if (isset($_FILES['subtitle_files'])) {
        $batchFiles = [];
        foreach ($_FILES['subtitle_files']['error'] as $index => $error) {
            if ($error == UPLOAD_ERR_OK) {
                $fileName = $_FILES['subtitle_files']['name'][$index];
                $tmpName = $_FILES['subtitle_files']['tmp_name'][$index];
                $extension = strtolower(pathinfo($fileName, PATHINFO_EXTENSION));
                $fileContent = file_get_contents($tmpName);

                if ($extension == 'srt') {
                    $subtitles = parseSrt($fileContent);
                    $batchFiles[] = [
                        'uploaded_file_name' => $fileName,
                        'file_name'          => pathinfo($fileName, PATHINFO_FILENAME),
                        'extension'          => $extension,
                        'subtitles'          => $subtitles,
                        'styles'             => [],
                        'format'             => 'srt'
                    ];
                } elseif ($extension == 'ass') {
                    $parsedAss = parseAss($fileContent);
                    $batchFiles[] = [
                        'uploaded_file_name' => $fileName,
                        'file_name'          => pathinfo($fileName, PATHINFO_FILENAME),
                        'extension'          => $extension,
                        'subtitles'          => $parsedAss['subtitles'],
                        'styles'             => $parsedAss['styles'],
                        'scriptInfo'         => $parsedAss['scriptInfo'],
                        'projectGarbage'     => $parsedAss['projectGarbage'],
                        'format'             => 'ass'
                    ];
                }
            }
        }
        $_SESSION['batch_files'] = $batchFiles;

        foreach ($_SESSION['batch_files'] as &$file) {
            $file['log_file'] = __DIR__ . '/content/logs/' . preg_replace(['/[^\w\s\-+\[\]]/', '/\s+\./'], [' ', '.'], $file['file_name']) . '.log';
        }
        unset($file); // Hapus reference
    }

    // Proses download batch (mengemas file-file hasil konversi ke ZIP)
    if (isset($_POST['batch_download'])) {
        validateCsrf();
        $selectedFormat = $_POST['format'] ?? '';
        if (!in_array($selectedFormat, ['srt', 'ass', 'vtt', 'sbv', 'txt'], true)) {
            http_response_code(400);
            echo json_encode(['success' => false, 'error' => 'Invalid format']);
            exit;
        }
        $subtitleType = $_POST['subtitle_type'] ?? 'anime';
        if (!in_array($subtitleType, ['anime', 'movie', 'none'], true)) {
            $subtitleType = 'anime';
        }
        $batchFiles = $_SESSION['batch_files'] ?? [];
        if (!empty($batchFiles)) {
            $zip = new ZipArchive();

            // Nama file zip yang benar-benar unik
            $zipFileName = 'batch_converted_' . time() . '.zip';

            // Buat file temporer
            $tmpFile = tempnam(sys_get_temp_dir(), 'zip');
            if ($zip->open($tmpFile, ZipArchive::CREATE | ZipArchive::OVERWRITE) === TRUE) {
                foreach ($batchFiles as $file) {
                    $originalFileName = $file['file_name'];
                    $subtitles = $file['subtitles'];
                    if ($selectedFormat === 'srt') {
                        $content = convertToSrt($subtitles);
                        $ext = 'srt';
                    } elseif ($selectedFormat === 'ass') {
                        $styles = $file['styles'] ?? [];
                        $scriptInfo = $file['scriptInfo'] ?? '';
                        $projectGarbage = $file['projectGarbage'] ?? '';
                        $content = convertToAss($subtitles, $subtitleType, $styles, $scriptInfo, $projectGarbage);
                        $ext = 'ass';
                    } elseif ($selectedFormat === 'vtt') {
                        $content = convertToVtt($subtitles);
                        $ext = 'vtt';
                    } elseif ($selectedFormat === 'sbv') {
                        $content = convertToSbv($subtitles);
                        $ext = 'sbv';
                    } elseif ($selectedFormat === 'txt') {
                        $content = convertToTxt($subtitles, true);
                        $ext = 'txt';
                    }
                    $fileName = $originalFileName . '.' . $ext;
                    $zip->addFromString($fileName, $content);
                }
                $zip->close();

                // Bersihkan output buffer
                while (ob_get_level() > 0) {
                    ob_end_clean();
                }

                // Pastikan belum ada output HTML sebelum header
                header('Content-Type: application/zip');
                header('Content-Disposition: attachment; filename="' . $zipFileName . '"');
                header('Content-Length: ' . filesize($tmpFile));
                readfile($tmpFile);
                unlink($tmpFile);
                exit;
            }
        }
    }

    // Pastikan kamus default
    if (!isset($_SESSION['dictionary']) || !is_array($_SESSION['dictionary'])) {
        $_SESSION['dictionary'] = loadDictionaryFromJson();
    }

    // Pastikan version history (file-based) — scoped PER-SESSION
    $historyFile = getHistoryFile();
    $historyDir = dirname($historyFile);
    if (!is_dir($historyDir)) {
        mkdir($historyDir, 0777, true);
    }

    // Init aman TOCTOU: fopen mode 'c' membuat file jika belum ada tanpa
    // memotong isi; keputusan init diambil DI DALAM flock (cek ukuran file),
    // sehingga dua request bersamaan tidak saling menimpa/korup.
    $fh = fopen($historyFile, 'c');
    if ($fh) {
        flock($fh, LOCK_EX);
        if (fstat($fh)['size'] === 0) {
            $initData = ['next_id' => 1, 'entries' => []];
            if (isset($_SESSION['subtitles'])) {
                $initData['entries'][] = [
                    'id' => 1,
                    'timestamp' => date('Y-m-d H:i:s'),
                    'label' => 'Initial state',
                    'type' => 'auto',
                    'subtitles' => $_SESSION['subtitles'],
                    'file_index' => -1
                ];
                $initData['next_id'] = 2;
            }
            ftruncate($fh, 0);
            rewind($fh);
            fwrite($fh, json_encode($initData, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
            fflush($fh);
        }
        flock($fh, LOCK_UN);
        fclose($fh);
    }

    // Proses penambahan/menghapus data kamus
    if (isset($_POST['add_to_dictionary'])) {
        validateCsrf();
        $key = trim($_POST['key']);
        $value = trim($_POST['value']);
        if (!empty($key) && !empty($value)) {
            $_SESSION['dictionary'][$key] = $value;
            saveDictionaryToJson($_SESSION['dictionary']);
        }
    }

    if (isset($_POST['remove_from_dictionary'])) {
        validateCsrf();
        $key_to_remove = $_POST['remove_from_dictionary'];
        if (is_string($key_to_remove) && array_key_exists($key_to_remove, $_SESSION['dictionary'])) {
            $value_to_restore = $_SESSION['dictionary'][$key_to_remove];
            if (isset($_SESSION['batch_files'])) {
                foreach ($_SESSION['batch_files'] as &$file) {
                    foreach ($file['subtitles'] as &$subtitle) {
                        $subtitle['text'] = str_replace($value_to_restore, $key_to_remove, $subtitle['text']);
                    }
                }
            }
            unset($_SESSION['dictionary'][$key_to_remove]);
            saveDictionaryToJson($_SESSION['dictionary']);
        }
    }

    if (isset($_POST['clear_session'])) {
        validateCsrf();
        $_SESSION = [];
        session_unset();
        session_regenerate_id(true);
        session_destroy();
        setcookie(session_name(), '', time() - 3600, '/');
        header("Location: index.php");
        exit;
    }

    if (isset($_POST['restore_subtitles_batch'])) {
        validateCsrf();
        $data = json_decode($_POST['restore_subtitles_batch'], true);
        $fileIndex = intval($_POST['file_index'] ?? -1);
        if (json_last_error() === JSON_ERROR_NONE && validateSubtitlesArray($data) && isset($_SESSION['batch_files'][$fileIndex])) {
            $_SESSION['batch_files'][$fileIndex]['subtitles'] = $data;
            echo json_encode(['success' => true]);
            exit;
        }
        echo json_encode(['success' => false, 'error' => 'Invalid data']);
        exit;
    }

    if (isset($_POST['shift_timing'])) {
        validateCsrf();
        $fileIndex = intval($_POST['file_index'] ?? -1);
        $offsetMs = intval($_POST['shift_timing']);
        if (isset($_SESSION['batch_files'][$fileIndex]['subtitles']) && is_array($_SESSION['batch_files'][$fileIndex]['subtitles'])) {
            foreach ($_SESSION['batch_files'][$fileIndex]['subtitles'] as &$sub) {
                $sub['start'] = adjustTimestampSrt($sub['start'], $offsetMs);
                $sub['end'] = adjustTimestampSrt($sub['end'], $offsetMs);
            }
            echo json_encode(['success' => true, 'subtitles' => $_SESSION['batch_files'][$fileIndex]['subtitles']]);
            exit;
        }
        echo json_encode(['success' => false]);
        exit;
    }

    if (isset($_POST['scale_timing'])) {
        validateCsrf();
        $fileIndex = intval($_POST['file_index'] ?? -1);
        $ratio = floatval($_POST['scale_timing']);
        if ($ratio <= 0 || !isset($_SESSION['batch_files'][$fileIndex]['subtitles']) || !is_array($_SESSION['batch_files'][$fileIndex]['subtitles'])) {
            echo json_encode(['success' => false]); exit;
        }
        foreach ($_SESSION['batch_files'][$fileIndex]['subtitles'] as &$sub) {
            $sub['start'] = secondsToSrtTimestamp(srtTimestampToSeconds($sub['start']) * $ratio);
            $sub['end'] = secondsToSrtTimestamp(srtTimestampToSeconds($sub['end']) * $ratio);
        }
        echo json_encode(['success' => true, 'subtitles' => $_SESSION['batch_files'][$fileIndex]['subtitles']]);
        exit;
    }
}

function saveDictionaryToJson($dictionary, $filename = 'dictionary.json')
{
    $folder = __DIR__ . '/content/json/';

    // Pastikan folder ada
    if (!is_dir($folder)) {
        mkdir($folder, 0777, true);
    }

    // Salin dictionary untuk di-sort tanpa mengubah data asli di session
    $sortedDictionary = $dictionary;

    // Urutkan berdasarkan key secara ascending
    ksort($sortedDictionary, SORT_STRING | SORT_FLAG_CASE);

    // Simpan ke JSON secara atomic: tulis ke file .tmp dengan LOCK_EX,
    // lalu rename ke target (rename atomic di disk lokal). Dua request
    // bersamaan tidak akan pernah menimpa/korup file setengah jadi.
    $jsonData = json_encode($sortedDictionary, JSON_PRETTY_PRINT);
    if ($jsonData === false) {
        return;
    }

    $path = $folder . $filename;
    $tmpPath = $path . '.tmp';
    if (file_put_contents($tmpPath, $jsonData, LOCK_EX) === false) {
        return;
    }
    if (!rename($tmpPath, $path)) {
        // Fallback (mis. Windows menolak menimpa target yang ada):
        // hapus target lalu coba rename sekali lagi.
        @unlink($path);
        @rename($tmpPath, $path);
    }
}

function loadDictionaryFromJson($filename = 'dictionary.json')
{
    $folder = __DIR__ . '/content/json/'; // Folder tempat file JSON disimpan
    $filePath = $folder . $filename;
    if (file_exists($filePath)) {
        $jsonData = file_get_contents($filePath);
        $data = json_decode($jsonData, true);
        return is_array($data) ? $data : [];
    }
    return [];
}

// Normalisasi timestamp ke format SRT standar (00:00:00,000):
// - jam dipad ke 2 digit, pemisah desimal '.' -> ','
// - pecahan dipad/dipotong ke tepat 3 digit ('15' -> '150', '1523' -> '152')
function normalizeSrtTimestamp($ts)
{
    if (preg_match('/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/', trim((string)$ts), $m)) {
        $frac = str_pad(substr($m[4], 0, 3), 3, '0', STR_PAD_RIGHT);
        return sprintf('%02d:%02d:%02d,%s', $m[1], $m[2], $m[3], $frac);
    }
    return $ts; // sudah valid atau tidak dikenali: kembalikan apa adanya
}

function parseSrt($content)
{
    $lines = explode("\n", $content);
    $subtitles = [];
    $index = 0;

    while ($index < count($lines)) {
        $index++; // Skip number line
        if (isset($lines[$index]) && preg_match('/(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}) --> (\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})/', $lines[$index], $matches)) {
            $start = normalizeSrtTimestamp($matches[1]);
            $end = normalizeSrtTimestamp($matches[2]);
            $index++;
            $text = '';
            while (isset($lines[$index]) && trim($lines[$index]) !== '') {
                $text .= $lines[$index] . "\n";
                $index++;
            }
            $subtitles[] = [
                'start' => $start,
                'end' => $end,
                'text' => trim($text)
            ];
        }
        $index++;
    }
    return $subtitles;
}

function parseAss($content)
{
    $lines = explode("\n", $content);
    $subtitles = [];
    $styles = [];
    $scriptInfo = [];
    $projectGarbage = [];

    $inScriptInfoSection = false;
    $inProjectGarbageSection = false;
    $inStylesSection = false;

    foreach ($lines as $line) {
        // Memasukkan bagian Script Info
        if (strpos($line, '[Script Info]') !== false) {
            $inScriptInfoSection = true;
            $inProjectGarbageSection = false;
            $inStylesSection = false;
            continue;
        }

        // Memasukkan bagian Aegisub Project Garbage
        if (strpos($line, '[Aegisub Project Garbage]') !== false) {
            $inScriptInfoSection = false;
            $inProjectGarbageSection = true;
            $inStylesSection = false;
            continue;
        }

        // Memasukkan bagian Styles
        if (strpos($line, '[V4+ Styles]') !== false) {
            $inScriptInfoSection = false;
            $inProjectGarbageSection = false;
            $inStylesSection = true;
            continue;
        }

        if ($inScriptInfoSection) {
            $scriptInfo[] = $line;
        }

        if ($inProjectGarbageSection) {
            $projectGarbage[] = $line;
        }

        if ($inStylesSection && strpos($line, 'Style:') === 0) {
            $styles[] = $line;
        }

        // Memasukkan bagian subtitle (Dialogue)
        if (strpos($line, 'Dialogue:') === 0) {
            $parts = explode(',', $line, 10);
            if (count($parts) < 10) continue;
            $start = $parts[1];
            $end = $parts[2];
            $style = $parts[3];
            $text = $parts[9];
            $subtitles[] = [
                'start' => $start,
                'end' => $end,
                'style' => $style,
                'text' => trim($text)
            ];
        }
    }

    return [
        'subtitles' => $subtitles,
        'styles' => $styles,
        'scriptInfo' => implode("\n", $scriptInfo),
        'projectGarbage' => implode("\n", $projectGarbage)
    ];
}

/**
 * Mode naturalisasi untuk satu baris subtitle.
 *
 * Teks hasil editan manual user adalah source of truth (prinsip: autofix
 * tidak boleh menimpa editan eksplisit user). Baris yang ditandai 'edited'
 * tidak pernah di-apply paksa:
 *  - context 'display' (kolom modified): saran tetap ditampilkan sebagai
 *    underline .suggestion, teks asli editan user dipertahankan.
 *  - context 'export' (download/konversi): teks user dipakai mentah-mentah.
 *
 * @param mixed $subtitle Baris subtitle (array) dari session.
 * @param string $context 'display' atau 'export'.
 * @return string 'apply' | 'suggest' | 'off'
 */
function naturalizer_line_mode($subtitle, string $context = 'display'): string
{
    if (!is_array($subtitle)) {
        return 'apply';
    }
    // User memilih eksplisit memakai teks ori: tidak dinaturalisasi di mana pun
    if (!empty($subtitle['use_original'])) {
        return 'off';
    }
    if (!empty($subtitle['edited'])) {
        return $context === 'export' ? 'off' : 'suggest';
    }
    return 'apply';
}

/**
 * Konversi tag format dasar ASS untuk tampilan HTML (kolom Modified, respons AJAX).
 * STATEFUL semantik ASS: tag berlaku sampai akhir baris, jadi "{\i1}teks..."
 * (tanpa penutup) tetap italic sampai akhir — bukan dibuang.
 * Tag sisa dibuang; \N/\n -> <br>, \h -> spasi. Jangan dipakai untuk ekspor.
 */
function assTagsToDisplay($text)
{
    $text = (string) $text;
    $openMap = ['i' => '<i>', 'b' => '<b>', 'u' => '<u>', 's' => '<s>'];
    $closeMap = ['i' => '</i>', 'b' => '</b>', 'u' => '</u>', 's' => '</s>'];
    $open = [];

    $parts = preg_split('/(\{\\\\[^}]*\})/', $text, -1, PREG_SPLIT_DELIM_CAPTURE);
    $out = '';
    foreach ($parts as $tok) {
        if ($tok === '' || $tok === null) {
            continue;
        }
        if (preg_match('/^\{\\\\[^}]*\}$/', $tok) === 1) {
            // Hanya tag \i, \b, \u, \s dengan nilai digit (hindari \fs, \bord, \shad, dst)
            if (preg_match_all('/\\\\([ibus])(\d*)(?![a-zA-Z0-9])/i', $tok, $mm, PREG_SET_ORDER)) {
                foreach ($mm as $m) {
                    $t = strtolower($m[1]);
                    $v = $m[2];
                    $on = ($v !== '' && ($v === '1' || (int) $v > 1));
                    $pos = array_search($t, $open, true);
                    if ($on && $pos === false) {
                        $out .= $openMap[$t];
                        $open[] = $t;
                    } elseif (!$on && $pos !== false) {
                        for ($e = count($open) - 1; $e >= $pos; $e--) {
                            $out .= $closeMap[$open[$e]];
                        }
                        array_splice($open, $pos);
                        for ($r = 0; $r < count($open); $r++) {
                            $out .= $openMap[$open[$r]];
                        }
                    }
                }
            }
            continue;
        }
        $out .= $tok;
    }
    for ($e = count($open) - 1; $e >= 0; $e--) {
        $out .= $closeMap[$open[$e]];
    }

    // Hard break & hard space
    $out = str_replace(['\\N', '\\n'], '<br>', $out);
    $out = str_replace('\\h', ' ', $out);
    return $out;
}

// Proses penggantian kata berdasarkan kamus (single-pass, sadar konteks)
// $mode: 'apply'  = ganti teks (perilaku lama, highlight opsional)
//        'suggest' = teks asli dipertahankan, match diberi underline saran
//        'off'    = teks dikembalikan tanpa diubah
function replaceWords($text, $applyHighlight = true, ?array $dictionary = null, string $mode = 'apply')
{
    if ($mode === 'off') {
        return $text;
    }

    if ($dictionary === null) {
        $dictionary = $_SESSION['dictionary'] ?? null;
    }
    if (empty($dictionary) || !is_array($dictionary)) {
        return $text;
    }

    $text = (string) $text;
    $matches = naturalizer_matches($text, $dictionary);
    if (empty($matches)) {
        return $text;
    }

    // Bangun output dari teks asli memakai byte offset (hasil replacement tidak discan ulang)
    $result = '';
    $cursor = 0;
    foreach ($matches as $match) {
        $start = (int) $match['start'];
        $length = (int) $match['length'];
        if ($start < $cursor) {
            continue; // jaga-jaga agar tidak ada overlap
        }

        $result .= substr($text, $cursor, $start - $cursor);

        if ($match['replacement'] === $match['original']) {
            $result .= substr($text, $start, $length);
        } elseif ($mode === 'suggest') {
            // Teks asli dipertahankan; saran hanya ditandai sebagai underline
            $result .= '<span class="suggestion" data-suggestion="'
                . htmlspecialchars($match['replacement'], ENT_QUOTES, 'UTF-8')
                . '">' . substr($text, $start, $length) . '</span>';
        } elseif ($applyHighlight === true) {
            $result .= '<span class="highlight">' . htmlspecialchars($match['replacement'], ENT_QUOTES, 'UTF-8') . '</span>';
        } else {
            $result .= $match['replacement'];
        }

        $cursor = $start + $length;
    }
    $result .= substr($text, $cursor);

    return $result;
}

// Fungsi untuk mengonversi subtitle menjadi format SRT
function convertToSrt($subtitles)
{
    $srt = "";
    foreach ($subtitles as $index => $subtitle) {
        $srt .= ($index + 1) . "\n";
        $start = convertTimeToSrt($subtitle['start']);
        $end = convertTimeToSrt($subtitle['end']);
        $textWithReplacements = replaceWords($subtitle['text'], false, null, naturalizer_line_mode($subtitle, 'export'));

        // Tambahkan penggantian tag italic dari ASS ke format HTML yang sesuai untuk SRT
        $textWithReplacements = str_replace('{\\i1}', '<i>', $textWithReplacements);
        $textWithReplacements = str_replace('{\\i0}', '</i>', $textWithReplacements);
        $textWithReplacements = str_replace('{\\i}', '</i>', $textWithReplacements); // Menangani kasus {\i} yang seharusnya menjadi </i>

        $srt .= $start . ' --> ' . $end . "\n";
        $srt .= $textWithReplacements . "\n\n";
    }
    return trim($srt);
}

function convertTimeToSrt($time)
{
    // Jika waktu berasal dari ASS (format: 0:00:06.15)
    if (strpos($time, '.') !== false) {
        $timeParts = explode('.', $time);
        $timeInSec = $timeParts[0]; // Ambil bagian jam:menit:detik
        // Ambil pecahan, normalisasi ke tepat 3 digit ms ('15' -> '150', '1523' -> '152', '5' -> '500')
        $frac = isset($timeParts[1]) ? (string)$timeParts[1] : '0';
        $ms = str_pad(substr($frac, 0, 3), 3, '0', STR_PAD_RIGHT);

        // Tambahkan digit 0 di depan jam jika hanya ada satu digit
        if (strlen($timeInSec) < 8) { // Format jam:menit:detik harus memiliki 8 karakter (misal: 00:00:00)
            $timeInSec = '0' . $timeInSec;
        }

        return $timeInSec . ',' . $ms; // Kembalikan dalam format SRT
    }

    // Jika waktu sudah dalam format SRT (00:00:01,000), kembalikan langsung
    return $time;
}

function convertToAss($subtitles, $subtitleType, $styles = [], $scriptInfo = '', $projectGarbage = '')
{
    // Jamin nilai subtitle type valid; selain anime/movie/none fallback ke anime
    if (!in_array($subtitleType, ['anime', 'movie', 'none'], true)) {
        $subtitleType = 'anime';
    }

    $ass = "[Script Info]\n";

    // Check if styles exist and include script info
    if (!empty($styles)) {
        $ass .= $scriptInfo . "\n";  // Include the Script Info from the original file
    } else {
        // Anime-specific header information (when no styles are present)
        if ($subtitleType === 'anime') {
            $ass .= "; Script generated by Aegisub 3.4.2\n";
            $ass .= "; http://www.aegisub.org/\n";
            $ass .= "Title: Default Aegisub file\n";
            $ass .= "ScriptType: v4.00+\n";
            $ass .= "WrapStyle: 0\n";
            $ass .= "ScaledBorderAndShadow: yes\n\n";
        } elseif ($subtitleType === 'movie') {
            // Movie-specific header information
            $ass .= "; Script generated by Aegisub 3.4.2\n";
            $ass .= "; http://www.aegisub.org/\n";
            $ass .= "Title: Default Aegisub file\n";
            $ass .= "ScriptType: v4.00+\n";
            $ass .= "WrapStyle: 0\n";
            $ass .= "ScaledBorderAndShadow: yes\n";
            $ass .= "YCbCr Matrix: TV.709\n"; // Movie-specific info
            $ass .= "PlayResX: 1280\n";      // Movie-specific resolution
            $ass .= "PlayResY: 720\n\n";    // Movie-specific resolution
        }
    }

    $ass .= "[Aegisub Project Garbage]\n";
    $ass .= $projectGarbage . "\n"; // Use project garbage info from the file

    $ass .= "[V4+ Styles]\n";
    $ass .= "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n";
    // Default style if no styles are present
    if ($subtitleType === 'anime') {
        $ass .= "Style: Default,GosmickSans,75,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2.5,2,2,15,15,55,1\n";
        $ass .= "Style: Atas,GosmickSans,75,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2.5,2,8,15,15,55,1\n";
        $ass .= "Style: Red PK,GosmickSans,75,&H000000DD,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2.5,2,8,15,15,55,1\n";
        $ass .= "Style: Signs,GosmickSans,75,&H00323232,&H000000FF,&H00EEEEEE,&H00000000,-1,0,0,0,100,100,0,0,1,2.5,2,5,10,10,55,1\n";
        $ass .= "Style: Outline,GosmickSans,75,&H00FFFFFF,&H000000FF,&H000000D7,&H00000000,-1,0,0,0,100,100,0,0,1,2.5,2,2,10,10,55,1\n";
    } elseif ($subtitleType === 'movie') {
        $ass .= "Style: Default,Panefresco 800wt,50,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,1.5,2,15,15,55,1\n";
    } elseif ($subtitleType === 'none') {
        if (!empty($styles)) {
            foreach ($styles as $style) {
                $ass .= $style . "\n";
            }
        } else {
            // Sumber tanpa style (mis. SRT): fallback ke style default agar file ASS tetap valid
            $ass .= "Style: Default,GosmickSans,75,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2.5,2,2,15,15,55,1\n";
        }
    }

    $ass .= "\n[Events]\n";
    $ass .= "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n";
    foreach ($subtitles as $subtitle) {
        $start = convertTimeToAss($subtitle['start']);
        $end = convertTimeToAss($subtitle['end']);
        $style = $subtitle['style'] ?? 'Default';
        $text = replaceWords($subtitle['text'], false, null, naturalizer_line_mode($subtitle, 'export')); // No highlight applied

        // Replace <i> with {\i1} and </i> with {\i}
        $text = preg_replace('/<i>(.*?)<\/i>/', '{\i1}$1{\i}', $text);

        // Replace newlines with \N and ensure text stays on one line
        $text = str_replace("\n", "\\N", $text);
        $text = str_replace("\r", "", $text); // Remove carriage return characters if any

        $ass .= "Dialogue: 0,$start,$end,$style,,0,0,0,,$text\n";
    }

    return $ass;
}

function convertTimeToAss($time)
{
    // Jika waktu berasal dari SRT (format: 00:00:01,000)
    if (strpos($time, ',') !== false) {
        list($timePart, $milliseconds) = explode(',', $time);
        $milliseconds = (int)$milliseconds;
        list($hours, $minutes, $seconds) = explode(':', $timePart);

        // Total centiseconds dalam satu komputasi integer agar rollover cascade
        $totalCs = ((int)$hours * 3600 + (int)$minutes * 60 + (int)$seconds) * 100
            + (int)round($milliseconds / 10);
        $hours = intdiv($totalCs, 360000);
        $minutes = intdiv($totalCs % 360000, 6000);
        $seconds = intdiv($totalCs % 6000, 100);
        $centiseconds = $totalCs % 100;

        return sprintf('%d:%02d:%02d.%02d', $hours, $minutes, $seconds, $centiseconds);
    }
    // Jika sudah dalam format ASS, kembalikan langsung
    return $time;
}

function loadIndonesianDictionary()
{
    $filePath = __DIR__ . '/content/json/id-words.txt';

    // Jika file tidak ditemukan, return null khusus
    if (!file_exists($filePath)) {
        error_log("Kamus bahasa Indonesia tidak ditemukan di: " . realpath(dirname($filePath)));
        return null; // Kembalikan null bukan array kosong
    }

    $words = file($filePath, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);

    if (empty($words)) {
        error_log("Kamus bahasa Indonesia kosong atau tidak valid");
        return null;
    }

    return array_flip($words);
}

function highlightIndonesiaWords($text, $lineNumber = null, $logFile = null, $currentFileIndex = null)
{
    // Jika highlight dinonaktifkan, kembalikan teks asli
    if (!ENABLE_WORD_HIGHLIGHT || !ENABLE_NON_INDONESIAN_WORD_LOGGING) {
        return htmlspecialchars($text);
    }
    
    // Use parameter if provided, otherwise try from session, otherwise default to single
    if ($currentFileIndex === null) {
        $currentFileIndex = $_SESSION['current_file_index'] ?? null;
    }

    static $stemmer = null;
    static $indonesianWords = null;
    static $dictionaryExists = false;

    if ($stemmer === null) {
        $stemmer = new \Sastrawi\Stemmer\StemmerFactory();
        $stemmer = $stemmer->createStemmer();
        $indonesianWords = loadIndonesianDictionary();
        $dictionaryExists = ($indonesianWords !== null);
    }

    // Jika kamus tidak ada, kembalikan teks asli tanpa highlight
    if (!$dictionaryExists) {
        return htmlspecialchars($text);
    }

    // Inisialisasi session untuk menyimpan kata tidak dikenal
    if (!isset($_SESSION['non_indonesian_words'])) {
        $_SESSION['non_indonesian_words'] = [];
    }

    $specialCharsPattern = '/(\\\\[NnHh]|\\R|\{\\.*?\})/';
    $parts = preg_split($specialCharsPattern, $text, -1, PREG_SPLIT_DELIM_CAPTURE);

    $result = '';

    foreach ($parts as $part) {
        if (preg_match($specialCharsPattern, $part)) {
            $result .= $part;
            continue;
        }

        $tokens = preg_split('/([^\p{L}\p{N}]+)/u', $part, -1, PREG_SPLIT_DELIM_CAPTURE);

        foreach ($tokens as $token) {
            if (empty(trim($token))) {
                $result .= $token;
                continue;
            }

            if (preg_match('/^\p{N}+$/u', $token)) {
                $result .= $token;
                continue;
            }

            if (preg_match('/^\p{L}+$/u', $token)) {
                $lowerToken = mb_strtolower($token, 'UTF-8');
                $stemmed = $stemmer->stem($lowerToken);

                if (!isset($indonesianWords[$stemmed]) && !isset($indonesianWords[$lowerToken])) {
                    $result .= '<span class="non-indonesian-word" title="Unrecognized word">' .
                        htmlspecialchars($token) . '</span>';

                    // Simpan kata tidak dikenal dengan key yang unik
                    if ($lineNumber !== null) {
                        $fileKey = $currentFileIndex !== null ? 'file_' . $currentFileIndex : 'single';
                        if (!isset($_SESSION['non_indonesian_words'][$fileKey])) {
                            $_SESSION['non_indonesian_words'][$fileKey] = [];
                        }

                        // Gunakan kombinasi unik untuk key
                        $uniqueKey = $token . '|' . $lineNumber . '|' . $fileKey;
                        $_SESSION['non_indonesian_words'][$fileKey][$uniqueKey] = [
                            'line' => $lineNumber,
                            'word' => $token,
                            'file_name' => $currentFileIndex !== null ?
                                $_SESSION['batch_files'][$currentFileIndex]['file_name'] : ($_SESSION['file_name'] ?? 'unknown')
                        ];
                    }
                } else {
                    $result .= htmlspecialchars($token);
                }
            } else {
                $result .= htmlspecialchars($token);
            }
        }
    }

    return $result;
}

function logIndonesiaWords($text, $lineNumber, $logFile = null)
{
    // Jika logging disabled ATAU highlight disabled, langsung return
    if ((defined('ENABLE_NON_INDONESIAN_WORD_LOGGING') && !ENABLE_NON_INDONESIAN_WORD_LOGGING) ||
        (defined('ENABLE_WORD_HIGHLIGHT') && !ENABLE_WORD_HIGHLIGHT)
    ) {
        return;
    }

    static $stemmer = null;
    static $indonesianWords = null;
    static $dictionaryExists = false;
    static $loggedEntries = [];

    if ($stemmer === null) {
        $stemmer = new \Sastrawi\Stemmer\StemmerFactory();
        $stemmer = $stemmer->createStemmer();
        $indonesianWords = loadIndonesianDictionary();
        $dictionaryExists = ($indonesianWords !== null);
    }

    // Jika kamus tidak ada, jangan lakukan logging
    if (!$dictionaryExists) {
        return;
    }

    // Jika tidak ada nama file log spesifik, gunakan default
    if ($logFile === null) {
        $fileName = $_SESSION['file_name'] ?? 'unknown';
        $logFile = __DIR__ . '/content/logs/' . preg_replace(['/[^\w\s\-+\[\]]/', '/\s+\./'], [' ', '.'], $fileName) . '.log';
    }

    // Baca log yang sudah ada
    if (file_exists($logFile)) {
        $loggedEntries = array_flip(file($logFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES));
    }

    $specialCharsPattern = '/(\\\\[NnHh]|\\R|\{\\.*?\})/';
    $parts = preg_split($specialCharsPattern, $text, -1, PREG_SPLIT_DELIM_CAPTURE);

    $newEntries = [];

    foreach ($parts as $part) {
        if (preg_match($specialCharsPattern, $part)) {
            continue;
        }

        $tokens = preg_split('/([^\p{L}\p{N}]+)/u', $part, -1, PREG_SPLIT_DELIM_CAPTURE);

        foreach ($tokens as $token) {
            if (empty(trim($token)) || preg_match('/^\p{N}+$/u', $token)) {
                continue;
            }

            if (preg_match('/^\p{L}+$/u', $token)) {
                $stemmed = $stemmer->stem(mb_strtolower($token, 'UTF-8'));

                if (
                    !isset($indonesianWords[$stemmed]) &&
                    !isset($indonesianWords[mb_strtolower($token, 'UTF-8')])
                ) {

                    $entry = "[LINE:$lineNumber] $token";
                    if (!isset($loggedEntries[$entry])) {
                        $newEntries[$entry] = true;
                    }
                }
            }
        }
    }

    // Simpan entri baru ke log file
    if (!empty($newEntries)) {
        $logDir = __DIR__ . '/content/logs/';
        if (!is_dir($logDir)) {
            mkdir($logDir, 0777, true);
        }

        file_put_contents(
            $logFile,
            implode("\n", array_keys($newEntries)) . "\n",
            FILE_APPEND
        );
    }
}

function getDictionaryChanges($subtitles, ?array $dictionary = null)
{
    $changes = [];
    if ($dictionary === null) {
        $dictionary = $_SESSION['dictionary'] ?? null;
    }
    if (empty($dictionary) || !is_array($dictionary)) {
        return $changes;
    }

    foreach ($subtitles as $idx => $sub) {
        $original = isset($sub['text']) ? (string) $sub['text'] : '';
        if ($original === '') {
            continue;
        }
        // Baris yang diedit manual user atau dipilih pakai teks ori: editannya
        // final, tidak dilaporkan sebagai "dictionary change" lagi (saran tetap
        // terlihat sebagai underline di kolom modified).
        if (!empty($sub['edited']) || !empty($sub['use_original'])) {
            continue;
        }

        $matches = naturalizer_matches($original, $dictionary);
        if (empty($matches)) {
            continue;
        }

        $totalChars = mb_strlen($original, 'UTF-8');
        foreach ($matches as $match) {
            if ($match['replacement'] === $match['original']) {
                continue; // tidak ada perubahan nyata
            }

            // Konversi byte offset -> posisi karakter untuk context
            $charPos = mb_strlen(substr($original, 0, (int) $match['start']), 'UTF-8');
            $contextStart = max(0, $charPos - 20);
            $contextLen = min(40, $totalChars - $contextStart);
            $context = ($contextStart > 0 ? '...' : '')
                . mb_substr($original, $contextStart, $contextLen, 'UTF-8')
                . ($contextStart + $contextLen < $totalChars ? '...' : '');

            $changes[] = [
                'line' => $idx + 1,
                'original' => trim($match['original']),
                'replacement' => $match['replacement'],
                'context' => $context,
                'type' => $match['type'],
            ];
        }
    }

    // Stabil di PHP 8: urutan dalam satu baris tetap sesuai posisi match
    usort($changes, function ($a, $b) {
        return $a['line'] <=> $b['line'];
    });

    return $changes;
}

function stripAssTags($text)
{
    $text = preg_replace('/\{[^}]*\}/', '', $text);
    $text = str_replace(['\\N', '\\n', '\\h'], ["\n", "\n", ' '], $text);
    return $text;
}

function convertToVtt($subtitles)
{
    $vtt = "WEBVTT\n\n";
    foreach ($subtitles as $subtitle) {
        $start = str_replace(',', '.', convertTimeToSrt($subtitle['start']));
        $end = str_replace(',', '.', convertTimeToSrt($subtitle['end']));
        $text = replaceWords($subtitle['text'], false, null, naturalizer_line_mode($subtitle, 'export'));
        $text = stripAssTags($text);
        $vtt .= $start . ' --> ' . $end . "\n";
        $vtt .= $text . "\n\n";
    }
    return trim($vtt);
}

function convertToSbv($subtitles)
{
    $sbv = '';
    foreach ($subtitles as $subtitle) {
        $start = convertTimeToSrt($subtitle['start']);
        $end = convertTimeToSrt($subtitle['end']);
        // SRT: 00:00:01,000 → SBV: 0:00:01.000 (single digit hour if <10)
        $start = (substr($start, 0, 2) === '00' ? '0' : substr($start, 0, 2)) . substr($start, 2);
        $end = (substr($end, 0, 2) === '00' ? '0' : substr($end, 0, 2)) . substr($end, 2);
        $start = str_replace(',', '.', $start);
        $end = str_replace(',', '.', $end);
        $text = replaceWords($subtitle['text'], false, null, naturalizer_line_mode($subtitle, 'export'));
        $text = stripAssTags($text);
        $sbv .= $start . ',' . $end . "\n";
        $sbv .= $text . "\n\n";
    }
    return trim($sbv);
}

function convertToTxt($subtitles, $includeTiming = true)
{
    $txt = '';
    foreach ($subtitles as $index => $subtitle) {
        $text = replaceWords($subtitle['text'], false, null, naturalizer_line_mode($subtitle, 'export'));
        $text = stripAssTags($text);
        if ($includeTiming) {
            $start = str_replace(',', '.', convertTimeToSrt($subtitle['start']));
            $end = str_replace(',', '.', convertTimeToSrt($subtitle['end']));
            $txt .= '[' . ($index + 1) . '] ' . $start . ' --> ' . $end . "\n";
            $txt .= $text . "\n\n";
        } else {
            $txt .= $text . "\n\n";
        }
    }
    return trim($txt);
}
