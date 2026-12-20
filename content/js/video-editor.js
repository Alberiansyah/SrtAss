$(document).ready(function() {
    let parsedSubtitles = [];
    let currentSubtitleIndex = -1;
    let hasChanges = false;
    let videoDuration = 0;
    let showHighlights = false;

    const video = document.getElementById('videoPlayer');
    const subtitleOverlay = document.getElementById('subtitleOverlay');
    const subtitleList = document.getElementById('subtitleList');
    const timeline = document.getElementById('timeline');
    const timelineProgress = document.getElementById('timelineProgress');
    const timelinePlayhead = document.getElementById('timelinePlayhead');
    const subtitleMarkers = document.getElementById('subtitleMarkers');
    const uploadPrompt = document.getElementById('uploadPrompt');
    const editForm = document.getElementById('editForm');
    const noSelection = document.getElementById('noSelection');

    function showToast(message, type = 'info') {
        const toastId = 'toast-' + Date.now();
        const bgClass = type === 'success' ? 'bg-success' : type === 'error' ? 'bg-danger' : 'bg-info';
        const icon = type === 'success' ? 'fa-check-circle' : type === 'error' ? 'fa-exclamation-circle' : 'fa-info-circle';
        
        $('#toastContainer').append(`
            <div id="${toastId}" class="toast ${bgClass}" role="alert">
                <div class="toast-body d-flex align-items-center">
                    <i class="fas ${icon} me-2"></i>
                    ${message}
                </div>
            </div>
        `);
        const toast = new bootstrap.Toast(document.getElementById(toastId), { delay: 3000 });
        toast.show();
        document.getElementById(toastId).addEventListener('hidden.bs.toast', function() {
            this.remove();
        });
    }

    function formatTime(seconds, includeMs = false) {
        // Bulatkan total ms dulu supaya bebas dari floating-point error
        // (mis. 24.258 tersimpan sebagai 24.257999... -> floor memberi 257, bukan 258)
        const totalMs = Math.max(0, Math.round(seconds * 1000));
        const h = Math.floor(totalMs / 3600000);
        const m = Math.floor((totalMs % 3600000) / 60000);
        const s = Math.floor((totalMs % 60000) / 1000);
        const ms = totalMs % 1000;
        if (includeMs) {
            return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
        }
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    function parseTime(timeStr) {
        const match = timeStr.match(/(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/);
        if (match) {
            return parseInt(match[1]) * 3600 + parseInt(match[2]) * 60 + parseInt(match[3]) + parseInt(match[4].padEnd(3, '0')) / 1000;
        }
        return 0;
    }

    function parseSRT(content) {
        const blocks = content.trim().split(/\n\s*\n/);
        const parsed = [];
        blocks.forEach((block, idx) => {
            const lines = block.split('\n');
            if (lines.length >= 3) {
                const timeLine = lines[1];
                const timeMatch = timeLine.match(/(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2}),(\d{3})/);
                if (timeMatch) {
                    parsed.push({
                        index: idx,
                        startTime: parseTime(timeMatch[0]),
                        endTime: parseTime(timeLine.split('-->')[1].trim()),
                        text: lines.slice(2).join('\n')
                    });
                }
            }
        });
        return parsed;
    }

    function parseASS(content) {
        const lines = content.split('\n');
        const parsed = [];
        lines.forEach((line, idx) => {
            if (line.startsWith('Dialogue:')) {
                const parts = line.substring(9).split(',');
                if (parts.length >= 10) {
                    parsed.push({
                        index: idx,
                        startTime: parseTime(parts[1].trim()),
                        endTime: parseTime(parts[2].trim()),
                        text: parts.slice(9).join(',')
                    });
                }
            }
        });
        return parsed;
    }

    function applyDictionaryReplace(text) {
        if (typeof fullDictionary === 'undefined' || !fullDictionary) return text;
        let result = text;
        Object.entries(fullDictionary).forEach(([key, value]) => {
            const regex = new RegExp(`(${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
            result = result.replace(regex, value);
        });
        return result;
    }

    function highlightDictionaryWords(text) {
        if (!showHighlights || typeof fullDictionary === 'undefined' || !fullDictionary) {
            return escapeHtml(text);
        }
        
        let result = text;
        let hasMatch = false;
        
        Object.entries(fullDictionary).forEach(([key, value]) => {
            const regex = new RegExp(`(${escapeRegex(key)})`, 'gi');
            if (regex.test(text)) {
                hasMatch = true;
            }
            result = result.replace(regex, '<span class="highlight-word" title="Original: $1 → Replace: ' + value + '">$1</span>');
        });
        
        if (!hasMatch) {
            return escapeHtml(text);
        }
        
        return result;
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function escapeRegex(string) {
        return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    // Konversi tag format dasar ASS ke HTML (setelah escapeHtml).
    // STATEFUL semantik ASS: "{\i1}teks..." tanpa penutup tetap italic sampai akhir baris.
    function assFormatTags(escaped) {
        var openMap = { i: '<i>', b: '<b>', u: '<u>', s: '<s>' };
        var closeMap = { i: '</i>', b: '</b>', u: '</u>', s: '</s>' };
        var open = [];
        var parts = String(escaped).split(/(\{\\[^}]*\})/);
        var out = '';
        for (var k = 0; k < parts.length; k++) {
            var tok = parts[k];
            if (!tok) continue;
            if (/^\{\\[^}]*\}$/.test(tok)) {
                var mm = tok.match(/\\([ibus])(\d*)(?![a-zA-Z0-9])/gi) || [];
                for (var j = 0; j < mm.length; j++) {
                    var mv = mm[j].match(/^\\([ibus])(\d*)$/i);
                    var t = mv[1].toLowerCase();
                    var v = mv[2];
                    var on = v !== '' && (v === '1' || parseInt(v, 10) > 1);
                    var pos = open.indexOf(t);
                    if (on && pos === -1) {
                        out += openMap[t];
                        open.push(t);
                    } else if (!on && pos !== -1) {
                        for (var e = open.length - 1; e >= pos; e--) out += closeMap[open[e]];
                        open.splice(pos);
                        for (var r = 0; r < open.length; r++) out += openMap[open[r]];
                    }
                }
                continue;
            }
            out += tok;
        }
        for (var e2 = open.length - 1; e2 >= 0; e2--) out += closeMap[open[e2]];
        // Hard break ASS (\N, \n) dan hard space (\h)
        return out.replace(/\\N/g, '<br>').replace(/\\n/g, '<br>').replace(/\\h/g, ' ');
    }

    function getDisplayText(text) {
        if (!showHighlights || typeof fullDictionary === 'undefined' || !fullDictionary) {
            return assFormatTags(escapeHtml(text));
        }
        
        let result = text;
        let hasReplacement = false;
        
        Object.entries(fullDictionary).forEach(([key, value]) => {
            const regex = new RegExp(`(${escapeRegex(key)})`, 'gi');
            if (regex.test(text)) {
                hasReplacement = true;
                result = result.replace(regex, '<span class="highlight-word">$1</span>');
            }
        });
        
        return assFormatTags(hasReplacement ? result : escapeHtml(text));
    }

    function generateSRT() {
        let srt = '';
        parsedSubtitles.forEach((sub, i) => {
            // Ekspor SRT: buang tag ASS dan konversi \N/\h ke teks polos
            const plainText = sub.text
                .replace(/\{[^}]*\}/g, '')
                .replace(/\\N/g, '\n')
                .replace(/\\n/g, '\n')
                .replace(/\\h/g, ' ');
            srt += `${i + 1}\n${formatTime(sub.startTime, true)} --> ${formatTime(sub.endTime, true)}\n${plainText}\n\n`;
        });
        return srt.trim();
    }

    function renderSubtitleMarkers() {
        if (!videoDuration) return;
        subtitleMarkers.innerHTML = parsedSubtitles.map((sub, i) => {
            const left = (sub.startTime / videoDuration) * 100;
            const width = ((sub.endTime - sub.startTime) / videoDuration) * 100;
            return `<div class="subtitle-marker ${i === currentSubtitleIndex ? 'active' : ''}" 
                        style="left: ${left}%; width: ${Math.max(width, 0.5)}%;" 
                        data-index="${i}"></div>`;
        }).join('');
    }

    function renderSubtitleList() {
        if (parsedSubtitles.length === 0) {
            subtitleList.innerHTML = `
                <div class="empty-list">
                    <i class="fas fa-closed-captioning fa-2x mb-2"></i>
                    <p>Upload a subtitle to see the list</p>
                </div>`;
            document.getElementById('subtitleCount').textContent = '0';
            return;
        }

        document.getElementById('subtitleCount').textContent = parsedSubtitles.length;
        subtitleList.innerHTML = parsedSubtitles.map((sub, i) => `
            <div class="subtitle-item ${i === currentSubtitleIndex ? 'active' : ''}" data-index="${i}">
                <div class="time">${formatTime(sub.startTime, true)} → ${formatTime(sub.endTime, true)}</div>
                <div class="text">${getDisplayText(sub.text)}</div>
            </div>
        `).join('');

        $('.subtitle-item').on('click', function() {
            const index = parseInt($(this).data('index'));
            selectSubtitle(index);
            if (!fpsEstimate || fpsEstimate <= 0) {
                // Belum terkalibrasi: kalibrasi via seek (tanpa play); play DIJADWALKAN
                // lewat callback `then` agar playback tidak mulai di tengah probe seek
                // dan merusak sampel kalibrasi. Dipanggil hanya jika token masih valid.
                calibrateFpsViaSeek(parsedSubtitles[index].startTime, 'start', function() {
                    video.play();
                });
            } else {
                video.currentTime = aegQuantize(parsedSubtitles[index].startTime, 'start');
                video.play();
            }
        });
    }

    function selectSubtitle(index) {
        currentSubtitleIndex = index;
        const sub = parsedSubtitles[index];
        
        if (!sub) return;

        noSelection.style.display = 'none';
        editForm.style.display = 'block';

        const startParts = formatTime(sub.startTime, true).split(/[:,]/);
        const endParts = formatTime(sub.endTime, true).split(/[:,]/);

        document.getElementById('startH').value = startParts[0];
        document.getElementById('startM').value = startParts[1];
        document.getElementById('startS').value = startParts[2];
        document.getElementById('startMs').value = startParts[3];
        document.getElementById('endH').value = endParts[0];
        document.getElementById('endM').value = endParts[1];
        document.getElementById('endS').value = endParts[2];
        document.getElementById('endMs').value = endParts[3];
        document.getElementById('subtitleText').value = sub.text;

        $('.subtitle-item').removeClass('active');
        $(`.subtitle-item[data-index="${index}"]`).addClass('active');
        renderSubtitleMarkers();
    }

    function updateCurrentSubtitle() {
        const currentTime = video.currentTime;
        let activeIndex = -1;

        for (let i = 0; i < parsedSubtitles.length; i++) {
            if (currentTime >= parsedSubtitles[i].startTime && currentTime <= parsedSubtitles[i].endTime) {
                activeIndex = i;
                break;
            }
        }

        if (activeIndex !== currentSubtitleIndex) {
            currentSubtitleIndex = activeIndex;
            if (activeIndex >= 0) {
                selectSubtitle(activeIndex);
                subtitleOverlay.innerHTML = `<div class="subtitle-text">${getDisplayText(parsedSubtitles[activeIndex].text)}</div>`;
            } else {
                subtitleOverlay.innerHTML = '';
                noSelection.style.display = 'block';
                editForm.style.display = 'none';
            }
        }
    }

    function updateTimeline() {
        if (!videoDuration) return;
        const progress = (video.currentTime / videoDuration) * 100;
        timelineProgress.style.width = progress + '%';
        timelinePlayhead.style.left = progress + '%';
    }

    // === Info frame ala Aegisub: timestamp frame, nomor frame, offset ke baris aktif ===
    // === Info frame ala Aegisub: timestamp frame, nomor frame, offset ke baris aktif ===
    // Model CFR (constant frame rate) seperti timecode Aegisub:
    // frame ke-n menempati rentang waktu [n/fps, (n+1)/fps)
    let fpsEstimate = null;
    let ptsOffset = 0;          // K: PTS index frame file pertama = round(epochPts * fps)
    let epochPts = null;        // PTS frame pertama stream (probe seek ke ~0); null = belum diukur
    let fpsRates = [];          // sampel instantaneous fps dari playback berurutan
    let lastFrameTime = null;   // mediaTime sampel terakhir untuk deteksi frame berurutan
    let frameTrackingStarted = false;
    function snapFps(f) {
        // Rekali ke nilai fps standar agar presisi ms frameTime sama dengan Aegisub
        const std = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60, 90, 100, 120];
        for (let i = 0; i < std.length; i++) {
            if (Math.abs(f - std[i]) < 0.02) return std[i];
        }
        if (Math.abs(f - Math.round(f)) < 0.01) return Math.round(f);
        return f;
    }
    function startFrameTracking() {
        if (frameTrackingStarted || !video.requestVideoFrameCallback) return;
        frameTrackingStarted = true;
        const onFrame = function(now, metadata) {
            const t = metadata.mediaTime;
            if (lastFrameTime !== null) {
                const dt = t - lastFrameTime;
                // Hanya frame berurutan normal saat playback (bukan efek seek) yang dikalibrasi
                if (dt > 0 && dt < 0.2) {
                    fpsRates.push(1 / dt);
                    if (fpsRates.length > 240) fpsRates.shift();
                    if (fpsRates.length >= 5) {
                        const sorted = fpsRates.slice().sort(function(a, b) { return a - b; });
                        fpsEstimate = snapFps(sorted[Math.floor(sorted.length / 2)]);
                    }
                }
            }
            lastFrameTime = t;
            video.requestVideoFrameCallback(onFrame);
        };
        video.requestVideoFrameCallback(onFrame);
    }
    function resetFrameTracking() {
        fpsEstimate = null;
        ptsOffset = 0;
        epochPts = null;
        fpsRates = [];
        lastFrameTime = null;
        frameTrackingStarted = false;
        calibratingFps = false;          // video baru: flag kalibrasi tidak boleh terbawa dari video lama
        calibrationGeneration++;         // batalkan probe lama agar tidak menimpa hasil kalibrasi baru
        pendingCalibratedSeek = null;    // target video lama tidak relevan lagi
    }
    function frameInfoAt(t) {
        if (!fpsEstimate || fpsEstimate <= 0) return null;
        // Browser memakai sumbu PTS asli file: currentTime t menampilkan frame file
        // dengan PTS index floor(t*fps) (di awal stream clamp ke frame pertama yang
        // ada). Frame Aegisub f = frame file f = PTS (f+K)/fps, jadi frame Aegisub
        // yang tampil di t = floor(t*fps) - K.
        // Label waktu frame ala Aegisub TimeAtFrame CFR: round(f*1000/fps) ms
        const frame = Math.max(0, Math.floor(t * fpsEstimate) - ptsOffset);
        const timeMs = Math.round(frame * 1000 / fpsEstimate);
        return { frame: frame, frameTime: timeMs / 1000 };
    }
    // Semantik FrameAtTime Aegisub (libaegisub/common/vfr.cpp):
    // START = frame pertama yang mulai pada/atau setelah waktu (ceil)
    // EXACT = frame yang berisi waktu ts (ceil((T+1)*fps/1000) - 1)
    function aegFrameStart(ms) { return Math.ceil(ms * fpsEstimate / 1000); }
    function aegFrameExact(ms) { return Math.ceil((ms + 1) * fpsEstimate / 1000) - 1; }
    // Seek agar browser menampilkan frame Aegisub f (= frame file f, PTS (f+K)/fps):
    // browser menampilkan PTS index floor(t*fps), jadi seek ke (K+f+0.4)/fps.
    // 0.4 (bukan 0.5) agar target aman di dalam window frame f, jauh dari batas
    // rounding X.5 yang terbukti ambigu di Chrome.
    function aegSeekTime(f) { return (ptsOffset + f + 0.4) / fpsEstimate; }
    // Kuantisasi seek ke frame terdekat ala Aegisub; fallback raw jika belum terkalibrasi
    function aegQuantize(time, mode) {
        if (!fpsEstimate || fpsEstimate <= 0) return time;
        return aegSeekTime(mode === 'exact' ? aegFrameExact(time * 1000) : aegFrameStart(time * 1000));
    }
    // === Kalibrasi fps + offset PTS TANPA play ===
    // rVFC fire saat seek meski paused (callback didaftar sebelum seek).
    // Fakta terbukti (PSNR piksel) di video user:
    //  - Browser memakai sumbu PTS asli file: frame yang TAMPIL pada currentTime t
    //    = frame file dengan PTS index floor(t*fps); di awal stream clamp ke frame
    //    pertama yang ada (PTS index K).
    //  - Frame Aegisub f = frame file f = PTS index (f+K). Jadi:
    //    frame Aegisub yang tampil di t = floor(t*fps) - K.
    //  - epochPts = PTS frame pertama stream = mediaTime hasil seek ke ~0
    //    (TERBUKTI: 0.000001 -> 0.064516). K = round(epochPts * fps).
    let calibratingFps = false;
    let calibrationGeneration = 0;    // token generasi: callback probe basi tidak boleh menulis hasil
    let pendingCalibratedSeek = null; // target seek user terbaru saat kalibrasi masih berjalan
    function computePtsOffset() {
        if (epochPts === null || !fpsEstimate || fpsEstimate <= 0) return 0;
        return Math.max(0, Math.round(epochPts * fpsEstimate));
    }
    function fpsFromProbes(ts, ms) {
        const cands = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60];
        for (let i = 10; i <= 240; i++) cands.push(i);
        cands.sort(function(a, b) { return a - b; });
        for (let c = 0; c < cands.length; c++) {
            const F = cands[c];
            let ok = true;
            for (let i = 0; i < ts.length && ok; i++) {
                const g = Math.round(ms[i] * F);          // PTS index frame yang disajikan
                // Harus tepat di grid F (toleransi 0.05 frame) ...
                if (Math.abs(g / F - ms[i]) * F > 0.05) { ok = false; break; }
                // ... DAN sama dengan PTS index yang diminta: floor(t*F)
                if (Math.abs(g - Math.floor(ts[i] * F + 1e-6)) > 0) { ok = false; break; }
            }
            if (ok) return F;
        }
        return null;
    }
    function applyCalibratedSeek(time, mode) {
        video.currentTime = aegQuantize(time, mode);
        updateTimeDisplay();
        updateTimeline();
    }
    function calibrateFpsViaSeek(targetTime, mode, then) {
        if (calibratingFps) {
            // Kalibrasi masih berjalan: simpan target terbaru user; finish() yang
            // akan menerapkannya (jangan seek raw sekarang, agar tidak ditembus
            // lalu ditimpa target lama oleh finish kalibrasi yang berjalan)
            pendingCalibratedSeek = { time: targetTime, mode: mode, then: then };
            return;
        }
        if (!video.requestVideoFrameCallback ||
            !isFinite(videoDuration) || videoDuration <= 0 || video.readyState < 1) {
            applyCalibratedSeek(targetTime, mode);
            if (then) then();
            return;
        }
        calibratingFps = true;
        const myGen = ++calibrationGeneration; // token: callback basi tidak boleh menulis hasil
        const d = videoDuration;
        // Probe 0 = epoch: seek ke ~0 membaca PTS frame pertama stream (epochPts),
        // dasar perhitungan K. Probe 1-3 mengukur grid fps di posisi jauh dari awal.
        const probes = [0.000001, d * 0.12 + 0.513, d * 0.5 + 0.513, d * 0.85 + 0.513].map(function(t) {
            return Math.min(t, d - 0.2);
        });
        const ts = [], ms = [];
        let idx = 0;
        const finish = function() {
            if (myGen !== calibrationGeneration) return; // probe basi: video baru/kalibrasi baru
            // Probe 0 (epoch) dipakai utk epochPts, sisanya utk deteksi fps
            if (ms.length) epochPts = ms[0];
            const tsFps = ts.slice(1), msFps = ms.slice(1);
            const F = msFps.length ? fpsFromProbes(tsFps, msFps) : null;
            calibratingFps = false;
            if (F) {
                fpsEstimate = snapFps(F);
                ptsOffset = computePtsOffset();
                fpsRates = [];
                lastFrameTime = null;
            }
            // Terapkan target user terbaru (bisa berubah saat kalibrasi berjalan)
            const tgt = pendingCalibratedSeek || { time: targetTime, mode: mode, then: then };
            pendingCalibratedSeek = null;
            applyCalibratedSeek(tgt.time, tgt.mode);
            if (tgt.then) tgt.then();
            updateTimeDisplay();
        };
        const nextProbe = function() {
            if (myGen !== calibrationGeneration) return;
            if (idx >= probes.length) { finish(); return; }
            const t = probes[idx++];
            let done = false;
            const to = setTimeout(function() {
                if (!done && myGen === calibrationGeneration) { done = true; nextProbe(); }
            }, 1500);
            video.requestVideoFrameCallback(function(now, md) {
                if (done || myGen !== calibrationGeneration) return;
                done = true;
                clearTimeout(to);
                ts.push(t); ms.push(md.mediaTime);
                nextProbe();
            });
            video.currentTime = t;
        };
        // Basahkan satu siklus presentasi dulu agar sampel probe pertama tidak
        // memakan frame sisa seek terakhir user
        const bootTo = setTimeout(function() { bootDone(); }, 800);
        let booted = false;
        const bootDone = function() {
            if (booted || myGen !== calibrationGeneration) return;
            booted = true;
            clearTimeout(bootTo);
            nextProbe();
        };
        video.requestVideoFrameCallback(function() { bootDone(); });
    }
    function formatFrameTime(seconds) {
        // Format ala Aegisub: 0:00:31.548 (jam tanpa leading zero, pemisah titik)
        const totalMs = Math.max(0, Math.round(seconds * 1000));
        const h = Math.floor(totalMs / 3600000);
        const m = Math.floor((totalMs % 3600000) / 60000);
        const s = Math.floor((totalMs % 60000) / 1000);
        const ms = totalMs % 1000;
        return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + '.' + String(ms).padStart(3, '0');
    }
    function updateAegisubInfo() {
        const el = document.getElementById('aegisubInfo');
        if (!el) return;
        if (!videoDuration || !isFinite(videoDuration)) {
            el.textContent = '';
            return;
        }
        const fi = frameInfoAt(video.currentTime);
        if (!fi) {
            el.textContent = 'Frame: play the video briefly to calibrate fps...';
            return;
        }
        let offsets = '';
        if (currentSubtitleIndex >= 0 && parsedSubtitles[currentSubtitleIndex]) {
            // Aegisub menyimpan semua waktu dgn granularitas centisecond (format ASS):
            // bulatkan start/end ke centisecond agar offset identik dengan Aegisub
            const startMs = Math.round(parsedSubtitles[currentSubtitleIndex].startTime * 100) * 10;
            const endMs = Math.round(parsedSubtitles[currentSubtitleIndex].endTime * 100) * 10;
            const ftMs = Math.round(fi.frameTime * 1000);
            const startOff = ftMs - startMs;
            const endOff = ftMs - endMs;
            offsets = ' (' + (startOff < 0 ? '-' : '+') + Math.abs(startOff) + 'ms; ' + (endOff < 0 ? '-' : '+') + Math.abs(endOff) + 'ms)';
        }
        el.textContent = formatFrameTime(fi.frameTime) + ' - frame ' + fi.frame + offsets;
    }

    function updateTimeDisplay() {
        document.getElementById('currentTime').textContent = formatTime(video.currentTime, true);
        document.getElementById('totalTime').textContent = formatTime(videoDuration, true);
        updateAegisubInfo();
    }

    uploadPrompt.addEventListener('click', () => {
        document.getElementById('videoFile').click();
    });

    document.getElementById('videoUpload').addEventListener('click', () => {
        document.getElementById('videoFile').click();
    });

    document.getElementById('subtitleUpload').addEventListener('click', () => {
        document.getElementById('subtitleFile').click();
    });

    document.getElementById('videoFile').addEventListener('change', function(e) {
        const file = e.target.files[0];
        if (file) {
            const url = URL.createObjectURL(file);
            video.src = url;
            uploadPrompt.classList.add('hidden');
            video.classList.add('loaded');
        }
    });

    document.getElementById('subtitleFile').addEventListener('change', async function(e) {
        const file = e.target.files[0];
        if (file) {
            const content = await file.text();
            const ext = file.name.split('.').pop().toLowerCase();
            parsedSubtitles = ext === 'ass' ? parseASS(content) : parseSRT(content);
            parsedSubtitles.sort((a, b) => a.startTime - b.startTime);
            renderSubtitleList();
            renderSubtitleMarkers();
            document.getElementById('btnSaveSubtitle').disabled = false;
            document.getElementById('btnExportSubtitle').disabled = false;
            showToast(`${parsedSubtitles.length} subtitles loaded!`, 'success');
        }
    });

    document.getElementById('showHighlights').addEventListener('change', function() {
        showHighlights = this.checked;
        renderSubtitleList();
        if (currentSubtitleIndex >= 0 && currentSubtitleIndex < parsedSubtitles.length && parsedSubtitles[currentSubtitleIndex]) {
            subtitleOverlay.innerHTML = `<div class="subtitle-text">${getDisplayText(parsedSubtitles[currentSubtitleIndex].text)}</div>`;
        }
        if (showHighlights) {
            showToast('Dictionary highlights enabled - showing words that will be replaced', 'info');
        }
    });

    video.addEventListener('loadedmetadata', function() {
        videoDuration = video.duration;
        resetFrameTracking();
        startFrameTracking();
        updateTimeDisplay();
        renderSubtitleMarkers();
        // Terapkan posisi timeline yang diklik sebelum video di-load
        if (video._pendingSeek && isFinite(videoDuration) && videoDuration > 0) {
            video.currentTime = video._pendingSeek * videoDuration;
            video._pendingSeek = null;
        }
    });

    // Kalibrasi fps butuh frame yang benar-benar dirender — mulai track saat video diputar
    video.addEventListener('play', function() {
        startFrameTracking();
    });

    video.addEventListener('timeupdate', function() {
        updateTimeline();
        updateTimeDisplay();
        updateCurrentSubtitle();
    });

    timeline.addEventListener('click', function(e) {
        const rect = timeline.getBoundingClientRect();
        const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
        if (!videoDuration) {
            // Video belum di-load: simpan posisi, diterapkan saat video selesai di-load
            video._pendingSeek = fraction;
            return;
        }
        let targetTime = fraction * videoDuration;
        let snapped = false;
        // Klik di dalam range subtitle: lompat ke start time sub (presisi milidetik) agar sinkron
        for (let i = 0; i < parsedSubtitles.length; i++) {
            if (targetTime >= parsedSubtitles[i].startTime && targetTime <= parsedSubtitles[i].endTime) {
                selectSubtitle(i);
                targetTime = parsedSubtitles[i].startTime;
                snapped = true;
                break;
            }
        }
        if (fpsEstimate && fpsEstimate > 0) {
            // Kuantisasi seek ke tengah frame agar gambar preview = frame Aegisub
            // di waktu ts: START utk klik dalam range sub, EXACT utk klik di gap
            if (snapped) targetTime = aegSeekTime(aegFrameStart(targetTime * 1000));
            else targetTime = aegSeekTime(aegFrameExact(targetTime * 1000));
        }
        if (!fpsEstimate || fpsEstimate <= 0) {
            // Belum terkalibrasi: kalibrasi via seek dulu (tanpa play), lalu seek presisi
            calibrateFpsViaSeek(targetTime, snapped ? 'start' : 'exact');
            return;
        }
        video.currentTime = targetTime;
        updateTimeDisplay();
        updateTimeline();
        video.play();
    });

    document.getElementById('btnPlayPause').addEventListener('click', function() {
        if (video.paused) {
            video.play();
            $(this).find('i').removeClass('fa-play').addClass('fa-pause');
        } else {
            video.pause();
            $(this).find('i').removeClass('fa-pause').addClass('fa-play');
        }
    });

    document.getElementById('btnBackward').addEventListener('click', function() {
        video.currentTime = Math.max(0, video.currentTime - 5);
    });

    document.getElementById('btnForward').addEventListener('click', function() {
        video.currentTime = Math.min(videoDuration, video.currentTime + 5);
    });

    document.getElementById('btnMute').addEventListener('click', function() {
        video.muted = !video.muted;
        $(this).find('i').toggleClass('fa-volume-up fa-volume-mute');
    });

    document.getElementById('volumeSlider').addEventListener('input', function() {
        video.volume = this.value;
    });

    document.getElementById('btnSetStart').addEventListener('click', function() {
        const time = formatTime(video.currentTime, true).split(/[,:]/);
        document.getElementById('startH').value = time[0];
        document.getElementById('startM').value = time[1];
        document.getElementById('startS').value = time[2];
        document.getElementById('startMs').value = time[3];
    });

    document.getElementById('btnSetEnd').addEventListener('click', function() {
        const time = formatTime(video.currentTime, true).split(/[,:]/);
        document.getElementById('endH').value = time[0];
        document.getElementById('endM').value = time[1];
        document.getElementById('endS').value = time[2];
        document.getElementById('endMs').value = time[3];
    });

    document.getElementById('btnApply').addEventListener('click', function() {
        if (currentSubtitleIndex < 0) return;

        const startH = parseInt(document.getElementById('startH').value) || 0;
        const startM = parseInt(document.getElementById('startM').value) || 0;
        const startS = parseInt(document.getElementById('startS').value) || 0;
        const startMs = parseInt(document.getElementById('startMs').value) || 0;
        
        const endH = parseInt(document.getElementById('endH').value) || 0;
        const endM = parseInt(document.getElementById('endM').value) || 0;
        const endS = parseInt(document.getElementById('endS').value) || 0;
        const endMs = parseInt(document.getElementById('endMs').value) || 0;

        const newStart = startH * 3600 + startM * 60 + startS + startMs / 1000;
        const newEnd = endH * 3600 + endM * 60 + endS + endMs / 1000;

        parsedSubtitles[currentSubtitleIndex].startTime = newStart;
        parsedSubtitles[currentSubtitleIndex].endTime = newEnd;
        parsedSubtitles[currentSubtitleIndex].text = document.getElementById('subtitleText').value;

        hasChanges = true;
        renderSubtitleList();
        renderSubtitleMarkers();
        showToast('Subtitle updated!', 'success');
    });

    document.getElementById('btnDelete').addEventListener('click', function() {
        if (currentSubtitleIndex < 0) return;
        var doDelete = function() {
            parsedSubtitles.splice(currentSubtitleIndex, 1);
            currentSubtitleIndex = -1;
            hasChanges = true;
            renderSubtitleList();
            renderSubtitleMarkers();
            noSelection.style.display = 'block';
            editForm.style.display = 'none';
            showToast('Subtitle deleted!', 'success');
        };
        var warnEnabled = localStorage.getItem('deleteWarnConfirm') !== '0';
        if (warnEnabled && typeof showConfirm === 'function') {
            showConfirm('Delete subtitle', 'Delete this subtitle?', doDelete);
        } else if (warnEnabled && confirm('Delete this subtitle?')) {
            doDelete();
        } else {
            doDelete();
        }
    });

    document.getElementById('btnSaveSubtitle').addEventListener('click', function() {
        const srtContent = generateSRT();
        const blob = new Blob([srtContent], { type: 'text/plain' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'edited_subtitles.srt';
        a.click();
        URL.revokeObjectURL(url);
        hasChanges = false;
        showToast('Subtitles saved!', 'success');
    });

    document.getElementById('btnExportSubtitle').addEventListener('click', function() {
        document.getElementById('btnSaveSubtitle').click();
    });

    const themeToggle = document.getElementById('themeToggle');
    if (themeToggle) {
        themeToggle.addEventListener('click', function() {
            const current = document.documentElement.getAttribute('data-bs-theme');
            const newTheme = current === 'dark' ? 'light' : 'dark';
            document.documentElement.setAttribute('data-bs-theme', newTheme);
            localStorage.setItem('theme', newTheme);
            $('#themeIcon').toggleClass('fa-moon fa-sun');
        });
    }

    const savedTheme = localStorage.getItem('theme') || 'dark';
    document.documentElement.setAttribute('data-bs-theme', savedTheme);
    if (savedTheme === 'light') {
        $('#themeIcon').removeClass('fa-moon').addClass('fa-sun');
    }

    // Init checkbox konfirmasi delete (default nyala, tersimpan di localStorage)
    const deleteWarnToggle = document.getElementById('deleteWarnToggle');
    if (deleteWarnToggle) {
        deleteWarnToggle.checked = localStorage.getItem('deleteWarnConfirm') !== '0';
        deleteWarnToggle.addEventListener('change', function() {
            localStorage.setItem('deleteWarnConfirm', this.checked ? '1' : '0');
            showToast(this.checked ? 'Delete confirmation enabled' : 'Delete confirmation disabled - deletes immediately without confirmation', 'info');
        });
    }

    $(document).on('keydown', function(e) {
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

        switch(e.key) {
            case ' ':
                e.preventDefault();
                $('#btnPlayPause').click();
                break;
            case 'ArrowLeft':
                e.preventDefault();
                $('#btnBackward').click();
                break;
            case 'ArrowRight':
                e.preventDefault();
                $('#btnForward').click();
                break;
            case 'ArrowUp':
                e.preventDefault();
                if (currentSubtitleIndex > 0) {
                    selectSubtitle(currentSubtitleIndex - 1);
                }
                break;
            case 'ArrowDown':
                e.preventDefault();
                if (currentSubtitleIndex < parsedSubtitles.length - 1) {
                    selectSubtitle(currentSubtitleIndex + 1);
                }
                break;
            case 'Enter':
                if (e.ctrlKey && currentSubtitleIndex >= 0) {
                    e.preventDefault();
                    $('#btnApply').click();
                }
                break;
            case 'Delete':
                if (currentSubtitleIndex >= 0 && !e.target.matches('input, textarea')) {
                    e.preventDefault();
                    $('#btnDelete').click();
                }
                break;
        }
    });
});
